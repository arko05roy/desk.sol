/**
 * Pure moment building (PRD §5.5 calendar-sync): merge per-source dates, apply the
 * confirmation rule, and compute the event time and trading window.
 */
import type { Announcement } from "./news.js";
import { etToUtc, nextCashOpen, type PhoenixCalendar } from "./sessions.js";

export type Timing = "BMO" | "AMC" | "UNKNOWN";

/** Report time assumed for each timing, New York wall clock. UNKNOWN is treated as after close. */
export const EVENT_TIME: Record<Timing, string> = { BMO: "08:00", AMC: "16:05", UNKNOWN: "16:05" };
export const WINDOW_OPEN_BEFORE_MS = 24 * 3_600_000;
export const WINDOW_CLOSE_AFTER_OPEN_MS = 30 * 60_000;
/** An undated "announces date / conference call" release confirms a date only this close to it. */
export const UNDATED_MAX_LEAD_DAYS = 45;

export interface SourceDate {
  date: string; // YYYY-MM-DD
  timing: Timing;
}

export interface Candidate {
  ticker: string;
  nasdaq?: SourceDate;
  phoenix?: SourceDate;
}

export interface Confirmation {
  method: "press_release_dated" | "press_release_undated" | "admin";
  headline?: string;
  url?: string;
  source?: string;
  publishedAt?: string;
}

export interface ResolvedDate {
  date: string;
  timing: Timing;
  confirmed: boolean;
  confirmation: Confirmation | null;
  /** Why it is not confirmed, for the log and the UI tooltip. */
  note?: string;
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/**
 * Picks the event date and decides whether it is confirmed.
 * 1. A dated press release names the date: confirmed, and that date wins over both feeds.
 * 2. Otherwise Nasdaq's date (the PRD primary), else Phoenix's. It is confirmed by an
 *    undated announcement only if both feeds agree (or only one has a date) and the
 *    announcement came out after the last report and within 45 days of the date.
 * 3. Otherwise estimated.
 */
export function resolveDate(c: Candidate, announcements: Announcement[], lastReportDate?: string): ResolvedDate | null {
  const timingOf = (d?: SourceDate) => (d && d.timing !== "UNKNOWN" ? d.timing : undefined);
  const timing: Timing = timingOf(c.nasdaq) ?? timingOf(c.phoenix) ?? "UNKNOWN";
  const fresh = announcements.filter((a) => !lastReportDate || a.publishedAt.slice(0, 10) > lastReportDate);

  const dated = fresh.filter((a) => a.date).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))[0];
  if (dated?.date) {
    return {
      date: dated.date,
      timing: dated.timing ?? timing,
      confirmed: true,
      confirmation: { method: "press_release_dated", headline: dated.title, url: dated.url, source: dated.source, publishedAt: dated.publishedAt },
    };
  }

  const base = c.nasdaq ?? c.phoenix;
  if (!base) return null;
  const disagree = c.nasdaq && c.phoenix && c.nasdaq.date !== c.phoenix.date;
  const undated = fresh
    .filter((a) => !a.date && daysBetween(a.publishedAt.slice(0, 10), base.date) >= 0 && daysBetween(a.publishedAt.slice(0, 10), base.date) <= UNDATED_MAX_LEAD_DAYS)
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))[0];

  if (undated && !disagree) {
    return {
      date: base.date,
      timing,
      confirmed: true,
      confirmation: { method: "press_release_undated", headline: undated.title, url: undated.url, source: undated.source, publishedAt: undated.publishedAt },
    };
  }
  return {
    date: base.date,
    timing,
    confirmed: false,
    confirmation: null,
    note: disagree
      ? `sources disagree (nasdaq ${c.nasdaq!.date}, phoenix ${c.phoenix!.date}) and no dated press release`
      : "no company announcement found yet",
  };
}

export function quarterId(ticker: string, dateIso: string): string {
  const [y, m] = dateIso.split("-").map(Number) as [number, number];
  return `${ticker}-${y}Q${Math.ceil(m / 3)}-EARN`;
}

export interface Window {
  eventTs: Date;
  windowOpenTs: Date;
  windowCloseTs: Date;
}

/** open = event − 24h; close = next regular-session open after the event + 30 min (PRD §5.5). */
export function computeWindow(cal: PhoenixCalendar, dateIso: string, timing: Timing): Window {
  const eventTs = etToUtc(dateIso, EVENT_TIME[timing]);
  return {
    eventTs,
    windowOpenTs: new Date(eventTs.getTime() - WINDOW_OPEN_BEFORE_MS),
    windowCloseTs: new Date(nextCashOpen(cal, eventTs).getTime() + WINDOW_CLOSE_AFTER_OPEN_MS),
  };
}

/** The published resolution rule (brand.md §14.3), fixed before trading opens. */
export function ruleText(ticker: string, w: Window, thresholdBps: number | null): string {
  const t = thresholdBps === null ? "the expected move (set before trading opens)" : `${(thresholdBps / 100).toFixed(2)}%`;
  return [
    `Reference prices: the Phoenix mark price of ${ticker} at window open (${w.windowOpenTs.toISOString()}) and at window close (${w.windowCloseTs.toISOString()}).`,
    `Gap down resolves YES if the close price is at least ${t} below the open price. Gap up resolves YES if it is at least ${t} above. Otherwise NO.`,
    `Evidence (both prices with their Phoenix timestamps and mainnet slots) is published with the resolution.`,
  ].join(" ");
}
