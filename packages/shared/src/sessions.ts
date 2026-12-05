/**
 * When is a Phoenix price external, and what does that make an hour? (PRD v2 R7, R8, §3.1.2)
 *
 * Phoenix prices RWAs 24/7. During a market's external sessions the index follows the
 * outside market; otherwise it is Phoenix's internal (order-book, impact-priced) price,
 * bounded at ±1/maxLeverage from the last external price, and it snaps back to the
 * external price at reopen.
 *
 * Sessions come from Phoenix's published calendars (`metadata.calendar.calendarUri`), which
 * are America/New_York wall-clock and carry holidays in `date_overrides`:
 *  - equities (us_equities_extended): every window except INTERNAL is external;
 *  - commodities (cme_commodities): `active_hours` are external;
 *  - FX has no calendar (read 2026-12-05): external Sun 17:00 → Fri 17:00 ET (Phoenix docs).
 *
 * Pure and Intl-only, so the API, workers and frontend share one answer.
 */
export const ET = "America/New_York";

export type AssetClass = "equities" | "commodities" | "fx";
type Window = { start: string; end: string };
export type CalendarDay = Partial<Record<string, Window[]>>;
export interface PhoenixCalendar {
  id: string;
  kind?: string;
  weekly_schedule: Record<"Sun" | "Mon" | "Tue" | "Wed" | "Thu" | "Fri" | "Sat", CalendarDay>;
  date_overrides: Record<string, CalendarDay>;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const HOUR_S = 3600;

const offsetFmt = new Intl.DateTimeFormat("en-US", { timeZone: ET, timeZoneName: "longOffset" });
/** New York's UTC offset at an instant, in minutes (−300 in winter, −240 in summer). */
function etOffsetAt(ms: number): number {
  const part = offsetFmt.formatToParts(new Date(ms)).find((p) => p.type === "timeZoneName")!.value;
  const m = /GMT([+-])(\d{2}):(\d{2})/.exec(part);
  if (!m) return 0;
  const mins = Number(m[2]) * 60 + Number(m[3]);
  return m[1] === "-" ? -mins : mins;
}

/**
 * New York wall-clock time on `dateIso` (YYYY-MM-DD) → UTC instant. The offset is taken
 * at the instant itself (two passes), so times either side of a DST switch are right.
 * "24:00" is accepted as the next midnight.
 */
export function etToUtc(dateIso: string, hhmm: string): Date {
  const [h, mi] = hhmm.split(":").map(Number) as [number, number];
  const wall = Date.parse(`${dateIso}T00:00:00Z`) + (h * 60 + mi) * 60_000;
  let utc = wall - etOffsetAt(wall) * 60_000;
  utc = wall - etOffsetAt(utc) * 60_000;
  return new Date(utc);
}

const dateFmt = new Intl.DateTimeFormat("en-CA", { timeZone: ET, year: "numeric", month: "2-digit", day: "2-digit" });
/** UTC instant → New York calendar day (YYYY-MM-DD). */
export function etDate(d: Date): string {
  return dateFmt.format(d);
}

export function addDays(dateIso: string, n: number): string {
  return new Date(Date.parse(`${dateIso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

export function calendarDay(cal: PhoenixCalendar, dateIso: string): CalendarDay {
  const override = cal.date_overrides[dateIso];
  if (override) return override;
  return cal.weekly_schedule[WEEKDAYS[new Date(`${dateIso}T12:00:00Z`).getUTCDay()]!];
}

/** Windows during which the price is external, for one ET calendar day. */
function externalWindows(cls: AssetClass, cal: PhoenixCalendar | null, dateIso: string): Window[] {
  if (cls === "fx") {
    const wd = new Date(`${dateIso}T12:00:00Z`).getUTCDay();
    if (wd === 6) return [];
    if (wd === 0) return [{ start: "17:00", end: "24:00" }];
    if (wd === 5) return [{ start: "00:00", end: "17:00" }];
    return [{ start: "00:00", end: "24:00" }];
  }
  if (!cal) throw new Error(`${cls} sessions need a Phoenix calendar`);
  const day = calendarDay(cal, dateIso);
  if (cls === "commodities") return day.active_hours ?? [];
  return Object.entries(day)
    .filter(([k]) => k !== "INTERNAL" && k !== "inactive_hours")
    .flatMap(([, w]) => w ?? []);
}

/** External intervals as [startMs, endMs), merged, covering ET days `from`..`to`. */
export function externalIntervals(cls: AssetClass, cal: PhoenixCalendar | null, from: string, to: string): [number, number][] {
  const raw: [number, number][] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    for (const w of externalWindows(cls, cal, d)) {
      const s = etToUtc(d, w.start.slice(0, 5)).getTime();
      const endHm = w.end.slice(0, 5);
      // "00:00" as an end means the following midnight.
      const e = endHm === "00:00" || endHm === "24:00" ? etToUtc(addDays(d, 1), "00:00").getTime() : etToUtc(d, endHm).getTime();
      if (e > s) raw.push([s, e]);
    }
  }
  raw.sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const iv of raw) {
    const last = out[out.length - 1];
    if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
    else out.push([...iv]);
  }
  return out;
}

/** Off-hours price bound, bps from the last external price: 1 / max leverage (R8). */
export function offHoursBoundBps(maxLeverageBps: number): number {
  return Math.floor(100_000_000 / maxLeverageBps);
}

export type HourSession = "OPEN" | "CLOSED" | "REOPEN";

export interface HourSessionInfo {
  session: HourSession;
  /** Price is external at the hour's open. */
  externalAtStart: boolean;
  /** Reopen instants (internal → external, where the price snaps) in [start, end], unix s. */
  reopens: number[];
  /** Close instants (external → internal) in [start, end), unix s. */
  closes: number[];
}

/**
 * Classifies the hour [hourStartS, hourStartS + 3600):
 *  - REOPEN: a reopen falls in [start, end], boundaries included, because a snap exactly on
 *    a boundary moves that boundary's reference price;
 *  - CLOSED: otherwise, if the price is internal at any moment of the hour;
 *  - OPEN: external for the whole hour.
 */
export function hourSession(cls: AssetClass, cal: PhoenixCalendar | null, hourStartS: number): HourSessionInfo {
  const s = hourStartS * 1000;
  const e = s + HOUR_S * 1000;
  const day = etDate(new Date(s));
  const ivs = externalIntervals(cls, cal, addDays(day, -2), addDays(day, 2));
  const reopens = ivs.map(([a]) => a).filter((a) => a >= s && a <= e);
  const closes = ivs.map(([, b]) => b).filter((b) => b >= s && b < e);
  const externalAtStart = ivs.some(([a, b]) => s >= a && s < b);
  const fullyExternal = ivs.some(([a, b]) => a <= s && b >= e);
  const session: HourSession = reopens.length ? "REOPEN" : fullyExternal ? "OPEN" : "CLOSED";
  return { session, externalAtStart, reopens: reopens.map((x) => x / 1000), closes: closes.map((x) => x / 1000) };
}

/** Start of the UTC hour containing `d`, unix seconds. */
export function hourStartOf(d: Date): number {
  return Math.floor(d.getTime() / 1000 / HOUR_S) * HOUR_S;
}
