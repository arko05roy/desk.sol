/**
 * Pure hour resolution (PRD v2 §3.1.2, §3.2.2; V3.3). Inputs are applied `price_posts` rows;
 * outputs are the sides and the evidence. No I/O; unit-tested, and replayed by the
 * invariant checker (I3).
 */

/** The close reference may be posted up to this long after end_ts (v1 SNAPSHOT_LATE_S rule). */
export const CLOSE_WINDOW_S = 60;

export interface Post {
  priceE8: bigint;
  /** Devnet block time of the post's tx (when it was "posted on-chain"). */
  blockTime: number;
  phoenixTs: number;
  mainnetSlot: bigint | null;
  tx: string;
  seq: bigint;
}

export type Side = "yes" | "no";

export interface PostRef {
  priceE8: string;
  blockTime: number;
  phoenixTs: number;
  mainnetSlot: string | null;
  tx: string;
  /** "at_or_after" = first post in [boundary, boundary + 60 s]; "before" = last one before. */
  pick: "at_or_after" | "before" | "opening_tx";
}

export interface TouchResult {
  levelE8: string;
  side: Side;
  /** First post at or beyond the level, if any. */
  firstTouch: PostRef | null;
  /** Lowest (down) / highest (up) applied price in the hour. */
  extremeE8: string | null;
}

export interface HourEvidence {
  rule: string;
  open: PostRef;
  close: PostRef;
  updown: Side;
  touchDown: TouchResult | null;
  touchUp: TouchResult | null;
  postsInHour: number;
}

const ref = (p: Post, pick: PostRef["pick"]): PostRef => ({
  priceE8: p.priceE8.toString(),
  blockTime: p.blockTime,
  phoenixTs: p.phoenixTs,
  mainnetSlot: p.mainnetSlot?.toString() ?? null,
  tx: p.tx,
  pick,
});

const bySeq = (a: Post, b: Post) => (a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0);

/** First applied post at or after `t` if within the window, else the last one before `t`. */
export function referenceAt(posts: Post[], t: number): PostRef | null {
  const sorted = [...posts].sort(bySeq);
  const after = sorted.find((p) => p.blockTime >= t && p.blockTime <= t + CLOSE_WINDOW_S);
  if (after) return ref(after, "at_or_after");
  const before = sorted.filter((p) => p.blockTime < t).at(-1);
  return before ? ref(before, "before") : null;
}

/** Touch: any applied post with start ≤ block time ≤ end at or beyond the level. */
export function touch(posts: Post[], startS: number, endS: number, dir: "down" | "up", levelE8: bigint): TouchResult {
  const inHour = posts.filter((p) => p.blockTime >= startS && p.blockTime <= endS).sort(bySeq);
  const hit = inHour.find((p) => (dir === "down" ? p.priceE8 <= levelE8 : p.priceE8 >= levelE8));
  const extreme = inHour.reduce<bigint | null>((m, p) => (m === null ? p.priceE8 : dir === "down" ? (p.priceE8 < m ? p.priceE8 : m) : p.priceE8 > m ? p.priceE8 : m), null);
  return { levelE8: levelE8.toString(), side: hit ? "yes" : "no", firstTouch: hit ? ref(hit, "at_or_after") : null, extremeE8: extreme?.toString() ?? null };
}

export interface ResolveInput {
  rule: string;
  startS: number;
  endS: number;
  /** The post in the hour's opening transaction (HourBook.open_e8 / open_publish_ts). */
  open: Post;
  /** Applied posts for the symbol from start − 1 h to end + 60 s. */
  posts: Post[];
  downLevelE8?: bigint | null;
  upLevelE8?: bigint | null;
}

/** Up (YES) iff close > open; a tie is Down (NO). */
export function resolveHour(i: ResolveInput): HourEvidence {
  const close = referenceAt(i.posts, i.endS);
  if (!close) throw new Error("no close reference post");
  return {
    rule: i.rule,
    open: ref(i.open, "opening_tx"),
    close,
    updown: BigInt(close.priceE8) > i.open.priceE8 ? "yes" : "no",
    touchDown: i.downLevelE8 ? touch(i.posts, i.startS, i.endS, "down", i.downLevelE8) : null,
    touchUp: i.upLevelE8 ? touch(i.posts, i.startS, i.endS, "up", i.upLevelE8) : null,
    postsInHour: i.posts.filter((p) => p.blockTime >= i.startS && p.blockTime <= i.endS).length,
  };
}
