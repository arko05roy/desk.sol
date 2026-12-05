/**
 * price-indexer (PRD v2 §6.3 step 1, V1.2). Records every `post_prices` entry that landed
 * on-chain into `price_posts`: relay rounds *and* the price posts carried inside user
 * transactions. All of them are signed by the oracle key, so walking that key's
 * signatures finds every post, whoever submitted it.
 *
 * `applied` mirrors the program: an entry is applied only when its publish_ts is newer than
 * the market's last applied one, otherwise the sim skips it and never prices on it. Hourly
 * and touch markets resolve from applied rows, which are exactly the prices the sim used to
 * liquidate, so "liquidated ⇒ refunded" (I2) can be checked row by row.
 *
 * Reads at `finalized`, so a row is never rolled back.
 *
 *   tsx src/price-indexer.ts          # one pass
 */
import type { Connection, ConfirmedSignatureInfo, PublicKey, VersionedTransactionResponse } from "@solana/web3.js";
import { eq, indexerCursors, pricePosts, type Db } from "@desk/db";
import type { DecodedPricePost, SimClient } from "@desk/venues";
import { chunk, log } from "./lib/chain.js";

export const CURSOR = "price-posts";
/** First run with no cursor: index this many recent oracle transactions, not all history. */
const BACKFILL_TXS = Number(process.env.PRICE_INDEX_BACKFILL ?? 50);
/** Per call (~240 ms per tx on our RPC, so ≤ ~30 s). A tick that falls behind catches up
 *  over the next ticks, oldest first; a failed run commits nothing and is simply retried. */
const MAX_TXS_PER_RUN = Number(process.env.PRICE_INDEX_MAX_TXS ?? 120);
const SIG_PAGE = 1_000;
const MAX_SIG_PAGES = 10;
const TX_BATCH = 25;

export type PostRow = typeof pricePosts.$inferInsert;
/** market (base58) → last applied publish_ts. */
export type AppliedState = Record<string, number>;

export interface LandedTx {
  signature: string;
  slot: number;
  blockTime: number;
  posts: DecodedPricePost[];
}

/**
 * Pure: turns landed transactions (oldest first) into rows, deciding `applied` the way
 * `handle_post_prices` does. Returns the rows and the updated per-market state.
 */
export function toRows(
  txs: LandedTx[],
  symbolOf: (market: string) => string | undefined,
  state: AppliedState,
): { rows: PostRow[]; state: AppliedState } {
  const next: AppliedState = { ...state };
  const rows: PostRow[] = [];
  let lastSlot = -1;
  let posInSlot = 0;
  for (const t of txs) {
    posInSlot = t.slot === lastSlot ? posInSlot + 1 : 0;
    lastSlot = t.slot;
    t.posts.forEach((p, i) => {
      const market = p.market.toBase58();
      const symbol = symbolOf(market);
      if (!symbol) throw new Error(`price post to unknown sim market ${market} in ${t.signature}`);
      const applied = p.publishTs > (next[market] ?? -Infinity);
      if (applied) next[market] = p.publishTs;
      rows.push({
        symbol,
        market,
        priceE8: p.priceE8,
        phoenixTs: p.publishTs,
        mainnetSlot: p.sourceSlot,
        tx: t.signature,
        devnetSlot: BigInt(t.slot),
        blockTime: new Date(t.blockTime * 1000),
        seq: BigInt(t.slot) * 1_000_000n + BigInt(posInSlot) * 1_000n + BigInt(i),
        applied,
      });
    });
  }
  return { rows, state: next };
}

/** Successful oracle signatures newer than `until`, oldest first, at most `max`. */
async function newSignatures(conn: Connection, oracle: PublicKey, until: string | undefined, max: number): Promise<ConfirmedSignatureInfo[]> {
  const out: ConfirmedSignatureInfo[] = [];
  let before: string | undefined;
  for (let page = 0; ; page++) {
    const limit = until ? SIG_PAGE : Math.min(SIG_PAGE, max);
    const sigs = await conn.getSignaturesForAddress(oracle, { until, before, limit }, "finalized");
    out.push(...sigs);
    if (sigs.length < limit || !until) break;
    // Walking on would leave a hole between the cursor and the oldest page fetched.
    if (page + 1 >= MAX_SIG_PAGES) throw new Error(`price-indexer is over ${MAX_SIG_PAGES * SIG_PAGE} oracle txs behind; raise PRICE_INDEX_MAX_TXS and rerun`);
    before = sigs[sigs.length - 1]!.signature;
  }
  // RPC returns newest first; walk oldest first so `applied` follows chain order.
  return out.reverse().slice(0, max);
}

export interface IndexCtx {
  db: Db;
  conn: Connection;
  sim: SimClient;
}

export async function indexPricePosts(ctx: IndexCtx): Promise<{ txs: number; posts: number; applied: number }> {
  const cfg = await ctx.sim.fetchConfig();
  if (!cfg) throw new Error("sim config not found");
  const oracle = cfg.oracleAuthority as PublicKey;

  const [cursor] = await ctx.db.select().from(indexerCursors).where(eq(indexerCursors.name, CURSOR));
  const sigs = await newSignatures(ctx.conn, oracle, cursor?.signature, cursor ? MAX_TXS_PER_RUN : BACKFILL_TXS);
  if (!sigs.length) return { txs: 0, posts: 0, applied: 0 };

  const landed: LandedTx[] = [];
  for (const batch of chunk(sigs, TX_BATCH)) {
    const txs = await ctx.conn.getTransactions(
      batch.map((s) => s.signature),
      { maxSupportedTransactionVersion: 0, commitment: "finalized" },
    );
    txs.forEach((tx: VersionedTransactionResponse | null, i) => {
      const sig = batch[i]!;
      if (!tx) throw new Error(`finalized tx ${sig.signature} not returned by RPC`);
      if (tx.meta?.err) return; // failed: nothing applied
      landed.push({ signature: sig.signature, slot: tx.slot, blockTime: tx.blockTime ?? sig.blockTime ?? 0, posts: ctx.sim.decodePricePosts(tx) });
    });
  }

  const markets = new Map((await ctx.sim.fetchMarkets()).map((m) => [m.address.toBase58(), m.symbol]));
  const { rows, state } = toRows(landed, (m) => markets.get(m), (cursor?.state ?? {}) as AppliedState);
  const last = sigs[sigs.length - 1]!;

  await ctx.db.transaction(async (tx) => {
    for (const r of chunk(rows, 500)) await tx.insert(pricePosts).values(r).onConflictDoNothing();
    await tx
      .insert(indexerCursors)
      .values({ name: CURSOR, signature: last.signature, slot: BigInt(last.slot), state })
      .onConflictDoUpdate({ target: indexerCursors.name, set: { signature: last.signature, slot: BigInt(last.slot), state, updatedAt: new Date() } });
  });
  return { txs: sigs.length, posts: rows.length, applied: rows.filter((r) => r.applied).length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { createDb } = await import("@desk/db");
  const { connect, simClient } = await import("./lib/chain.js");
  const { db, close } = createDb();
  const conn = connect();
  indexPricePosts({ db, conn, sim: simClient(conn) })
    .then((r) => log("price-indexer", "done", r))
    .catch((e) => {
      log("price-indexer", "failed", { error: (e as Error).message });
      process.exitCode = 1;
    })
    .finally(() => close());
}
