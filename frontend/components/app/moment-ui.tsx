import type { MomentView } from "@desk/shared";
import { dateTime, span, when } from "@/lib/format";

/** Real marks in /public/logos (brand colours, from simple-icons / logos / thesvg via Iconify). */
const LOGOS = new Set("AAPL AMD AMZN ANT ARM AVGO BABA CBRS COIN CRM CRWD CRWV CSCO DELL GOOGL HOOD IBM INTC LLY META MSFT MSTR MU NBIS NET NFLX NVDA ORCL PANW PLTR QCOM SKHY SNDK SNOW SPCX TSLA TSM SHAZ".split(" "));
/** FX pairs: the two currencies' flags. */
const FX: Record<string, [string, string]> = { EURUSD: ["eu", "us"], GBPUSD: ["gb", "us"], USDJPY: ["us", "jp"] };
/** Commodities: the element (or short name) on a tile in the metal's own colour. */
const METAL: Record<string, [string, string]> = {
  GOLD: ["Au", "linear-gradient(150deg, #f6dd8a, #c79a2e)"],
  SILVER: ["Ag", "linear-gradient(150deg, #f4f5f7, #a9adb5)"],
  COPPER: ["Cu", "linear-gradient(150deg, #f0a77a, #b5562b)"],
  WTIOIL: ["Oil", "linear-gradient(150deg, #4a4d55, #16171a)"],
};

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
  // Black/monochrome marks get their product metal; the rest their house colour.
  AAPL: "#a2aaad", PLTR: "#9aa5b1", SPCX: "#8fa3b8", ASML: "#3b5bdb", AMAT: "#4a90e2",
  KLAC: "#f7941d", TXN: "#cc0000", MRVL: "#d12b34", CRCL: "#3d5afe", IREN: "#00c389",
  MRNA: "#d6001c", OPEN: "#1c85e8", CRDO: "#00a0df", SHAZ: "#0088ff", SOXL: "#ec008c",
  QQQ: "#00a3e0", SPY: "#c8102e", TLT: "#5b7fa6",
  GOLD: "#d4af37", SILVER: "#c0c6cc", COPPER: "#c27a4a", WTIOIL: "#c98a2b",
  EURUSD: "#3d6be0", GBPUSD: "#c8102e", USDJPY: "#bc002d",
};
export const brandColor = (symbol: string) => BRAND[symbol] ?? "#4f9ca6";

/** Paper "app icon" tile: the company's real mark, or its ticker when no real mark exists. */
export function Ticker({ symbol, large }: { symbol: string; large?: boolean }) {
  const cls = `ticker${large ? " ticker-lg" : ""}`;
  const fx = FX[symbol];
  if (fx)
    return (
      <span className={`${cls} ticker-fx`} aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element -- tiny local SVGs */}
        <img src={`/flags/${fx[0]}.svg`} alt="" />
        {/* eslint-disable-next-line @next/next/no-img-element -- tiny local SVGs */}
        <img src={`/flags/${fx[1]}.svg`} alt="" />
      </span>
    );
  const metal = METAL[symbol];
  if (metal)
    return (
      <span className={`${cls} ticker-metal`} style={{ background: metal[1], color: symbol === "WTIOIL" ? "#f5f6ee" : "#2a2116" }} aria-hidden="true">
        {metal[0]}
      </span>
    );
  if (LOGOS.has(symbol))
    return (
      <span className={cls} aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element -- tiny local SVGs, no optimisation to gain */}
        <img src={`/logos/${symbol}.svg`} alt="" width={24} height={24} />
      </span>
    );
  return (
    <span className={`${cls} ticker-mono`} style={{ "--tc": brandColor(symbol) } as React.CSSProperties} aria-hidden="true">
      {symbol.length > 4 ? symbol.slice(0, 3) : symbol}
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
