/**
 * Pure hour planning (PRD v2 §3.1.2, §6.3 step 2): which hours are due, their ids, names,
 * session flags and published rule text. No I/O; unit-tested.
 */
import { hourSession, type AssetClass, type HourSessionInfo, type PhoenixCalendar } from "@desk/shared";

export const HOUR_S = 3_600;
/** pm-AMM market names are capped at 64 bytes. */
const MAX_NAME_BYTES = 64;

/** `HourBook.session_flags` bits (mirror programs/desk_router/src/state.rs). */
export const SESSION_CLOSED = 1;
export const SESSION_REOPEN = 2;
export const SESSION_BUSY = 4;

const iso = (s: number) => new Date(s * 1000).toISOString();
/** `2026-12-05T14` → used for ids and names. */
const ymdh = (s: number) => iso(s).slice(0, 13);

/** `{SYMBOL}-{YYYYMMDDHH}`; test-mode hours that don't start on the hour add `MM`. */
export function hourId(symbol: string, startS: number): string {
  const mm = iso(startS).slice(14, 16);
  return `${symbol}-${ymdh(startS).replace(/[-T]/g, "")}${mm === "00" ? "" : mm}`;
}

export function marketName(symbol: string, startS: number): string {
  const name = `${symbol} up ${iso(startS).slice(0, 16).replace("T", " ")} UTC`;
  if (new TextEncoder().encode(name).length > MAX_NAME_BYTES) throw new Error(`market name too long: ${name}`);
  return name;
}

export function sessionFlags(info: HourSessionInfo, busy = false): number {
  return (info.session === "CLOSED" ? SESSION_CLOSED : 0) | (info.session === "REOPEN" ? SESSION_REOPEN : 0) | (busy ? SESSION_BUSY : 0);
}

const SESSION_NAME: Record<AssetClass, string> = {
  equities: "US stock market",
  commodities: "futures market",
  fx: "FX market",
};

/** The published rule for an hour's Up/Down market (PRD v2 §3.1.2). */
export function hourRuleText(p: {
  symbol: string;
  assetClass: AssetClass;
  startS: number;
  endS: number;
  session: HourSessionInfo["session"];
  boundBps: number;
}): string {
  const at = (s: number) => `${iso(s).slice(0, 19).replace("T", " ")} UTC`;
  const parts = [
    `Up if ${p.symbol}'s Phoenix mark price at ${at(p.endS)} is above its open price; otherwise Down. A tie is Down.`,
    `The open price is the Phoenix mark price posted on-chain in the transaction that opened this market, at or just after ${at(p.startS)}.`,
    "The closing price is the first relayed Phoenix mark price posted on-chain at or after the close, if posted within 60 seconds; otherwise the last one posted before it.",
  ];
  if (p.session !== "OPEN") {
    parts.push(
      `While the ${SESSION_NAME[p.assetClass]} is closed, this is Phoenix's order-book price, which Phoenix keeps within ±${(p.boundBps / 100).toFixed(2)}% of the last session price.`,
    );
  }
  if (p.session === "REOPEN") {
    parts.push(`The ${SESSION_NAME[p.assetClass]} reopens during this hour; Phoenix's price moves to the market price at the reopen.`);
  }
  return parts.join(" ");
}

export interface DueHour {
  symbol: string;
  startS: number;
  endS: number;
}

/**
 * Hours that should exist now and don't: the current hour for every symbol, as long as it is
 * no more than `maxLateS` old. Later than that, the hour is skipped (too little time to trade).
 */
export function dueHours(p: { nowS: number; symbols: string[]; existing: Set<string>; lenS?: number; maxLateS: number }): {
  create: DueHour[];
  skip: DueHour[];
} {
  const len = p.lenS ?? HOUR_S;
  const startS = Math.floor(p.nowS / len) * len;
  const create: DueHour[] = [];
  const skip: DueHour[] = [];
  for (const symbol of p.symbols) {
    if (p.existing.has(hourId(symbol, startS))) continue;
    const h = { symbol, startS, endS: startS + len };
    (p.nowS - startS <= p.maxLateS ? create : skip).push(h);
  }
  return { create, skip };
}

export function classify(assetClass: AssetClass, cal: PhoenixCalendar | null, startS: number): HourSessionInfo {
  return hourSession(assetClass, cal, startS);
}
