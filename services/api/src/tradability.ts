/**
 * When a moment can be traded, and the user-facing reason when it can't (brand voice:
 * short, plain, no jargon). Pure.
 */
import { TRADING_CUTOFF_BEFORE_CLOSE_S, type MomentStatus } from "@desk/shared";
import type { moments, protectionMarkets } from "@desk/db";

type MomentRow = typeof moments.$inferSelect;
type PmRow = typeof protectionMarkets.$inferSelect;

/** Lifecycle status from the clock, unless the row already says CANCELLED/RESOLVED. */
export function liveStatus(m: MomentRow, now: Date): MomentStatus {
  if (m.status === "CANCELLED" || m.status === "RESOLVED") return m.status;
  const t = now.getTime();
  if (t < m.windowOpenTs.getTime()) return "UPCOMING";
  if (t < m.eventTs.getTime()) return "OPEN";
  if (t < m.windowCloseTs.getTime()) return "LIVE";
  return "CLOSED";
}

const fmt = (d: Date) =>
  d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", hour12: false }) + " UTC";

export interface Tradability {
  tradable: boolean;
  reason: string | null;
}

export function tradability(m: MomentRow, pm: PmRow | undefined, priceFresh: boolean, now: Date): Tradability {
  const no = (reason: string) => ({ tradable: false, reason });
  if (m.status === "CANCELLED") return no("This moment was cancelled.");
  if (m.expectedMoveBps === null) return no("Not enough history to price this one.");
  if (!m.dateConfirmed) return no("Waiting for the company to confirm the date.");
  if (now < m.windowOpenTs) return no(`Trading opens ${fmt(m.windowOpenTs)}.`);
  if (now.getTime() > m.windowCloseTs.getTime() - TRADING_CUTOFF_BEFORE_CLOSE_S * 1000) return no("Trading is closed for this moment.");
  if (!pm || !pm.lookupTable) return no("Getting this moment ready. Try again shortly.");
  if (pm.resolution) return no("Trading is closed for this moment.");
  if (!priceFresh) return no("Prices are paused. Try again shortly.");
  return { tradable: true, reason: null };
}
