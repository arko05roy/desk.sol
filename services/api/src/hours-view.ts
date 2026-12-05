/**
 * v2 hour presentation and tradability (PRD v2 §3.1, §7). Pure; brand voice for reasons:
 * short, plain, no jargon.
 */
import { refundDistanceBps } from "@desk/quote";
import { DEFAULT_REFUND_DISTANCE_BPS, HOUR_DEFAULTS, HOURLY_QUOTE_CUTOFF_S, REFUND_DISTANCE_BPS, type HourView } from "@desk/shared";
import type { hours } from "@desk/db";

type HourRow = typeof hours.$inferSelect;
export type HourStatus = HourView["status"];

const SESSION_NAME: Record<string, string> = { equities: "US market", commodities: "Futures market", fx: "FX market" };

export function sessionLabel(session: string, assetClass: string, boundBps: number): string | null {
  const name = SESSION_NAME[assetClass] ?? "Market";
  if (session === "CLOSED") return `${name} closed · Phoenix price, ±${(boundBps / 100).toFixed(2)}%`;
  if (session === "REOPEN") return `${name} reopens this hour`;
  return null;
}

export function hourStatus(row: Pick<HourRow, "state" | "endTs">, now: Date): HourStatus {
  if (row.state === "SKIPPED") return "SKIPPED";
  if (row.state === "RESOLVED" || row.state === "LP_RECLAIMED") return "RESOLVED";
  if (row.state === "CREATING") return "UPCOMING";
  if (row.state === "LP_WITHDRAWN" || now.getTime() >= row.endTs.getTime() - HOURLY_QUOTE_CUTOFF_S * 1000) return "CLOSING";
  return "OPEN";
}

const hhmm = (d: Date) => d.toISOString().slice(11, 16) + " UTC";

export interface Tradability {
  tradable: boolean;
  reason: string | null;
}

/** Hourly (`kind = "hourly"`) or refunded trades on this hour, now. */
export function hourTradability(
  row: Pick<HourRow, "state" | "endTs" | "updownMarket" | "skipReason"> & { kind?: string },
  kind: "hourly" | "refunded",
  priceFresh: boolean,
  now: Date,
): Tradability {
  const no = (reason: string) => ({ tradable: false, reason });
  const refundWindow = row.kind === "REFUND";
  const next = refundWindow ? "The next window opens on the hour." : `Next hour opens at ${hhmm(row.endTs)}.`;
  if (row.state === "SKIPPED") return no("No market this hour. " + next);
  // Refund windows (PRD V8) have no Up/Down market, and no Hourly trading.
  if (row.state === "CREATING" || (!row.updownMarket && !refundWindow)) return no("Opening this hour. Try again in a few seconds.");
  if (refundWindow && kind === "hourly") return no("No Hourly market in a refund window.");
  if (row.state !== "OPEN") return no("This hour is closed. " + next);
  const cutoffS = kind === "hourly" ? HOURLY_QUOTE_CUTOFF_S : HOUR_DEFAULTS.refundCutoffS;
  if (now.getTime() >= row.endTs.getTime() - cutoffS * 1000) {
    return no(kind === "hourly" ? "Trading for this hour has closed. " + next : "Refunded trades for this hour have closed. " + next);
  }
  if (!priceFresh) return no("Prices are paused. Try again shortly.");
  return { tradable: true, reason: null };
}

/**
 * The on-chain moment id of a refunded trade (16 bytes max): `{SYMBOL}-{minutes since epoch,
 * base 36}`. Hour ids (`WTIOIL-2026120517`) can exceed 16 bytes; the RefundLink ties the
 * trade to its hour.
 */
export function chainMomentId(symbol: string, hourStart: Date): string {
  const id = `${symbol}-${Math.floor(hourStart.getTime() / 60_000).toString(36)}`;
  if (new TextEncoder().encode(id).length > 16) throw new RangeError(`moment id ${id} > 16 bytes`);
  return id;
}

/** Parses `?from=&to=` (ISO or unix seconds) with defaults: one hour back, three ahead. */
export function hourWindow(q: { from?: string; to?: string }, now: Date): { from: Date; to: Date } | null {
  const parse = (v: string | undefined, d: Date) => {
    if (!v) return d;
    const n = /^\d+$/.test(v) ? new Date(Number(v) * 1000) : new Date(v);
    return Number.isNaN(n.getTime()) ? null : n;
  };
  const from = parse(q.from, new Date(now.getTime() - 3_600_000));
  const to = parse(q.to, new Date(now.getTime() + 3 * 3_600_000));
  if (!from || !to || to < from || to.getTime() - from.getTime() > 7 * 86_400_000) return null;
  return { from, to };
}

/** A refund level must sit beyond maintenance margin by at least this (PRD V8). */
export const REFUND_MM_BUFFER_BPS = 100;

/**
 * Distance from the open to a refund level, bps. The symbol's distance (narrowed off-hours to
 * the session bound), but never inside mm + buffer: the refunded quote refuses levels within
 * mm + ε of entry, so a fixed 4% level could never quote on a 10x (mm 5%) or 5x (mm 10%) market.
 */
export function refundDistanceFor(symbol: string, session: string, boundBps: number, mmBps: number): number {
  const d = refundDistanceBps(REFUND_DISTANCE_BPS[symbol] ?? DEFAULT_REFUND_DISTANCE_BPS, session !== "OPEN", boundBps);
  return Math.max(d, mmBps + REFUND_MM_BUFFER_BPS);
}
