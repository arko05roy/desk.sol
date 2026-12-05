/**
 * vault-keeper (PRD-stocks §5): per holder vault, every tick —
 *  1. clear a short the sim liquidated;
 *  2. buffer: top up to VAULT_DEFAULTS.bufferBps of the tokens' value from the keeper's mUSDC
 *     (`deposit_usdc`, so the desk holds shares for it, never a gift to holders);
 *  3. hedge (I5): close the short when nothing is deposited, open one when there is none,
 *     and close + reopen when its size in tokens drifts more than rebalanceDriftBps from the tokens
 *     held, or price moved marginResetBps against it (fresh margin before liquidation);
 *  4. funding (S-R6): hourly, Phoenix's realized funding rates since the last post
 *     (/v1/funding/{symbol}/rates) on the short's notional, moved between the keeper and the
 *     buffer with the average rate on-chain as evidence.
 * Each transaction leads with the oracle's price post, so the program sees a fresh mark.
 */
import { randomBytes } from "node:crypto";
import { AccountRole, address, getAddressEncoder, getProgramDerivedAddress, type Address, type Instruction, type KeyPairSigner } from "@solana/kit";
import type { Redis } from "ioredis";
import { associatedTokenAddress, sim, token2022Ata, TOKEN_2022_PROGRAM_ADDRESS, vault, vaultHedgeDriftBps, vaultShortMoveBps } from "@desk/sdk";
import { VAULT_DEFAULTS } from "@desk/shared";
import { PhoenixClient, toPriceE8, type PhoenixStat } from "@desk/venues";
import { log } from "./lib/chain.js";
import { rpc, send } from "./lib/kit.js";

const programAddress = address(process.env.DESK_VAULT_PROGRAM_ID || VAULT_DEFAULTS.programId);
const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const BPS = 10_000n;
const E8 = 100_000_000n;
const BUFFER_BPS = BigInt(process.env.VAULT_BUFFER_BPS ?? VAULT_DEFAULTS.bufferBps);
const phx = new PhoenixClient();

export interface VaultCtx {
  simProgram: Address;
  mint: Address;
  keeper: KeyPairSigner;
  oracle: KeyPairSigner;
  redis: Pick<Redis, "get" | "set">;
  now: () => Date;
}

export type VaultRow = vault.Vault & { address: Address; symbolStr: string };

export async function allVaults(): Promise<VaultRow[]> {
  const accs = await rpc()
    .getProgramAccounts(programAddress, {
      encoding: "base64",
      filters: [{ memcmp: { offset: 0n, bytes: Buffer.from(vault.VAULT_DISCRIMINATOR).toString("base64") as never, encoding: "base64" } }],
    })
    .send();
  const dec = vault.getVaultDecoder();
  return accs.map((a) => {
    const d = dec.decode(Buffer.from(a.account.data[0], "base64"));
    return { ...d, address: a.pubkey, symbolStr: new TextDecoder().decode(Uint8Array.from(d.symbol)).replace(/\0+$/, "") };
  });
}

async function balance(a: Address): Promise<bigint> {
  const r = await rpc().getTokenAccountBalance(a).send().catch(() => null);
  return r ? BigInt(r.value.amount) : 0n;
}

async function postIx(ctx: VaultCtx, market: Address, st: PhoenixStat): Promise<Instruction> {
  const [config] = await sim.findConfigPda({ programAddress: ctx.simProgram });
  const ix = sim.getPostPricesInstruction(
    {
      oracleAuthority: ctx.oracle,
      config,
      prices: [{ priceE8: toPriceE8(st.mark_price), publishTs: BigInt(Math.floor(Number(st.timestamp_ms) / 1000)), sourceSlot: 0n }],
    },
    { programAddress: ctx.simProgram },
  );
  return { ...ix, accounts: [...ix.accounts, { address: market, role: AccountRole.WRITABLE }] };
}

async function hedgeIx(ctx: VaultCtx, v: VaultRow, kind: "open" | "close", position: Address, nonce = 0n): Promise<Instruction> {
  const [simConfig] = await sim.findConfigPda({ programAddress: ctx.simProgram });
  const [simVault] = await sim.findVaultPda({ programAddress: ctx.simProgram });
  const accounts = {
    keeper: ctx.keeper,
    vault: v.address,
    simConfig,
    simMarket: v.simMarket,
    shortPosition: position,
    tokens: v.tokens,
    buffer: v.buffer,
    simVault,
    usdcMint: ctx.mint,
    simProgram: ctx.simProgram,
    tokenProgram: TOKEN,
  };
  return kind === "open"
    ? vault.getOpenShortInstructionAsync({ ...accounts, nonce }, { programAddress })
    : vault.getCloseShortInstructionAsync(accounts, { programAddress });
}

/** One vault, one pass. Returns what it did, for the log. */
async function keepOne(ctx: VaultCtx, v: VaultRow, st: PhoenixStat | undefined): Promise<string[]> {
  const did: string[] = [];
  if (!st || !(st.mark_price > 0)) return did;
  const mark = toPriceE8(st.mark_price);
  let short = v.hasShort ? await sim.fetchMaybeSimPosition(rpc(), v.shortPosition) : null;

  // 1. Liquidated on the sim.
  if (v.hasShort && short && !short.exists) {
    const ix = vault.getClearShortInstruction({ vault: v.address, shortPosition: v.shortPosition }, { programAddress });
    await send([ix], ctx.keeper);
    did.push("clear_short");
    v = { ...v, hasShort: false };
    short = null;
  }

  const tokens = await balance(v.tokens);
  const value = (tokens * mark) / E8;
  const buffer = await balance(v.buffer);
  const shortMargin = short?.exists ? short.data.margin : 0n;

  // 2. Buffer top-up (10% hysteresis so it doesn't trickle every tick).
  const target = (value * BUFFER_BPS) / BPS;
  if (tokens > 0n && (buffer + shortMargin + v.seededOut) * 10n < target * 9n) {
    const amount = target - buffer - shortMargin - v.seededOut;
    const user = ctx.keeper.address;
    const ix = await vault.getDepositUsdcInstructionAsync(
      {
        user: ctx.keeper,
        vault: v.address,
        simMarket: v.simMarket,
        shortPosition: short?.exists ? v.shortPosition : undefined,
        mint: v.mint,
        tokens: v.tokens,
        buffer: v.buffer,
        usdcMint: ctx.mint,
        userToken: await token2022Ata(user, v.mint),
        userUsdc: await associatedTokenAddress(user, ctx.mint),
        token2022Program: TOKEN_2022_PROGRAM_ADDRESS,
        usdcTokenProgram: TOKEN,
        amount,
        minShares: 1n,
      },
      { programAddress },
    );
    await send([await postIx(ctx, v.simMarket, st), ix], ctx.keeper);
    did.push(`seed +${Number(amount) / 1e6}`);
  }

  // 3. Hedge.
  const sd = short?.exists ? short.data : null;
  const drift = vaultHedgeDriftBps(tokens, sd);
  const moved = mark > (sd?.entryPriceE8 ?? 0n) ? vaultShortMoveBps(mark, sd) : 0n;
  const ixs: Instruction[] = [];
  if (v.hasShort && short?.exists && (tokens === 0n || drift > BigInt(VAULT_DEFAULTS.rebalanceDriftBps) || moved > BigInt(VAULT_DEFAULTS.marginResetBps))) {
    ixs.push(await hedgeIx(ctx, v, "close", v.shortPosition));
  }
  const needOpen = tokens > 0n && value > 1_000_000n && (!v.hasShort || ixs.length > 0);
  if (needOpen) {
    const nonce = randomBytes(8).readBigUInt64LE() >> 1n;
    const [position] = await getProgramDerivedAddress({
      programAddress: ctx.simProgram,
      seeds: ["position", getAddressEncoder().encode(v.address), u64le(nonce)],
    });
    ixs.push(await hedgeIx(ctx, v, "open", position, nonce));
  }
  if (ixs.length) {
    await send([await postIx(ctx, v.simMarket, st), ...ixs], ctx.keeper);
    did.push(tokens === 0n ? "hedge close (nothing deposited)" : `hedge ${ixs.length === 2 ? "rebalance" : "open"} (drift ${Number(drift) / 100}%)`);
  }

  // 4. Funding, hourly: Phoenix's realized hourly rates since the last post, on the short's notional.
  if (short?.exists && !ixs.length) {
    const key = `vault:funding:${v.symbolStr}`;
    const nowS = Math.floor(ctx.now().getTime() / 1000);
    const last = Number((await ctx.redis.get(key)) ?? 0);
    if (!last) await ctx.redis.set(key, String(nowS));
    else if (nowS - last >= VAULT_DEFAULTS.fundingEveryS) {
      const rates = await realizedFunding(v.symbolStr, last, nowS);
      if (rates.length) {
        const sum = rates.reduce((a, r) => a + r.rate, 0);
        const cap = (short.data.notional * BigInt(VAULT_DEFAULTS.maxFundingBps)) / BPS;
        let amount = BigInt(Math.round(Number(short.data.notional) * sum));
        if (amount > cap) amount = cap;
        if (amount < -cap) amount = -cap;
        if (amount < 0n && -amount > buffer) amount = -buffer;
        const periodS = rates.at(-1)!.ts - last;
        const ix = vault.getAccrueFundingInstruction(
          {
            keeper: ctx.keeper,
            config: (await vault.findConfigPda({ programAddress }))[0],
            vault: v.address,
            shortPosition: v.shortPosition,
            buffer: v.buffer,
            keeperUsdc: await associatedTokenAddress(ctx.keeper.address, ctx.mint),
            usdcMint: ctx.mint,
            tokenProgram: TOKEN,
            amount,
            rateE9PerH: BigInt(Math.round((sum / rates.length) * 1e9)),
            periodS: Math.max(1, periodS),
          },
          { programAddress },
        );
        await send([ix], ctx.keeper);
        await ctx.redis.set(key, String(rates.at(-1)!.ts));
        did.push(`funding ${Number(amount) / 1e6} over ${rates.length}h @ avg ${((sum / rates.length) * 100).toFixed(5)}%/h`);
      }
    }
  }
  return did;
}

/** Phoenix's realized hourly funding in (fromS, toS], as fractions of notional (+ = longs paid shorts). */
async function realizedFunding(symbol: string, fromS: number, toS: number): Promise<{ ts: number; rate: number }[]> {
  const r = await fetch(`https://perp-api.phoenix.trade/v1/funding/${symbol}/rates?startTime=${(fromS + 1) * 1000}&endTime=${toS * 1000}&limit=1000`);
  if (!r.ok) return [];
  const body = (await r.json()) as { rates?: { timestamp: number | string; fundingRatePercentage: string }[] };
  return (body.rates ?? [])
    .map((x) => ({ ts: typeof x.timestamp === "number" ? x.timestamp : Math.floor(Date.parse(x.timestamp) / 1000), rate: Number(x.fundingRatePercentage) / 100 }))
    .filter((x) => x.ts > fromS && x.ts <= toS && Number.isFinite(x.rate))
    .sort((a, b) => a.ts - b.ts);
}

function u64le(n: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
}

export async function vaultKeeper(ctx: VaultCtx): Promise<void> {
  const vaults = await allVaults();
  if (!vaults.length) return;
  // Only vaults with something in them or a short to manage.
  const active = vaults.filter((v) => v.totalShares > 0n || v.hasShort);
  if (!active.length) return;
  const stats = new Map((await phx.latestStats()).map((s) => [s.symbol, s]));
  const failed: string[] = [];
  for (const v of active) {
    try {
      const did = await keepOne(ctx, v, stats.get(v.symbolStr));
      if (did.length) log("vault-keeper", v.symbolStr, { did });
    } catch (e) {
      failed.push(`${v.symbolStr}: ${(e as Error).message.slice(0, 200)}`);
    }
  }
  if (failed.length) throw new Error(`vault-keeper: ${failed.join(" | ")}`);
}
