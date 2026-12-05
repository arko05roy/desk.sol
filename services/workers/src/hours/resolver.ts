/**
 * hour-resolver (PRD v2 §6.3 step 5, V3.3). After end_ts + 60 s, once the price indexer has
 * passed that point: Up/Down from the opening-tx post and the close reference, touch markets
 * from every applied post in the hour; resolve each pm-AMM market; store the evidence.
 */
import { address } from "@solana/kit";
import { PublicKey } from "@solana/web3.js";
import { and, asc, eq, gt, gte, hours, inArray, lte, pricePosts, type Db } from "@desk/db";
import { router } from "@desk/sdk";
import type { PmAmmVenue } from "@desk/venues";
import { log } from "../lib/chain.js";
import { rpc } from "../lib/kit.js";
import { CLOSE_WINDOW_S, resolveHour, type HourEvidence, type Post, type Side } from "./resolve.js";

const DEFAULT_PUBKEY = "11111111111111111111111111111111";
const upper = (s: Side) => (s === "yes" ? "YES" : "NO") as "YES" | "NO";

export interface ResolverCtx {
  db: Db;
  now: () => Date;
  pm: PmAmmVenue;
}

type HourRow = typeof hours.$inferSelect;
const toPost = (r: typeof pricePosts.$inferSelect): Post => ({
  priceE8: r.priceE8,
  blockTime: Math.floor(r.blockTime.getTime() / 1000),
  phoenixTs: r.phoenixTs,
  mainnetSlot: r.mainnetSlot,
  tx: r.tx,
  seq: r.seq,
});

/** The evidence for an hour from `price_posts` + its HourBook. Also used by the I3 replay. */
export async function hourEvidence(db: Db, row: HourRow): Promise<HourEvidence & { touchDownMarket: string | null; touchUpMarket: string | null }> {
  const book = (await router.fetchHourBook(rpc(), address(row.hourBook!))).data;
  const startS = Number(book.hourStart);
  const endS = Number(book.endTs);
  const rows = await db
    .select()
    .from(pricePosts)
    .where(
      and(
        eq(pricePosts.symbol, row.symbol),
        eq(pricePosts.applied, true),
        gte(pricePosts.blockTime, new Date((startS - 3600) * 1000)),
        lte(pricePosts.blockTime, new Date((endS + CLOSE_WINDOW_S) * 1000)),
      ),
    )
    .orderBy(asc(pricePosts.seq));
  const posts = rows.map(toPost);
  const openRow = rows.find((r) => r.tx === row.createTx);
  // The opening post is in price_posts once indexed; the HourBook holds the same price.
  const open: Post = openRow
    ? toPost(openRow)
    : { priceE8: book.openE8, blockTime: startS, phoenixTs: Number(book.openPublishTs), mainnetSlot: null, tx: row.createTx ?? "", seq: -1n };
  if (open.priceE8 !== book.openE8) throw new Error(`${row.id}: opening post ${open.priceE8} != HourBook open ${book.openE8}`);
  const touchDown = book.touchDownMarket !== DEFAULT_PUBKEY ? book.touchDownMarket : null;
  const touchUp = book.touchUpMarket !== DEFAULT_PUBKEY ? book.touchUpMarket : null;
  const ev = resolveHour({
    rule: row.ruleText,
    startS,
    endS,
    open,
    posts,
    downLevelE8: touchDown ? book.downLevelE8 : null,
    upLevelE8: touchUp ? book.upLevelE8 : null,
  });
  return { ...ev, touchDownMarket: touchDown, touchUpMarket: touchUp };
}

/** Resolve unless already resolved; a market resolved the other way is an error. */
async function resolveMarket(pm: PmAmmVenue, market: string, side: Side): Promise<string | null> {
  const m = await pm.fetchMarket(new PublicKey(market));
  if (m.resolved) {
    // pm-AMM winning_side: 1 = YES, 2 = NO (0 = unresolved).
    const got: Side = m.winningSide === 1 ? "yes" : "no";
    if (got !== side) throw new Error(`market ${market} already resolved ${got}, evidence says ${side}`);
    return null;
  }
  return pm.resolve(new PublicKey(market), side);
}

export async function hourResolver(ctx: ResolverCtx): Promise<string[]> {
  const nowS = Math.floor(ctx.now().getTime() / 1000);
  const ready = new Date((nowS - CLOSE_WINDOW_S) * 1000);
  const due = await ctx.db.select().from(hours).where(and(inArray(hours.state, ["LP_WITHDRAWN"]), lte(hours.endTs, ready)));
  const done: string[] = [];
  for (const row of due) {
    try {
      const endS = Math.floor(row.endTs.getTime() / 1000);
      // The indexer must be past the close window, or a late close post could be missed.
      const [past] = await ctx.db
        .select({ seq: pricePosts.seq })
        .from(pricePosts)
        .where(gt(pricePosts.blockTime, new Date((endS + CLOSE_WINDOW_S) * 1000)))
        .limit(1);
      if (!past) {
        log("hour-resolver", "waiting for the price indexer", { id: row.id });
        continue;
      }
      const ev = await hourEvidence(ctx.db, row);
      // Refund windows (PRD V8) have no Up/Down market: only their touch markets resolve.
      const txs: Record<string, string | null> = { updown: row.updownMarket ? await resolveMarket(ctx.pm, row.updownMarket, ev.updown) : null };
      if (ev.touchDownMarket && ev.touchDown) txs.touchDown = await resolveMarket(ctx.pm, ev.touchDownMarket, ev.touchDown.side);
      if (ev.touchUpMarket && ev.touchUp) txs.touchUp = await resolveMarket(ctx.pm, ev.touchUpMarket, ev.touchUp.side);
      await ctx.db
        .update(hours)
        .set({
          state: "RESOLVED",
          resolutionUpdown: row.updownMarket ? upper(ev.updown) : null,
          resolutionTouchDown: ev.touchDown ? upper(ev.touchDown.side) : null,
          resolutionTouchUp: ev.touchUp ? upper(ev.touchUp.side) : null,
          touchDownMarket: ev.touchDownMarket,
          touchUpMarket: ev.touchUpMarket,
          evidence: { ...ev, resolveTxs: txs, resolvedAt: new Date().toISOString() },
          updatedAt: new Date(),
        })
        .where(eq(hours.id, row.id));
      log("hour-resolver", "resolved", { id: row.id, kind: row.kind, updown: row.updownMarket ? (ev.updown === "yes" ? "UP" : "DOWN") : null, open: ev.open.priceE8, close: ev.close.priceE8, closePick: ev.close.pick, touchDown: ev.touchDown?.side, touchUp: ev.touchUp?.side });
      done.push(row.id);
    } catch (e) {
      log("hour-resolver", "failed", { id: row.id, error: (e as Error).message.slice(0, 400) });
    }
  }
  return done;
}
