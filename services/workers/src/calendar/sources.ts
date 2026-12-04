/**
 * Keyless data sources for calendar-sync (PRD §5.5):
 * - Nasdaq public API: earnings calendar by day, daily OHLC history, past report dates.
 * - SEC EDGAR: CIK lookup (full-text index) and 8-K Item 2.02 release times.
 * Each response shape is checked; a changed schema throws instead of syncing garbage.
 */
import type { Timing } from "./moments.js";
import type { Bar, Release } from "./expected-move.js";
import { etDate } from "./sessions.js";
import { fetchJson } from "./http.js";

const NASDAQ = "https://api.nasdaq.com/api";
const HOUR = 3_600;

function schema(ok: boolean, what: string): asserts ok {
  if (!ok) throw new Error(`schema check failed: ${what}`);
}

// ---------------------------------------------------------------- Nasdaq

const NASDAQ_TIMING: Record<string, Timing> = {
  "time-pre-market": "BMO",
  "time-after-hours": "AMC",
  "time-not-supplied": "UNKNOWN",
};

export interface CalendarRow {
  symbol: string;
  date: string;
  timing: Timing;
  name: string;
}

/** Companies reporting on one New York calendar day. */
export async function nasdaqCalendar(dateIso: string): Promise<CalendarRow[]> {
  type R = { data: { rows: { symbol: string; time: string; name: string }[] | null } | null };
  const r = await fetchJson<R>(`${NASDAQ}/calendar/earnings?date=${dateIso}`, { ttlS: 6 * HOUR });
  schema(r.data !== undefined, "nasdaq calendar: data");
  return (r.data?.rows ?? []).map((x) => ({
    symbol: x.symbol.trim().toUpperCase(),
    date: dateIso,
    timing: NASDAQ_TIMING[x.time] ?? "UNKNOWN",
    name: x.name,
  }));
}

const usd = (s: string) => Number(s.replace(/[$,]/g, ""));
const mdy = (s: string) => {
  const [m, d, y] = s.split("/");
  return `${y}-${m!.padStart(2, "0")}-${d!.padStart(2, "0")}`;
};

/** Daily OHLC, oldest first. Empty for symbols Nasdaq doesn't carry. */
export async function nasdaqHistory(symbol: string, fromIso: string, toIso: string): Promise<Bar[]> {
  type R = { data: { tradesTable: { rows: { date: string; open: string; close: string }[] | null } | null } | null };
  const url = `${NASDAQ}/quote/${encodeURIComponent(symbol)}/historical?assetclass=stocks&fromdate=${fromIso}&todate=${toIso}&limit=9999`;
  const r = await fetchJson<R>(url, { ttlS: 24 * HOUR });
  const rows = r.data?.tradesTable?.rows ?? [];
  return rows
    .map((x) => ({ date: mdy(x.date), open: usd(x.open), close: usd(x.close) }))
    .filter((b) => b.open > 0 && b.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Past report dates (last 4), timing unknown. Fallback for issuers without 8-K 2.02. */
export async function nasdaqPastReports(symbol: string): Promise<Release[]> {
  type R = { data: { earningsSurpriseTable: { rows: { dateReported: string }[] | null } | null } | null };
  const r = await fetchJson<R>(`${NASDAQ}/company/${encodeURIComponent(symbol)}/earnings-surprise`, { ttlS: 24 * HOUR });
  return (r.data?.earningsSurpriseTable?.rows ?? []).map((x) => ({ date: mdy(x.dateReported), timing: "UNKNOWN" as const }));
}

// ---------------------------------------------------------------- SEC EDGAR

/** CIK for an exact ticker match, or null (foreign issuers, private companies, ETFs). */
export async function secCik(ticker: string): Promise<string | null> {
  type R = { hits: { hits: { _id: string; _source: { tickers?: string } }[] } };
  const r = await fetchJson<R>(`https://efts.sec.gov/LATEST/search-index?keysTyped=${encodeURIComponent(ticker)}`, { ttlS: 7 * 24 * HOUR });
  schema(Array.isArray(r.hits?.hits), "edgar search-index: hits");
  const hit = r.hits.hits.find((h) => (h._source.tickers ?? "").split(/,\s*/).includes(ticker.toUpperCase()));
  return hit ? hit._id.padStart(10, "0") : null;
}

/** Earnings releases (8-K with Item 2.02), newest first, with timing from the acceptance time. */
export async function secEarningsReleases(cik: string): Promise<Release[]> {
  type R = { filings: { recent: { form: string[]; items: string[]; acceptanceDateTime: string[] } } };
  const r = await fetchJson<R>(`https://data.sec.gov/submissions/CIK${cik}.json`, { ttlS: 12 * HOUR });
  const f = r.filings?.recent;
  schema(Array.isArray(f?.form) && Array.isArray(f?.acceptanceDateTime), "edgar submissions: filings.recent");
  const out: Release[] = [];
  f.form.forEach((form, i) => {
    if (form !== "8-K" || !(f.items[i] ?? "").split(",").includes("2.02")) return;
    const at = new Date(f.acceptanceDateTime[i]!);
    const hm = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false }).format(at).replace(":", ""));
    // Releases go out with or just before the filing; before 09:30 ET = BMO, from 16:00 = AMC.
    // Intraday filings usually follow a pre-market release, so they count as BMO.
    out.push({ date: etDate(at), timing: hm >= 1600 ? "AMC" : "BMO" });
  });
  // One release per day (amendments and exhibits refile the same day).
  return out.filter((r, i) => out.findIndex((x) => x.date === r.date) === i);
}
