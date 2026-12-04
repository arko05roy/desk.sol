/**
 * Expected move (PRD §5.5): the median absolute earnings reaction over the last 8 reports,
 * blended with recent realized volatility. Pure; prices and release times come in.
 *
 * Reaction per report:
 *   BMO on D:      close(prev trading day) → open(D)
 *   AMC on D:      close(D) → open(next trading day)
 *   UNKNOWN on D:  close(prev) → close(next)  (spans either case; used for foreign filers)
 */
import type { Timing } from "./moments.js";

export interface Bar {
  date: string; // YYYY-MM-DD
  open: number;
  close: number;
}

export interface Release {
  date: string; // New York calendar day of the release
  timing: Timing;
}

export interface Reaction extends Release {
  from: number;
  to: number;
  moveBps: number;
}

export const MAX_REACTIONS = 8;
export const MIN_REACTIONS = 4;
export const VOL_LOOKBACK = 60;
/** Weight of the earnings median vs. realized vol in the blend. */
export const MEDIAN_WEIGHT = 0.75;

export function reactions(bars: Bar[], releases: Release[]): Reaction[] {
  const sorted = [...bars].sort((a, b) => a.date.localeCompare(b.date));
  const idx = new Map(sorted.map((b, i) => [b.date, i]));
  const out: Reaction[] = [];
  for (const r of [...releases].sort((a, b) => b.date.localeCompare(a.date))) {
    // The release day may be a non-trading day (weekend 8-K): align to the next bar.
    let i = idx.get(r.date);
    let timing = r.timing;
    if (i === undefined) {
      i = sorted.findIndex((b) => b.date > r.date);
      if (i <= 0) continue;
      timing = "BMO";
    }
    const prev = sorted[i - 1];
    const cur = sorted[i]!;
    const next = sorted[i + 1];
    let from: number | undefined, to: number | undefined;
    if (timing === "BMO" && prev) [from, to] = [prev.close, cur.open];
    else if (timing === "AMC" && next) [from, to] = [cur.close, next.open];
    else if (timing === "UNKNOWN" && prev && next) [from, to] = [prev.close, next.close];
    if (!from || !to) continue;
    out.push({ ...r, timing, from, to, moveBps: Math.round(Math.abs(to / from - 1) * 10_000) });
    if (out.length === MAX_REACTIONS) break;
  }
  return out;
}

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Daily close-to-close log-return stdev over the last `n` sessions, skipping reaction days. */
export function dailyVol(bars: Bar[], skipDates: Set<string>, n = VOL_LOOKBACK): number {
  const s = [...bars].sort((a, b) => a.date.localeCompare(b.date));
  const rets: number[] = [];
  for (let i = s.length - 1; i > 0 && rets.length < n; i--) {
    if (skipDates.has(s[i]!.date) || skipDates.has(s[i - 1]!.date)) continue;
    rets.push(Math.log(s[i]!.close / s[i - 1]!.close));
  }
  if (rets.length < 20) return NaN;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  return Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1));
}

export interface ExpectedMove {
  bps: number;
  medianBps: number;
  volBps: number;
  reactions: Reaction[];
  method: string;
}

/** Null when there are fewer than MIN_REACTIONS usable reports: shown as not tradable, never guessed. */
export function expectedMove(bars: Bar[], releases: Release[]): ExpectedMove | null {
  const rx = reactions(bars, releases);
  if (rx.length < MIN_REACTIONS) return null;
  const med = median(rx.map((r) => r.moveBps));
  const skip = new Set(rx.flatMap((r) => [r.date]));
  const vol = dailyVol(bars, skip);
  // A 2-session realized move (√2 · daily σ) stands in for the overnight + open component.
  const volBps = Number.isFinite(vol) ? Math.round(vol * Math.SQRT2 * 10_000) : med;
  const bps = Math.round(MEDIAN_WEIGHT * med + (1 - MEDIAN_WEIGHT) * volBps);
  return {
    bps,
    medianBps: Math.round(med),
    volBps,
    reactions: rx,
    method: `${MEDIAN_WEIGHT} × median |reaction| of last ${rx.length} reports + ${1 - MEDIAN_WEIGHT} × √2 · σ(daily, ${VOL_LOOKBACK}d)`,
  };
}
