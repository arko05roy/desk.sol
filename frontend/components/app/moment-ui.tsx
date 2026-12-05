import type { MomentView } from "@desk/shared";
import { dateTime, span, when } from "@/lib/format";

export function Ticker({ symbol, large }: { symbol: string; large?: boolean }) {
  return (
    <span className={`ticker${large ? " ticker-lg" : ""}`} aria-hidden="true">
      {symbol.slice(0, 5)}
    </span>
  );
}

/** Short company name for sentences: "Micron Technology, Inc." → "Micron". */
export function shortName(name: string): string {
  const cleaned = name.replace(/,?\s+(Inc\.?|Corp(oration)?\.?|Ltd\.?|plc|N\.V\.|Holdings?|Co\.|Company|Technology|Technologies|Platforms|Group|Class [A-C])\b.*$/i, "").trim();
  return cleaned || name;
}

/** Server reasons carry UTC times; show the viewer's own clock instead. */
export function reasonText(m: MomentView): string | null {
  if (!m.reason) return null;
  if (m.reason.startsWith("Trading opens")) return `Trading opens ${dateTime(m.windowOpenTs)}.`;
  return m.reason;
}

export type MomentState = { label: string; tone: "open" | "live" | "wait" | "warn" | "bad"; why: string | null };

export function momentState(m: MomentView, now: number): MomentState {
  if (m.status === "CANCELLED") return { label: "Cancelled", tone: "bad", why: m.reason };
  if (m.status === "RESOLVED") return { label: "Settled", tone: "wait", why: "Results are in." };
  if (m.status === "CLOSED") return { label: "Settling", tone: "wait", why: "Trades are closing and paying out." };
  if (m.tradable) {
    const close = new Date(m.windowCloseTs).getTime();
    return m.status === "LIVE"
      ? { label: "Live", tone: "live", why: `Results are out. Closes in ${span(close - now)}.` }
      : { label: "Trading open", tone: "open", why: `Results ${when(m.eventTs, now)}. Closes in ${span(close - now)}.` };
  }
  if (m.status === "LIVE") return { label: "Live", tone: "live", why: reasonText(m) };
  if (!m.dateConfirmed) return { label: "Estimated date", tone: "warn", why: reasonText(m) };
  return { label: "Not open yet", tone: "wait", why: reasonText(m) };
}

export function StatePill({ s }: { s: MomentState }) {
  return (
    <span className={`pill pill-${s.tone}`}>
      <i aria-hidden="true" />
      {s.label}
    </span>
  );
}

/** Protection threshold for a side: UP buys protection on a gap down, and the reverse. */
export function protectionFor(m: MomentView, side: "UP" | "DOWN") {
  return m.protection.find((p) => p.direction === (side === "UP" ? "GAP_DOWN" : "GAP_UP")) ?? null;
}
