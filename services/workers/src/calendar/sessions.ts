/**
 * US equity sessions from Phoenix's published trading calendar
 * (`metadata.calendar.calendarUri`, e.g. us_equities_extended.json). Times in that file are
 * America/New_York wall-clock; `date_overrides` carries holidays and half days, so no
 * holiday table lives in our code.
 */
import { addDays, calendarDay, etDate, etToUtc, type PhoenixCalendar } from "@desk/shared";

// Time-zone and calendar helpers live in @desk/shared (also used by the v2 hour sessions).
export { ET, addDays, etDate, etToUtc, type PhoenixCalendar } from "@desk/shared";

const dayOf = calendarDay;

/** Regular-session open of a day, or null if the market is closed that day. */
export function cashOpen(cal: PhoenixCalendar, dateIso: string): Date | null {
  const w = dayOf(cal, dateIso).CASH_SESSION?.[0];
  return w ? etToUtc(dateIso, w.start.slice(0, 5)) : null;
}

/** First regular-session open strictly after `after`. */
export function nextCashOpen(cal: PhoenixCalendar, after: Date): Date {
  let d = etDate(after);
  for (let i = 0; i < 15; i++, d = addDays(d, 1)) {
    const open = cashOpen(cal, d);
    if (open && open > after) return open;
  }
  throw new Error(`no session open within 15 days of ${after.toISOString()}`);
}

/** Last trading day strictly before `dateIso`. */
export function prevTradingDay(cal: PhoenixCalendar, dateIso: string): string {
  let d = addDays(dateIso, -1);
  for (let i = 0; i < 15; i++, d = addDays(d, -1)) if (cashOpen(cal, d)) return d;
  throw new Error(`no trading day within 15 days before ${dateIso}`);
}
