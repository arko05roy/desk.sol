import type { HourView, PositionView } from "@desk/shared";
import { span } from "@/lib/format";

const NAMES: Record<string, string> = {
  NVDA: "NVIDIA", GOLD: "Gold", SKHY: "SK hynix", TSLA: "Tesla", AAPL: "Apple", WTIOIL: "Oil",
  MU: "Micron", QQQ: "Nasdaq 100", GOOGL: "Alphabet", COPPER: "Copper", AMZN: "Amazon", SPY: "S&P 500",
  SILVER: "Silver", META: "Meta", MSFT: "Microsoft", EURUSD: "Euro", GBPUSD: "British pound",
  TLT: "US Treasuries 20Y+", ASML: "ASML", AVGO: "Broadcom", SPCX: "SpaceX", BABA: "Alibaba",
  NFLX: "Netflix", ORCL: "Oracle", LLY: "Eli Lilly", TSM: "TSMC", HOOD: "Robinhood", QCOM: "Qualcomm",
  COIN: "Coinbase", AMAT: "Applied Materials", INTC: "Intel", KLAC: "KLA", PLTR: "Palantir",
  CRCL: "Circle", IBM: "IBM", NET: "Cloudflare", MSTR: "Strategy", TXN: "Texas Instruments", ARM: "Arm",
  CSCO: "Cisco", AMD: "AMD", CRWD: "CrowdStrike", DELL: "Dell", USDJPY: "Japanese yen",
  CRM: "Salesforce", MRVL: "Marvell", PANW: "Palo Alto Networks", SNOW: "Snowflake", IREN: "IREN",
  MRNA: "Moderna", CBRS: "Cerebras", NBIS: "Nebius", CRWV: "CoreWeave", OPEN: "Opendoor",
  CRDO: "Credo", SNDK: "SanDisk", SHAZ: "SHAZ", SOXL: "Semiconductor Bull 3x", ANT: "Anthropic",
};
/** What to search the news for, where "<name> stock" would miss (private cos, commodities, FX). */
const TOPICS: Record<string, string> = {
  ANT: "Anthropic", SPCX: "SpaceX", GOLD: "gold price", SILVER: "silver price", COPPER: "copper price",
  WTIOIL: "oil prices", EURUSD: "euro dollar", GBPUSD: "pound sterling", USDJPY: "yen dollar",
  QQQ: "Nasdaq 100", SPY: "S&P 500", TLT: "Treasury yields", CBRS: "Cerebras",
};
export const newsTopic = (symbol: string) => TOPICS[symbol];
/** "NVIDIA", "Gold": what a sentence calls the asset. */
export const assetName = (symbol: string) => NAMES[symbol] ?? symbol;

const clockFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
/** "18:00" on the viewer's own clock. */
export const clock = (iso: string | number) => clockFmt.format(new Date(iso));
/** "18:00–19:00" */
export const hourRange = (h: Pick<HourView, "hourStart" | "endTs">) => `${clock(h.hourStart)}–${clock(h.endTs)}`;

/** Pool price 0–1 as cents per $1 back: "51¢". */
export const cents = (p: number | null) => (p === null ? "n/a" : `${Math.round(p * 100)}¢`);

/** Server reasons name UTC times ("opens at 18:00 UTC"); show them on the viewer's clock. */
export function localReason(reason: string | null): string | null {
  if (!reason) return null;
  return reason.replace(/(\d{2}):(\d{2}) UTC/g, (_, hh: string, mm: string) => {
    const d = new Date();
    d.setUTCHours(Number(hh), Number(mm), 0, 0);
    return clock(d.getTime());
  });
}

export type HourState = { label: string; tone: "open" | "live" | "wait" | "warn" | "bad"; why: string | null };

export function hourState(h: HourView, now: number): HourState {
  const end = new Date(h.endTs).getTime();
  const cutoff = new Date(h.cutoffTs).getTime();
  if (h.status === "SKIPPED") return { label: "No market", tone: "wait", why: localReason(h.reason) };
  if (h.status === "RESOLVED")
    return { label: h.result === "UP" ? "Closed up" : h.result === "DOWN" ? "Closed down" : "Settled", tone: "wait", why: null };
  if (h.status === "UPCOMING") return { label: `Opens ${clock(h.hourStart)}`, tone: "wait", why: h.busyLabel ?? h.sessionLabel };
  if (h.status === "CLOSING" || now >= cutoff)
    return { label: "Settling", tone: "wait", why: now < end ? `Trading closed. Settles at ${clock(h.endTs)}.` : "Settling now." };
  if (h.tradable) return { label: "Open", tone: "open", why: `Trading closes in ${span(cutoff - now)}.` };
  return { label: "Open", tone: "warn", why: localReason(h.reason) };
}

export function HourPill({ s }: { s: HourState }) {
  return (
    <span className={`pill pill-${s.tone}`}>
      <i aria-hidden="true" />
      {s.label}
    </span>
  );
}

export const POSITION_STATE: Record<PositionView["state"], [string, string]> = {
  QUOTED: ["Confirming", "pill-wait"],
  SIGNED: ["Confirming", "pill-wait"],
  LIVE: ["Live", "pill-live"],
  CLOSING: ["Settling", "pill-wait"],
  SETTLED: ["Settled", "pill-wait"],
  FAILED: ["Didn't go through", "pill-bad"],
};

/** The hour a symbol is trading now (or settling), else its most recent one. */
export function currentHour(hours: HourView[], symbol: string, now: number): HourView | null {
  const mine = hours.filter((h) => h.symbol === symbol).sort((a, b) => a.hourStart.localeCompare(b.hourStart));
  const live = mine.find((h) => new Date(h.hourStart).getTime() <= now && now < new Date(h.endTs).getTime() && h.status !== "UPCOMING");
  return live ?? mine.filter((h) => new Date(h.hourStart).getTime() <= now).at(-1) ?? null;
}
