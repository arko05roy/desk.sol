import type { MomentView } from "@desk/shared";
import { dateTime, span, when } from "@/lib/format";

/** Real marks in /public/logos (brand colours, from simple-icons / logos / thesvg via Iconify). */
const LOGOS = new Set("AAPL AMD AMZN ANT ARM AVGO BABA CBRS COIN CRM CRWD CRWV CSCO DELL GOOGL HOOD IBM INTC LLY META MSFT MSTR MU NBIS NET NFLX NVDA ORCL PANW PLTR QCOM SKHY SNDK SNOW SPCX TSLA TSM".split(" "));

/**
 * Each company's brand colour, taken from its logo. Black or near-black marks (Apple, SpaceX,
 * Palantir) and tickers without a logo fall back to the app's sky.
 */
const BRAND: Record<string, string> = {
  AMD: "#ed1c24", AMZN: "#ff9900", ANT: "#d97757", ARM: "#0091bd", AVGO: "#e31837", BABA: "#ff6a00",
  CBRS: "#f15a29", COIN: "#0052ff", CRM: "#00a1e0", CRWD: "#fa0001", CRWV: "#2741e7", CSCO: "#1ba0d7",
  DELL: "#007db8", GOOGL: "#4285f4", HOOD: "#ccff00", IBM: "#052fad", INTC: "#0071c5", LLY: "#d52b1e",
  META: "#0082fb", MSFT: "#00a4ef", MSTR: "#d9232e", MU: "#0067b1", NBIS: "#daff33", NET: "#f6821f",
  NFLX: "#e50914", NVDA: "#76b900", ORCL: "#f80000", PANW: "#f04e23", QCOM: "#3253dc", SKHY: "#f58025",
  SNDK: "#ed1c24", SNOW: "#29b5e8", TSLA: "#cc0000", TSM: "#e60012",
};
export const brandColor = (symbol: string) => BRAND[symbol] ?? "#4f9ca6";

/** Paper "app icon" tile: the company's real mark, or its ticker when no real mark exists. */
export function Ticker({ symbol, large }: { symbol: string; large?: boolean }) {
  const has = LOGOS.has(symbol);
  return (
    <span className={`ticker${large ? " ticker-lg" : ""}${has ? "" : " ticker-mono"}`} aria-hidden="true">
      {has ? (
        // eslint-disable-next-line @next/next/no-img-element -- tiny local SVGs, no optimisation to gain
        <img src={`/logos/${symbol}.svg`} alt="" width={24} height={24} />
      ) : (
        symbol.slice(0, 4)
      )}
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
