/**
 * US equity sessions from Phoenix's published trading calendar
 * (`metadata.calendar.calendarUri`, e.g. us_equities_extended.json). Times in that file are
 * America/New_York wall-clock; `date_overrides` carries holidays and half days, so no
 * holiday table lives in our code.
 */
export const ET = "America/New_York";

type Window = { start: string; end: string };
type Day = Partial<Record<"CASH_SESSION" | "PRE_MARKET" | "POST_MARKET" | "OVERNIGHT" | "INTERNAL", Window[]>>;
export interface PhoenixCalendar {
  id: string;
  weekly_schedule: Record<"Sun" | "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat", Day>;
  date_overrides: Record<string, Day>;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** UTC offset of New York on a calendar day, in minutes (e.g. −300 in winter). */
function etOffsetMinutes(dateIso: string): number {
  const probe = new Date(`${dateIso}T12:00:00Z`);
  const part = new Intl.DateTimeFormat("en-US", { timeZone: ET, timeZoneName: "longOffset" })
    .formatToParts(probe)
    .find((p) => p.type === "timeZoneName")!.value; // "GMT-05:00"
  const m = /GMT([+-])(\d{2}):(\d{2})/.exec(part);
  if (!m) return 0;
  const mins = Number(m[2]) * 60 + Number(m[3]);
  return m[1] === "-" ? -mins : mins;
}

/** New York wall-clock time on `dateIso` (YYYY-MM-DD) → UTC instant. */
export function etToUtc(dateIso: string, hhmm: string): Date {
  const [h, mi] = hhmm.split(":").map(Number) as [number, number];
  const utcMs = Date.parse(`${dateIso}T00:00:00Z`) + (h * 60 + mi - etOffsetMinutes(dateIso)) * 60_000;
  return new Date(utcMs);
}

/** UTC instant → New York calendar day (YYYY-MM-DD). */
export function etDate(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: ET, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export function addDays(dateIso: string, n: number): string {
  return new Date(Date.parse(`${dateIso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

function dayOf(cal: PhoenixCalendar, dateIso: string): Day {
  const override = cal.date_overrides[dateIso];
  if (override) return override;
  const wd = WEEKDAYS[new Date(`${dateIso}T12:00:00Z`).getUTCDay()]!;
  return cal.weekly_schedule[wd];
}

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
