/**
 * calendar-sync (PRD §5.5 step 1, every 6 hours). For every active symbol:
 *   - report dates for the next 56 days from the Nasdaq calendar and Phoenix's market metadata,
 *   - confirmation from company press releases (or an admin override),
 *   - the expected move from past earnings reactions (EDGAR 8-K 2.02 + Nasdaq daily prices),
 *   - the trading window from Phoenix's session calendar,
 * then upserts `moments`. All sources are free and keyless. Nothing is seeded or guessed:
 * a symbol without history gets no expected move and is not tradable.
 *
 *   tsx src/calendar-sync.ts             # one pass
 *   tsx src/calendar-sync.ts --dry-run   # compute and print, no writes
 */
import { and, eq, gte, inArray, ne } from "@desk/db";
import { auditLog, createDb, moments, symbols, type Db } from "@desk/db";
import { PhoenixClient, type PhoenixMarket } from "@desk/venues";
import { expectedMove, type Bar, type ExpectedMove, type Release } from "./calendar/expected-move.js";
import { fetchJson } from "./calendar/http.js";
import { computeWindow, quarterId, resolveDate, ruleText, type Candidate, type SourceDate } from "./calendar/moments.js";
import { announcements } from "./calendar/news.js";
import { addDays, etDate, type PhoenixCalendar } from "./calendar/sessions.js";
import { nasdaqCalendar, nasdaqHistory, nasdaqPastReports, secCik, secEarningsReleases, type CalendarRow } from "./calendar/sources.js";
import { log } from "./lib/chain.js";

export const HORIZON_DAYS = 56;
const EXPECTED_MOVE_MAX_AGE_MS = 24 * 3_600_000;
const HISTORY_YEARS = 3;
const PRICE_SOURCE = "phoenix-mark-relay";

const PHOENIX_TIMING: Record<string, SourceDate["timing"]> = { bmo: "BMO", amc: "AMC" };

/** Nasdaq rows for every day in [from, from + days). */
async function sweepNasdaq(from: string, days: number): Promise<CalendarRow[]> {
  const out: CalendarRow[] = [];
  for (let i = 0; i < days; i++) out.push(...(await nasdaqCalendar(addDays(from, i))));
  return out;
}

export function buildCandidates(
  tickers: string[],
  nasdaqRows: CalendarRow[],
  phoenix: Map<string, PhoenixMarket>,
  from: string,
  to: string,
): Candidate[] {
  const inRange = (d: string) => d >= from && d <= to;
  return tickers
    .map((ticker): Candidate => {
      const n = nasdaqRows.filter((r) => r.symbol === ticker && inRange(r.date)).sort((a, b) => a.date.localeCompare(b.date))[0];
      const p = (phoenix.get(ticker)?.metadata.earningsDatesV2 ?? [])
        .filter((e) => inRange(e.date))
        .sort((a, b) => a.date.localeCompare(b.date))[0];
      return {
        ticker,
        ...(n ? { nasdaq: { date: n.date, timing: n.timing } } : {}),
        ...(p ? { phoenix: { date: p.date, timing: PHOENIX_TIMING[p.time ?? ""] ?? "UNKNOWN" } } : {}),
      };
    })
    .filter((c) => c.nasdaq || c.phoenix);
}

/** Past releases: EDGAR 8-K Item 2.02 when the issuer files them, else Nasdaq's last 4 report dates. */
async function pastReleases(ticker: string, cik: string | null): Promise<{ releases: Release[]; source: string }> {
  if (cik) {
    const r = await secEarningsReleases(cik);
    if (r.length >= 4) return { releases: r, source: `sec-8k-2.02 CIK${cik}` };
  }
  return { releases: await nasdaqPastReports(ticker), source: "nasdaq-earnings-surprise" };
}

/** Nasdaq's data is used for a symbol only if its last close is within this of Phoenix's mark. */
export const IDENTITY_MAX_DIFF = 0.15;

/** Same instrument on both venues? Guards against a ticker meaning another company on Nasdaq. */
export function sameInstrument(bars: Bar[], phoenixMark: number | undefined): boolean {
  const last = bars.at(-1)?.close;
  if (!last || !phoenixMark) return false;
  return Math.abs(phoenixMark / last - 1) < IDENTITY_MAX_DIFF;
}

async function refreshExpectedMove(
  db: Db,
  s: typeof symbols.$inferSelect,
  today: string,
  bars: Bar[],
  identityOk: boolean,
): Promise<{ em: ExpectedMove | null; lastReport?: string }> {
  const cik = s.cik ?? (await secCik(s.symbol).catch(() => null));
  const { releases, source } = await pastReleases(s.symbol, cik);
  const lastReport = releases.map((r) => r.date).filter((d) => d < today).sort().at(-1);
  const fresh = s.expectedMoveAt && Date.now() - s.expectedMoveAt.getTime() < EXPECTED_MOVE_MAX_AGE_MS;
  if (fresh) return { em: s.expectedMoveBps === null ? null : ({ bps: s.expectedMoveBps } as ExpectedMove), lastReport };

  const em = identityOk && bars.length ? expectedMove(bars, releases.filter((r) => r.date < today)) : null;
  await db
    .update(symbols)
    .set({
      cik,
      expectedMoveBps: em?.bps ?? null,
      expectedMoveEvidence: em
        ? { method: em.method, medianBps: em.medianBps, volBps: em.volBps, releasesFrom: source, prices: "nasdaq-daily", reactions: em.reactions }
        : {
            reason: !bars.length ? "no price history on Nasdaq" : !identityOk ? "Nasdaq price doesn't match Phoenix (different instrument?)" : `fewer than 4 usable reports (${source})`,
            releasesFrom: source,
          },
      expectedMoveAt: new Date(),
    })
    .where(eq(symbols.symbol, s.symbol));
  return { em, lastReport };
}

export interface SyncResult {
  symbols: number;
  candidates: number;
  upserted: string[];
  confirmed: string[];
  estimated: { id: string; note?: string }[];
  noExpectedMove: string[];
  cancelled: string[];
}

export async function runCalendarSync(opts: { dryRun?: boolean; now?: Date } = {}): Promise<SyncResult> {
  const now = opts.now ?? new Date();
  const today = etDate(now);
  const to = addDays(today, HORIZON_DAYS - 1);
  const { db, close } = createDb();
  try {
    // Earnings only exist for equities; commodities and FX are listed for Hourly (PRD v2 R10).
    const active = await db.select().from(symbols).where(and(eq(symbols.active, true), eq(symbols.assetClass, "equities")));
    const phx = new PhoenixClient();
    const [phxMarkets, stats] = await Promise.all([phx.markets(), phx.latestStats()]);
    const marks = new Map(stats.map((x) => [x.symbol, x.mark_price]));
    const phoenix = new Map(phxMarkets.map((m) => [m.symbol, m]));
    const calUri = (phxMarkets.find((m) => m.symbol === "AAPL")?.metadata as { calendar?: { calendarUri?: string } } | undefined)?.calendar?.calendarUri;
    if (!calUri) throw new Error("Phoenix market metadata has no trading calendar URI");
    const cal = await fetchJson<PhoenixCalendar>(calUri, { ttlS: 24 * 3_600 });

    const rows = await sweepNasdaq(today, HORIZON_DAYS);
    const candidates = buildCandidates(active.map((s) => s.symbol), rows, phoenix, today, to);
    log("calendar-sync", "candidates", { symbols: active.length, nasdaqRows: rows.length, candidates: candidates.length });

    const res: SyncResult = { symbols: active.length, candidates: candidates.length, upserted: [], confirmed: [], estimated: [], noExpectedMove: [], cancelled: [] };
    for (const c of candidates) {
      const s = active.find((x) => x.symbol === c.ticker)!;
      const bars = await nasdaqHistory(s.symbol, addDays(today, -365 * HISTORY_YEARS), today).catch(() => [] as Bar[]);
      const identityOk = sameInstrument(bars, marks.get(s.symbol));
      if (!identityOk && c.nasdaq) {
        log("calendar-sync", "nasdaq ignored", { ticker: c.ticker, lastClose: bars.at(-1)?.close ?? null, phoenixMark: marks.get(s.symbol) ?? null });
        delete c.nasdaq;
        if (!c.phoenix) continue;
      }
      const { em, lastReport } = await refreshExpectedMove(db, s, today, bars, identityOk);
      const ann = await announcements(s.name).catch((e) => {
        log("calendar-sync", "news failed", { ticker: c.ticker, error: (e as Error).message });
        return [];
      });
      const r = resolveDate(c, ann, lastReport);
      if (!r || r.date < today || r.date > to) continue;

      const id = quarterId(c.ticker, r.date);
      const [prev] = await db.select().from(moments).where(eq(moments.id, id));
      // An admin confirmation stands while the date is unchanged.
      const adminKept = prev?.dateConfirmed && (prev.confirmation as { method?: string } | null)?.method === "admin" && prev.eventDate === r.date;
      const confirmed = adminKept ? true : r.confirmed;
      const confirmation = adminKept ? prev!.confirmation : r.confirmation;
      const w = computeWindow(cal, r.date, r.timing);
      const row = {
        id,
        ticker: c.ticker,
        eventDate: r.date,
        timing: r.timing,
        eventTs: w.eventTs,
        windowOpenTs: w.windowOpenTs,
        windowCloseTs: w.windowCloseTs,
        expectedMoveBps: em?.bps ?? null,
        ruleText: ruleText(c.ticker, w, em?.bps ?? null),
        priceSource: PRICE_SOURCE,
        dateConfirmed: confirmed,
        confirmation,
        sources: { nasdaq: c.nasdaq ?? null, phoenix: c.phoenix ?? null, note: r.note ?? null, syncedAt: now.toISOString() },
        updatedAt: now,
      };
      res.upserted.push(id);
      if (confirmed) res.confirmed.push(id);
      else res.estimated.push({ id, ...(r.note ? { note: r.note } : {}) });
      if (!em) res.noExpectedMove.push(id);
      if (opts.dryRun) continue;

      // Only UPCOMING moments change; once trading opened, the date and rule are frozen.
      if (prev && prev.status !== "UPCOMING") continue;
      await db.transaction(async (tx) => {
        await tx.insert(moments).values(row).onConflictDoUpdate({ target: moments.id, set: row });
        const changes: Record<string, unknown> = {};
        if (!prev) changes.created = { date: r.date, timing: r.timing };
        else {
          if (prev.eventDate !== r.date || prev.timing !== r.timing) changes.date = { from: `${prev.eventDate} ${prev.timing}`, to: `${r.date} ${r.timing}` };
          if (prev.dateConfirmed !== confirmed) changes.confirmed = { from: prev.dateConfirmed, to: confirmed, via: confirmation };
        }
        if (Object.keys(changes).length) {
          await tx.insert(auditLog).values({ entity: "moment", entityId: id, action: "calendar-sync", payload: changes, actor: "calendar-sync" });
        }
        // A date that moved into another quarter leaves an orphan: cancel it.
        const orphans = await tx
          .update(moments)
          .set({ status: "CANCELLED", updatedAt: now })
          .where(and(eq(moments.ticker, c.ticker), ne(moments.id, id), eq(moments.status, "UPCOMING"), gte(moments.eventDate, today)))
          .returning({ id: moments.id });
        for (const o of orphans) {
          res.cancelled.push(o.id);
          await tx.insert(auditLog).values({ entity: "moment", entityId: o.id, action: "cancelled", payload: { replacedBy: id }, actor: "calendar-sync" });
        }
      });
    }

    // Upcoming moments no source lists any more are cancelled, never silently kept.
    if (!opts.dryRun) {
      const listed = new Set(res.upserted);
      const stale = await db
        .select({ id: moments.id })
        .from(moments)
        .where(and(eq(moments.status, "UPCOMING"), gte(moments.eventDate, today)));
      const drop = stale.map((m) => m.id).filter((id) => !listed.has(id));
      if (drop.length) {
        await db.update(moments).set({ status: "CANCELLED", updatedAt: now }).where(inArray(moments.id, drop));
        for (const id of drop) await db.insert(auditLog).values({ entity: "moment", entityId: id, action: "cancelled", payload: { reason: "no longer listed by any source" }, actor: "calendar-sync" });
        res.cancelled.push(...drop);
      }
    }
    log("calendar-sync", "done", {
      upserted: res.upserted.length,
      confirmed: res.confirmed.length,
      estimated: res.estimated.length,
      noExpectedMove: res.noExpectedMove,
      cancelled: res.cancelled,
    });
    return res;
  } finally {
    await close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runCalendarSync({ dryRun: process.argv.includes("--dry-run") })
    .then((r) => {
      for (const e of r.estimated) log("calendar-sync", "estimated", e);
      process.exit(0);
    })
    .catch((e) => {
      log("calendar-sync", "failed", { error: (e as Error).stack ?? String(e) });
      process.exit(1);
    });
}
