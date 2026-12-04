/**
 * Everything the routes touch, behind one object so tests can swap any of it.
 */
import { join } from "node:path";
import { config as loadDotenv } from "dotenv";
import { Redis } from "ioredis";
import { address, createSolanaRpc, type Address } from "@solana/kit";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { createDb, type Db } from "@desk/db";
import { router } from "@desk/sdk";
import { MUSDC_MINT_DEVNET, PMAMM_PROGRAM_ID } from "@desk/shared";
import { PmAmmVenue, SimClient } from "@desk/venues";
type MarketAccount = Awaited<ReturnType<PmAmmVenue["fetchMarket"]>>;
import { PriceBook } from "./prices.js";

loadDotenv({ path: join(import.meta.dirname, "..", "..", "..", ".env"), quiet: true });

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

export interface Config {
  routerProgram: Address;
  simProgram: Address;
  mint: Address;
  /** pm-AMM market authority (the resolver key); gets half the swap fee. */
  marketCreator: Address;
  /** ISO country codes refused at /trades/build (PRD §8). */
  blockedCountries: Set<string>;
}

/** Reads that hit the chain, with short caches where a poll would otherwise hammer the RPC. */
export interface Chain {
  rpc: ReturnType<typeof createSolanaRpc>;
  pmMarket(market: string): Promise<MarketAccount | null>;
  eventTrade(pda: string): Promise<router.EventTrade | null>;
  usdcBalance(owner: string): Promise<bigint>;
}

export interface Deps {
  db: Db;
  redis: Pick<Redis, "get" | "set" | "del" | "ping">;
  prices: Pick<PriceBook, "get" | "ageS">;
  chain: Chain;
  config: Config;
  now: () => Date;
}

function cached<T>(ttlMs: number, load: (key: string) => Promise<T>) {
  const m = new Map<string, { at: number; v: Promise<T> }>();
  return (key: string) => {
    const hit = m.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.v;
    const v = load(key).catch((e) => {
      m.delete(key);
      throw e;
    });
    m.set(key, { at: Date.now(), v });
    return v;
  };
}

export async function createDeps(): Promise<Deps & { close: () => Promise<void> }> {
  const rpcUrl = process.env.RPC_URL ?? "https://api.devnet.solana.com";
  const conn = new Connection(rpcUrl, "confirmed");
  const rpc = createSolanaRpc(rpcUrl);
  const mint = process.env.MUSDC_MINT ?? MUSDC_MINT_DEVNET;
  const sim = new SimClient(conn, new PublicKey(required("DESK_PERP_SIM_PROGRAM_ID")), Keypair.generate());
  const pm = new PmAmmVenue({ rpcUrl, programId: PMAMM_PROGRAM_ID, collateralMint: mint });
  const { db, close: closeDb } = createDb();
  const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 2 });
  const prices = new PriceBook(sim);
  await prices.start();

  const routerProgram = address(required("DESK_ROUTER_PROGRAM_ID"));
  // Market creator, sim program and mint come from the router's own Config: the program
  // rejects anything else, so reading them from chain can't drift.
  const [configPda] = await router.findConfigPda({ programAddress: routerProgram }).catch(() => [undefined]);
  const routerConfig = configPda ? (await router.fetchConfig(rpc, configPda)).data : null;
  if (!routerConfig) throw new Error("router Config not found; run scripts/router-bootstrap.ts");
  const chain: Chain = {
    rpc,
    pmMarket: cached(3_000, async (m) => pm.fetchMarket(new PublicKey(m)).catch(() => null)),
    eventTrade: cached(2_000, async (pda) => {
      const a = await router.fetchMaybeEventTrade(rpc, address(pda));
      return a.exists ? a.data : null;
    }),
    usdcBalance: async (owner) => {
      const r = await conn.getParsedTokenAccountsByOwner(new PublicKey(owner), { mint: new PublicKey(mint) });
      return r.value.reduce((s, a) => s + BigInt(a.account.data.parsed.info.tokenAmount.amount as string), 0n);
    },
  };

  return {
    db,
    redis,
    prices,
    chain,
    config: {
      routerProgram,
      simProgram: routerConfig.simProgram,
      mint: routerConfig.mint,
      marketCreator: routerConfig.marketCreator,
      blockedCountries: new Set((process.env.BLOCKED_COUNTRIES ?? "US,GB,CA").split(",").map((c) => c.trim().toUpperCase())),
    },
    now: () => new Date(),
    close: async () => {
      prices.stop();
      redis.disconnect();
      await closeDb();
    },
  };
}
