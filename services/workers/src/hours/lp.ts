/**
 * The hours' liquidity (PRD v2 §3.1.4, §4 "vault", §6.3 steps 3 and 7, V3.2).
 *
 *   lp-withdrawer  at end_ts − LP_WITHDRAW_LEAD_S: withdraw all LP shares (→ YES + NO), redeem the
 *                  matched pairs (→ USDC). The unmatched side waits for resolution.
 *   lp-reclaimer   after resolution: claim LP residuals and the leftover winning side, and book
 *                  the creator fees other people's swaps paid into the LP wallet.
 *   reconcileHour  ledger total == the LP wallet's USDC change over every tx touching the
 *                  hour's markets, measured from chain, and nothing left to claim.
 *
 * Every ledger amount is measured from the transaction's token balances, not computed, so
 * the ledger reconciles to the base unit. One market per transaction keeps that exact.
 */
import { and, eq, hours, inArray, lte, vaultLedger, type Db } from "@desk/db";
import type { KeyPairSigner } from "@solana/kit";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, PublicKey, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { HOUR_DEFAULTS } from "@desk/shared";
import type { PmAmmVenue } from "@desk/venues";
import { log } from "../lib/chain.js";
import { fromWeb3, send } from "../lib/kit.js";
import { vaultReclaim, vaultSeeded, vaultWithdraw } from "./vault-lp.js";

export const LP_WITHDRAW_LEAD_S = Number(process.env.LP_WITHDRAW_LEAD_S ?? HOUR_DEFAULTS.lpWithdrawLeadS);

export interface LpCtx {
  db: Db;
  now: () => Date;
  pm: PmAmmVenue;
  creator: KeyPairSigner;
  /** S3: signs the vault's pm_lp calls for markets a holder vault seeded. */
  keeper?: KeyPairSigner;
}

type HourRow = typeof hours.$inferSelect;
export const marketsOf = (h: HourRow): string[] => [h.updownMarket, h.touchDownMarket, h.touchUpMarket].filter((m): m is string => !!m);

/** An owner's change in one mint over a confirmed transaction, from its token balances. */
export async function tokenDelta(conn: Connection, sig: string, owner: string, mint: string): Promise<bigint> {
  for (let i = 0; i < 10; i++) {
    const tx = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
    if (tx?.meta) {
      const sum = (bs: typeof tx.meta.preTokenBalances) =>
        (bs ?? []).filter((b) => b.owner === owner && b.mint === mint).reduce((a, b) => a + BigInt(b.uiTokenAmount.amount), 0n);
      return sum(tx.meta.postTokenBalances) - sum(tx.meta.preTokenBalances);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`tokenDelta: ${sig} not found`);
}

async function balance(conn: Connection, ata: PublicKey): Promise<bigint> {
  try {
    return BigInt((await conn.getTokenAccountBalance(ata, "confirmed")).value.amount);
  } catch {
    return 0n; // no account = nothing held
  }
}

interface Holdings {
  yesMint: PublicKey;
  noMint: PublicKey;
  collateralMint: PublicKey;
  resolved: boolean;
  shares: bigint;
  excessYes: bigint;
  excessNo: bigint;
  yes: bigint;
  no: bigint;
}

async function holdings(ctx: LpCtx, market: PublicKey): Promise<Holdings> {
  const owner = new PublicKey(ctx.creator.address);
  const m = await ctx.pm.fetchMarket(market);
  const pos = await ctx.pm.client.fetchLpPosition(market, owner);
  const conn = ctx.pm.connection;
  return {
    yesMint: m.yesMint,
    noMint: m.noMint,
    collateralMint: m.collateralMint,
    resolved: m.resolved,
    shares: pos ? BigInt(pos.shares.toString()) : 0n,
    excessYes: pos ? BigInt(pos.excessYes?.toString() ?? "0") : 0n,
    excessNo: pos ? BigInt(pos.excessNo?.toString() ?? "0") : 0n,
    yes: await balance(conn, getAssociatedTokenAddressSync(m.yesMint, owner)),
    no: await balance(conn, getAssociatedTokenAddressSync(m.noMint, owner)),
  };
}

/** Sends web3.js instructions as the creator; returns the signature and the creator's USDC change. */
async function sendAsCreator(ctx: LpCtx, ixs: TransactionInstruction[], usdcMint: PublicKey): Promise<{ tx: string; usdc: bigint }> {
  const tx = await send(
    [ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }), ...ixs].map((ix) =>
      fromWeb3(ix, [ctx.creator]),
    ),
    ctx.creator,
  );
  return { tx, usdc: await tokenDelta(ctx.pm.connection, tx, ctx.creator.address, usdcMint.toBase58()) };
}

function ataIxs(owner: PublicKey, mints: PublicKey[]): TransactionInstruction[] {
  return mints.map((mint) => createAssociatedTokenAccountIdempotentInstruction(owner, getAssociatedTokenAddressSync(mint, owner), owner, mint));
}

async function book(db: Db, hourId: string, market: string, kind: string, usdc: bigint, tx: string, tokens?: Record<string, string>) {
  await db.insert(vaultLedger).values({ hourId, market, kind, usdcDelta: usdc, tx, tokens }).onConflictDoNothing();
}

/** Withdraw all shares and redeem matched pairs for one market. Idempotent. */
async function withdrawMarket(ctx: LpCtx, hourId: string, marketB58: string, symbol?: string): Promise<void> {
  const vs = symbol && ctx.keeper ? await vaultSeeded(symbol, marketB58) : null;
  if (vs) return vaultWithdraw(ctx, vs);
  const market = new PublicKey(marketB58);
  const owner = new PublicKey(ctx.creator.address);
  let h = await holdings(ctx, market);
  if (h.shares > 0n) {
    const ix = await ctx.pm.client.ix.withdrawLiquidity({ signer: owner, market, sharesToBurn: h.shares });
    const r = await sendAsCreator(ctx, [...ataIxs(owner, [h.yesMint, h.noMint]), ix], h.collateralMint);
    const after = await holdings(ctx, market);
    await book(ctx.db, hourId, marketB58, "WITHDRAW", r.usdc, r.tx, { yes: String(after.yes - h.yes), no: String(after.no - h.no), shares: String(h.shares) });
    h = after;
  }
  const pairs = h.yes < h.no ? h.yes : h.no;
  if (pairs > 0n) {
    const ix = await ctx.pm.client.ix.redeemPair({ signer: owner, market, amount: pairs });
    const r = await sendAsCreator(ctx, [ix], h.collateralMint);
    await book(ctx.db, hourId, marketB58, "REDEEM", r.usdc, r.tx, { yes: String(-pairs), no: String(-pairs) });
  }
}

export async function lpWithdrawer(ctx: LpCtx): Promise<string[]> {
  const cutoff = new Date(ctx.now().getTime() + LP_WITHDRAW_LEAD_S * 1000);
  const due = await ctx.db.select().from(hours).where(and(eq(hours.state, "OPEN"), lte(hours.endTs, cutoff)));
  // In parallel: every second after T−120 s is open to trades against a near-known outcome.
  const results = await Promise.all(
    due.map(async (row) => {
      try {
        await Promise.all(marketsOf(row).map((m) => withdrawMarket(ctx, row.id, m, row.symbol)));
        await ctx.db.update(hours).set({ state: "LP_WITHDRAWN", updatedAt: new Date() }).where(eq(hours.id, row.id));
        const lateS = Math.round((ctx.now().getTime() - (row.endTs.getTime() - LP_WITHDRAW_LEAD_S * 1000)) / 1000);
        log("lp-withdrawer", "withdrawn", { id: row.id, lateS });
        return row.id;
      } catch (e) {
        log("lp-withdrawer", "failed", { id: row.id, error: (e as Error).message.slice(0, 400) });
        return null;
      }
    }),
  );
  return results.filter((x): x is string => !!x);
}

/** Books creator fees: the LP wallet's USDC change in every tx on the market that isn't ours. */
async function bookFees(ctx: LpCtx, hourId: string, marketB58: string, usdcMint: string): Promise<void> {
  const ours = new Set((await ctx.db.select({ tx: vaultLedger.tx }).from(vaultLedger).where(eq(vaultLedger.hourId, hourId))).map((r) => r.tx));
  const sigs = await ctx.pm.connection.getSignaturesForAddress(new PublicKey(marketB58), { limit: 1000 }, "confirmed");
  for (const s of sigs) {
    if (s.err || ours.has(s.signature)) continue;
    const d = await tokenDelta(ctx.pm.connection, s.signature, ctx.creator.address, usdcMint);
    if (d !== 0n) await book(ctx.db, hourId, marketB58, "FEE", d, s.signature);
  }
}

async function reclaimMarket(ctx: LpCtx, hourId: string, marketB58: string, symbol?: string): Promise<boolean> {
  const vs = symbol && ctx.keeper ? await vaultSeeded(symbol, marketB58) : null;
  if (vs) return vaultReclaim(ctx, vs);
  const market = new PublicKey(marketB58);
  const owner = new PublicKey(ctx.creator.address);
  let h = await holdings(ctx, market);
  if (!h.resolved) return false;
  if (h.shares > 0n) {
    // Missed the withdraw window (worker down): withdraw now, the pool is settled anyway.
    await withdrawMarket(ctx, hourId, marketB58);
    h = await holdings(ctx, market);
  }
  if (h.excessYes > 0n || h.excessNo > 0n) {
    const ix = await ctx.pm.client.ix.claimLpResiduals({ signer: owner, market });
    const r = await sendAsCreator(ctx, [...ataIxs(owner, [h.yesMint, h.noMint]), ix], h.collateralMint);
    await book(ctx.db, hourId, marketB58, "RESIDUAL", r.usdc, r.tx, { yes: String(h.excessYes), no: String(h.excessNo) });
    h = await holdings(ctx, market);
  }
  if (h.yes > 0n || h.no > 0n) {
    const ix = await ctx.pm.client.ix.claimWinnings({ signer: owner, market });
    const r = await sendAsCreator(ctx, [ix], h.collateralMint);
    await book(ctx.db, hourId, marketB58, "CLAIM", r.usdc, r.tx, { yes: String(-h.yes), no: String(-h.no) });
  }
  await bookFees(ctx, hourId, marketB58, h.collateralMint.toBase58());
  return true;
}

export async function lpReclaimer(ctx: LpCtx): Promise<string[]> {
  const due = await ctx.db.select().from(hours).where(eq(hours.state, "RESOLVED"));
  const done: string[] = [];
  for (const row of due) {
    try {
      let all = true;
      for (const m of marketsOf(row)) all = (await reclaimMarket(ctx, row.id, m, row.symbol)) && all;
      if (!all) continue;
      await ctx.db.update(hours).set({ state: "LP_RECLAIMED", updatedAt: new Date() }).where(eq(hours.id, row.id));
      const rec = await reconcileHour(ctx, row);
      log("lp-reclaimer", "reclaimed", { id: row.id, pnl: rec.ledger.toString(), ok: rec.ok });
      done.push(row.id);
    } catch (e) {
      log("lp-reclaimer", "failed", { id: row.id, error: (e as Error).message.slice(0, 400) });
    }
  }
  return done;
}

export interface HourReconciliation {
  id: string;
  /** Sum of the hour's ledger entries (the LP's P&L on the hour, base units). */
  ledger: bigint;
  /** The LP wallet's USDC change over every confirmed tx on the hour's markets. */
  chain: bigint;
  /** Shares, residuals and outcome tokens still held (0 once reclaimed). */
  claimable: bigint;
  ok: boolean;
}

export async function reconcileHour(ctx: LpCtx, row: HourRow): Promise<HourReconciliation> {
  const entries = await ctx.db.select().from(vaultLedger).where(eq(vaultLedger.hourId, row.id));
  const ledger = entries.reduce((a, e) => a + e.usdcDelta, 0n);
  let chain = 0n;
  let claimable = 0n;
  const seen = new Set<string>();
  for (const m of marketsOf(row)) {
    const h = await holdings(ctx, new PublicKey(m));
    claimable += h.shares + h.excessYes + h.excessNo + h.yes + h.no;
    const sigs = await ctx.pm.connection.getSignaturesForAddress(new PublicKey(m), { limit: 1000 }, "confirmed");
    for (const s of sigs) {
      if (s.err || seen.has(s.signature)) continue;
      seen.add(s.signature);
      chain += await tokenDelta(ctx.pm.connection, s.signature, ctx.creator.address, h.collateralMint.toBase58());
    }
  }
  return { id: row.id, ledger, chain, claimable, ok: ledger === chain && claimable === 0n };
}

export async function reconcileAll(ctx: LpCtx, ids?: string[]): Promise<HourReconciliation[]> {
  const rows = ids?.length
    ? await ctx.db.select().from(hours).where(inArray(hours.id, ids))
    : await ctx.db.select().from(hours).where(eq(hours.state, "LP_RECLAIMED"));
  const out: HourReconciliation[] = [];
  for (const r of rows) out.push(await reconcileHour(ctx, r));
  return out;
}
