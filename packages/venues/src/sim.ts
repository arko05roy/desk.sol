import { readFileSync } from "node:fs";
// CJS package: default import, then destructure, so plain Node ESM (not just tsx) can load it.
import anchor, { type Idl } from "@anchor-lang/core";
const { AnchorProvider, BN, BorshInstructionCoder, Program, Wallet } = anchor;
type BN = import("@anchor-lang/core").BN;
type Program<T extends Idl = Idl> = import("@anchor-lang/core").Program<T>;
import { Connection, Keypair, PublicKey, type TransactionInstruction, type VersionedTransactionResponse } from "@solana/web3.js";
import type { DeskPerpSim } from "./idl/desk_perp_sim.js";

/** IDL shipped next to this file (copied from target/idl by `pnpm sync:idl`). */
const IDL = JSON.parse(
  readFileSync(new URL("../src/idl/desk_perp_sim.json", import.meta.url), "utf8"),
) as Idl;

export const SIM_SEEDS = {
  config: Buffer.from("config"),
  vault: Buffer.from("vault"),
  market: Buffer.from("market"),
  position: Buffer.from("position"),
} as const;

export const SYMBOL_LEN = 16;

export function symbolBytes(symbol: string): Buffer {
  const b = Buffer.from(symbol, "ascii");
  if (b.length === 0 || b.length > SYMBOL_LEN) throw new Error(`symbol must be 1-${SYMBOL_LEN} bytes`);
  return Buffer.concat([b, Buffer.alloc(SYMBOL_LEN - b.length)]);
}

export const decodeSymbol = (bytes: number[] | Uint8Array) =>
  Buffer.from(bytes).toString("ascii").replace(/\0+$/, "");

export type PriceSourceArg = { relay: Record<string, never> } | { pyth: Record<string, never> };

export interface SimMarketParams {
  feedId: number[];
  maxLeverageBps: number;
  mmBps: number;
  takerFeeBps: number;
  maxOpenInterest: bigint;
  maxProfitBps: number;
  priceSource: "relay" | "pyth";
  active: boolean;
}

export interface SimMarketState extends Omit<SimMarketParams, "maxOpenInterest"> {
  address: PublicKey;
  symbol: string;
  maxOpenInterest: bigint;
  openInterest: bigint;
  overridePriceE8: bigint;
  relayPriceE8: bigint;
  relayPublishTs: number;
  relaySourceSlot: bigint;
}

const IX_CODER = new BorshInstructionCoder(IDL);

/** One `post_prices` entry decoded from a landed transaction, in instruction order. */
export interface DecodedPricePost {
  market: PublicKey;
  priceE8: bigint;
  publishTs: number;
  sourceSlot: bigint;
}

export interface RelayEntry {
  market: PublicKey;
  priceE8: bigint;
  publishTs: number;
  sourceSlot: bigint;
}

const big = (b: BN) => BigInt(b.toString());

function toMarketState(address: PublicKey, a: {
  symbol: number[]; feedId: number[]; maxLeverageBps: number; mmBps: number; takerFeeBps: number;
  maxOpenInterest: BN; openInterest: BN; maxProfitBps: number; overridePriceE8: BN;
  priceSource: object; relayPriceE8: BN; relayPublishTs: BN; relaySourceSlot: BN; active: boolean;
}): SimMarketState {
  return {
    address,
    symbol: decodeSymbol(a.symbol),
    feedId: a.feedId,
    maxLeverageBps: a.maxLeverageBps,
    mmBps: a.mmBps,
    takerFeeBps: a.takerFeeBps,
    maxOpenInterest: big(a.maxOpenInterest),
    openInterest: big(a.openInterest),
    maxProfitBps: a.maxProfitBps,
    overridePriceE8: big(a.overridePriceE8),
    priceSource: "relay" in a.priceSource ? "relay" : "pyth",
    relayPriceE8: big(a.relayPriceE8),
    relayPublishTs: Number(a.relayPublishTs.toString()),
    relaySourceSlot: big(a.relaySourceSlot),
    active: a.active,
  };
}

/** Thin client for desk_perp_sim. Builders return unsigned instructions. */
export class SimClient {
  readonly program: Program<DeskPerpSim>;
  readonly programId: PublicKey;

  constructor(readonly connection: Connection, programId: PublicKey, signer?: Keypair) {
    const wallet = new Wallet(signer ?? Keypair.generate());
    const provider = new AnchorProvider(connection, wallet, { commitment: "confirmed" });
    this.program = new Program<DeskPerpSim>({ ...IDL, address: programId.toBase58() } as DeskPerpSim, provider);
    this.programId = programId;
  }

  pda(...seeds: Buffer[]): PublicKey {
    return PublicKey.findProgramAddressSync(seeds, this.programId)[0];
  }
  get config() {
    return this.pda(SIM_SEEDS.config);
  }
  get vault() {
    return this.pda(SIM_SEEDS.vault);
  }
  marketPda(symbol: string) {
    return this.pda(SIM_SEEDS.market, symbolBytes(symbol));
  }
  positionPda(owner: PublicKey, nonce: bigint) {
    const n = Buffer.alloc(8);
    n.writeBigUInt64LE(nonce);
    return this.pda(SIM_SEEDS.position, owner.toBuffer(), n);
  }

  private paramsArg(p: SimMarketParams) {
    return {
      feedId: p.feedId,
      maxLeverageBps: p.maxLeverageBps,
      mmBps: p.mmBps,
      takerFeeBps: p.takerFeeBps,
      maxOpenInterest: new BN(p.maxOpenInterest.toString()),
      maxProfitBps: p.maxProfitBps,
      priceSource: (p.priceSource === "relay" ? { relay: {} } : { pyth: {} }) as never,
      active: p.active,
    };
  }

  async fetchConfig() {
    return this.program.account.config.fetchNullable(this.config);
  }

  async fetchMarkets(): Promise<SimMarketState[]> {
    const all = await this.program.account.simMarket.all();
    return all.map(({ publicKey, account }) => toMarketState(publicKey, account));
  }

  initConfig(p: {
    admin: PublicKey;
    mint: PublicKey;
    oracleAuthority: PublicKey;
    pythReceiver: PublicKey;
    maxPriceAgeS: number;
    allowOverride: boolean;
  }): Promise<TransactionInstruction> {
    return this.program.methods
      .initConfig(p.oracleAuthority, p.pythReceiver, p.maxPriceAgeS, p.allowOverride)
      .accountsPartial({ admin: p.admin, config: this.config, mint: p.mint, vault: this.vault })
      .instruction();
  }

  initMarket(admin: PublicKey, symbol: string, params: SimMarketParams): Promise<TransactionInstruction> {
    return this.program.methods
      .initMarket(symbol, this.paramsArg(params))
      .accountsPartial({ admin, config: this.config, market: this.marketPda(symbol) })
      .instruction();
  }

  updateMarket(admin: PublicKey, symbol: string, params: SimMarketParams): Promise<TransactionInstruction> {
    return this.program.methods
      .updateMarket(this.paramsArg(params))
      .accountsPartial({ admin, config: this.config, market: this.marketPda(symbol) })
      .instruction();
  }

  setPriceOverride(admin: PublicKey, symbol: string, priceE8: bigint): Promise<TransactionInstruction> {
    return this.program.methods
      .setPriceOverride(new BN(priceE8.toString()))
      .accountsPartial({ admin, config: this.config, market: this.marketPda(symbol) })
      .instruction();
  }

  fundVault(funder: PublicKey, funderToken: PublicKey, mint: PublicKey, amount: bigint): Promise<TransactionInstruction> {
    return this.program.methods
      .fundVault(new BN(amount.toString()))
      .accountsPartial({ funder, config: this.config, funderToken, vault: this.vault, mint })
      .instruction();
  }

  openIsolated(p: {
    owner: PublicKey;
    payer?: PublicKey;
    symbol: string;
    nonce: bigint;
    side: "UP" | "DOWN";
    margin: bigint;
    leverageBps: number;
    delegate: PublicKey;
    mint: PublicKey;
    ownerToken: PublicKey;
  }): Promise<TransactionInstruction> {
    return this.program.methods
      .openIsolated(
        new BN(p.nonce.toString()),
        (p.side === "UP" ? { up: {} } : { down: {} }) as never,
        new BN(p.margin.toString()),
        p.leverageBps,
        p.delegate,
      )
      .accountsPartial({
        payer: p.payer ?? p.owner,
        owner: p.owner,
        config: this.config,
        market: this.marketPda(p.symbol),
        position: this.positionPda(p.owner, p.nonce),
        ownerToken: p.ownerToken,
        vault: this.vault,
        mint: p.mint,
        oracle: null,
      })
      .instruction();
  }

  /** `close` (owner or delegate signs) or `liquidate` (anyone signs). */
  settle(p: {
    kind: "close" | "liquidate";
    signer: PublicKey;
    position: PublicKey;
    owner: PublicKey;
    market: PublicKey;
    mint: PublicKey;
    ownerToken: PublicKey;
  }): Promise<TransactionInstruction> {
    const m = p.kind === "close" ? this.program.methods.close() : this.program.methods.liquidate();
    return m
      .accountsPartial({
        signer: p.signer,
        config: this.config,
        market: p.market,
        position: p.position,
        owner: p.owner,
        ownerToken: p.ownerToken,
        vault: this.vault,
        mint: p.mint,
        oracle: null,
      })
      .instruction();
  }

  async fetchPosition(position: PublicKey) {
    const a = await this.program.account.simPosition.fetchNullable(position);
    if (!a) return null;
    return {
      owner: a.owner,
      delegate: a.delegate,
      market: a.market,
      nonce: big(a.nonce),
      side: ("up" in a.side ? "UP" : "DOWN") as "UP" | "DOWN",
      margin: big(a.margin),
      notional: big(a.notional),
      entryPriceE8: big(a.entryPriceE8),
      maxProfit: big(a.maxProfit),
      openedAt: Number(a.openedAt.toString()),
    };
  }

  async fetchMarket(symbol: string): Promise<SimMarketState | null> {
    const addr = this.marketPda(symbol);
    const a = await this.program.account.simMarket.fetchNullable(addr);
    return a ? toMarketState(addr, a) : null;
  }

  postPrices(oracleAuthority: PublicKey, entries: RelayEntry[]): Promise<TransactionInstruction> {
    return this.program.methods
      .postPrices(
        entries.map((e) => ({
          priceE8: new BN(e.priceE8.toString()),
          publishTs: new BN(e.publishTs),
          sourceSlot: new BN(e.sourceSlot.toString()),
        })),
      )
      .accountsPartial({ oracleAuthority, config: this.config })
      .remainingAccounts(entries.map((e) => ({ pubkey: e.market, isSigner: false, isWritable: true })))
      .instruction();
  }

  /**
   * Every desk_perp_sim `post_prices` entry in a landed transaction (top-level and CPI), in
   * execution order. Account 0 is the oracle, 1 the config, then one market per entry.
   */
  decodePricePosts(tx: VersionedTransactionResponse): DecodedPricePost[] {
    const msg = tx.transaction.message;
    const keys = msg.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses ?? undefined });
    const programId = this.program.programId;
    const out: DecodedPricePost[] = [];
    const visit = (programIdIndex: number, accounts: number[], data: Buffer) => {
      if (!keys.get(programIdIndex)?.equals(programId)) return;
      let d: { name: string; data: unknown } | null = null;
      try {
        d = IX_CODER.decode(data);
      } catch {
        return;
      }
      if (!d || (d.name !== "post_prices" && d.name !== "postPrices")) return;
      type P = Record<string, BN>;
      const prices = (d.data as { prices: P[] }).prices;
      prices.forEach((p, i) => {
        const market = keys.get(accounts[2 + i]!);
        if (!market) throw new Error(`post_prices entry ${i}: missing market account`);
        out.push({
          market,
          priceE8: big((p.price_e8 ?? p.priceE8)!),
          publishTs: Number((p.publish_ts ?? p.publishTs)!.toString()),
          sourceSlot: big((p.source_slot ?? p.sourceSlot)!),
        });
      });
    };
    const inner = new Map((tx.meta?.innerInstructions ?? []).map((g) => [g.index, g.instructions]));
    msg.compiledInstructions.forEach((ix, i) => {
      visit(ix.programIdIndex, ix.accountKeyIndexes, Buffer.from(ix.data));
      for (const c of inner.get(i) ?? []) visit(c.programIdIndex, c.accounts, Buffer.from(anchor.utils.bytes.bs58.decode(c.data)));
    });
    return out;
  }

  /**
   * The sim's `PositionClosed` events in a landed transaction (from its logs, including
   * CPIs). `liquidated` is the only on-chain record that a position was liquidated.
   */
  decodePositionClosed(tx: VersionedTransactionResponse): DecodedPositionClosed[] {
    const parser = new anchor.EventParser(this.program.programId, new anchor.BorshCoder(this.program.idl as Idl));
    const out: DecodedPositionClosed[] = [];
    for (const ev of parser.parseLogs(tx.meta?.logMessages ?? [])) {
      if (ev.name !== "PositionClosed" && ev.name !== "positionClosed") continue;
      const d = ev.data as Record<string, BN | PublicKey | boolean>;
      out.push({
        position: d.position as PublicKey,
        owner: d.owner as PublicKey,
        exitPriceE8: big((d.exit_price_e8 ?? d.exitPriceE8) as BN),
        pnl: BigInt(((d.pnl as BN) ?? 0).toString()),
        payout: big(d.payout as BN),
        liquidated: d.liquidated as boolean,
      });
    }
    return out;
  }
}

export interface DecodedPositionClosed {
  position: PublicKey;
  owner: PublicKey;
  exitPriceE8: bigint;
  pnl: bigint;
  payout: bigint;
  liquidated: boolean;
}
