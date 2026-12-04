/**
 * E1 check (PRD §7): every earnings event in the next 8 weeks for every synced symbol is in
 * `moments`, and each is marked confirmed or estimated with its evidence. Re-reads the sources
 * independently of calendar-sync's run (same cache) and compares with the database.
 *
 *   tsx src/calendar-check.ts
 */
import { and, eq, gte, ne } from "drizzle-orm";
import { createDb, moments, symbols } from "@desk/db";
import { PhoenixClient } from "@desk/venues";
import { buildCandidates, HORIZON_DAYS, sameInstrument } from "./calendar-sync.js";
import { addDays, etDate } from "./calendar/sessions.js";
import { nasdaqCalendar, nasdaqHistory, type CalendarRow } from "./calendar/sources.js";

const today = etDate(new Date());
const to = addDays(today, HORIZON_DAYS - 1);
const { db, close } = createDb();
const results: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  results.push(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `: ${detail}` : ""}`);
  console.log(results.at(-1));
};

try {
  const active = await db.select().from(symbols).where(eq(symbols.active, true));
  const phx = new PhoenixClient();
  const [markets, stats] = await Promise.all([phx.markets(), phx.latestStats()]);
  const marks = new Map(stats.map((s) => [s.symbol, s.mark_price]));
  const rows: CalendarRow[] = [];
  for (let i = 0; i < HORIZON_DAYS; i++) rows.push(...(await nasdaqCalendar(addDays(today, i))));
  const candidates = buildCandidates(active.map((s) => s.symbol), rows, new Map(markets.map((m) => [m.symbol, m])), today, to);

  // Drop Nasdaq dates that fail the same identity guard calendar-sync applies.
  for (const c of candidates) {
    if (!c.nasdaq) continue;
    const bars = await nasdaqHistory(c.ticker, addDays(today, -365 * 3), today).catch(() => []);
    if (!sameInstrument(bars, marks.get(c.ticker))) delete c.nasdaq;
  }
  const expected = candidates.filter((c) => c.nasdaq || c.phoenix);

  const live = await db
    .select()
    .from(moments)
    .where(and(gte(moments.eventDate, today), ne(moments.status, "CANCELLED")));
  check("symbols synced", active.length > 0, `${active.length} active symbols`);
  check("sources list events in the next 8 weeks", expected.length > 0, `${expected.length} symbols with a date in ${today} … ${to}`);

  for (const c of expected) {
    const m = live.find((x) => x.ticker === c.ticker);
    const srcDates = [c.nasdaq?.date, c.phoenix?.date].filter(Boolean) as string[];
    if (!m) {
      check(`${c.ticker} has a moment`, false, `sources: ${srcDates.join(", ")}`);
      continue;
    }
    const conf = m.confirmation as { method?: string; url?: string; source?: string } | null;
    const dateOk = srcDates.includes(m.eventDate) || conf?.method === "press_release_dated";
    const markOk = m.dateConfirmed ? !!conf?.method && !!(conf.url || conf.source) : (m.sources as { note?: string }).note !== undefined;
    check(
      `${m.id}`,
      dateOk && markOk,
      `${m.eventDate} ${m.timing} ${m.dateConfirmed ? `CONFIRMED via ${conf?.method}` : "ESTIMATED"} · move ${m.expectedMoveBps ?? "n/a"} bps · window ${m.windowOpenTs.toISOString()} → ${m.windowCloseTs.toISOString()}`,
    );
  }
  const extra = live.filter((m) => !expected.some((c) => c.ticker === m.ticker));
  check("no moments without a source", extra.length === 0, extra.map((m) => m.id).join(", "));
} finally {
  await close();
}

const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(failed ? `\nCHECK FAILED (${failed})` : "\nCHECK PASSED");
process.exit(failed ? 1 : 0);
