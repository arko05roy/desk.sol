/**
 * Pure hour planning (PRD v2 §3.1.2, §6.3 step 2): which hours are due, their ids, names,
 * session flags and published rule text. No I/O; unit-tested.
 */
import { hourId, hourSession, type AssetClass, type HourSessionInfo, type PhoenixCalendar } from "@desk/shared";

// Shared with the API (timeline of upcoming hours).
export { hourId, hourRuleText } from "@desk/shared";

export const HOUR_S = 3_600;
/** pm-AMM market names are capped at 64 bytes. */
const MAX_NAME_BYTES = 64;

/** `HourBook.session_flags` bits (mirror programs/desk_router/src/state.rs). */
export const SESSION_CLOSED = 1;
export const SESSION_REOPEN = 2;
export const SESSION_BUSY = 4;

const iso = (s: number) => new Date(s * 1000).toISOString();

export function marketName(symbol: string, startS: number): string {
  const name = `${symbol} up ${iso(startS).slice(0, 16).replace("T", " ")} UTC`;
  if (new TextEncoder().encode(name).length > MAX_NAME_BYTES) throw new Error(`market name too long: ${name}`);
  return name;
}

export function sessionFlags(info: HourSessionInfo, busy = false): number {
  return (info.session === "CLOSED" ? SESSION_CLOSED : 0) | (info.session === "REOPEN" ? SESSION_REOPEN : 0) | (busy ? SESSION_BUSY : 0);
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
