import { and, asc, eq, gte, lt, ne } from "@desk/db";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { moments, protectionMarkets, symbols } from "@desk/db";
import type { MomentDetail, MomentList, MomentView } from "@desk/shared";
import type { Deps } from "../deps.js";
import { liveStatus, tradability } from "../tradability.js";

type MomentRow = typeof moments.$inferSelect;
type PmRow = typeof protectionMarkets.$inferSelect;

/** Monday 00:00 UTC of ISO week "2026-W50". */
export function isoWeekStart(week: string): Date {
  const m = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!m) throw new Error("week must look like 2026-W50");
  const jan4 = new Date(Date.UTC(Number(m[1]), 0, 4));
  const monday = new Date(jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * 86_400_000);
  return new Date(monday.getTime() + (Number(m[2]) - 1) * 7 * 86_400_000);
}

export function momentView(deps: Deps, m: MomentRow, pms: PmRow[], name: string): MomentView {
  const now = deps.now();
  const price = deps.prices.get(m.ticker);
  const t = tradability(m, pms[0], !!price?.fresh, now);
  const conf = m.confirmation as { method?: string; url?: string; source?: string; headline?: string } | null;
  return {
    id: m.id,
    ticker: m.ticker,
    name,
    kind: m.kind,
    eventTs: m.eventTs.toISOString(),
    eventDate: m.eventDate,
    timing: m.timing,
    dateConfirmed: m.dateConfirmed,
    confirmation: conf ? { method: conf.method ?? null, source: conf.url ?? conf.source ?? null, headline: conf.headline ?? null } : null,
    windowOpenTs: m.windowOpenTs.toISOString(),
    windowCloseTs: m.windowCloseTs.toISOString(),
    expectedMoveBps: m.expectedMoveBps,
    ruleText: m.ruleText,
    priceSource: m.priceSource,
    status: liveStatus(m, now),
    tradable: t.tradable,
    reason: t.reason,
    price: price ? { value: Number(price.priceE8) / 1e8, publishTs: price.publishTs, fresh: price.fresh } : null,
    protection: pms.map((p) => ({
      direction: p.direction,
      thresholdBps: p.thresholdBps,
      market: p.pmMarket,
      endTs: p.endTs.toISOString(),
      resolution: p.resolution,
      resolutionTx: p.resolutionTx,
      evidence: p.evidence,
    })),
  };
}

export async function momentsRoutes(app: FastifyInstance, deps: Deps) {
  app.get("/moments", async (req, reply) => {
    const q = z.object({ week: z.string().optional() }).safeParse(req.query);
    if (!q.success) return reply.code(400).send({ error: "bad query" });
    await deps.prices.ensureFresh();
    const today = deps.now().toISOString().slice(0, 10);
    const conds = [ne(moments.status, "CANCELLED")];
    if (q.data.week) {
      let start: Date;
      try {
        start = isoWeekStart(q.data.week);
      } catch (e) {
        return reply.code(400).send({ error: (e as Error).message });
      }
      conds.push(gte(moments.eventTs, start), lt(moments.eventTs, new Date(start.getTime() + 7 * 86_400_000)));
    } else {
      conds.push(gte(moments.eventDate, today));
    }
    const rows = await deps.db
      .select({ m: moments, name: symbols.name })
      .from(moments)
      .innerJoin(symbols, eq(symbols.symbol, moments.ticker))
      .where(and(...conds))
      .orderBy(asc(moments.eventTs));
    const pms = await deps.db.select().from(protectionMarkets);
    return { moments: rows.map((r) => momentView(deps, r.m, pms.filter((p) => p.momentId === r.m.id), r.name)) } satisfies MomentList;
  });

  app.get<{ Params: { id: string } }>("/moments/:id", async (req, reply) => {
    const [r] = await deps.db
      .select({ m: moments, name: symbols.name, s: symbols })
      .from(moments)
      .innerJoin(symbols, eq(symbols.symbol, moments.ticker))
      .where(eq(moments.id, req.params.id));
    if (!r) return reply.code(404).send({ error: "no such moment" });
    await deps.prices.ensureFresh();
    const pms = await deps.db.select().from(protectionMarkets).where(eq(protectionMarkets.momentId, r.m.id));
    return {
      ...momentView(deps, r.m, pms, r.name),
      expectedMoveEvidence: r.s.expectedMoveEvidence,
      sources: r.m.sources,
    } satisfies MomentDetail;
  });
}
