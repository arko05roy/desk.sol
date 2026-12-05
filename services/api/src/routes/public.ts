/**
 * Public, read-only (PRD E4): the status page and the resolver log (brand.md §14.3:
 * every resolution with its rule, both reference prices and the transaction).
 */
import type { FastifyInstance } from "fastify";
import { desc, eq, isNotNull, moments, protectionMarkets } from "@desk/db";
import type { ResolutionList, StatusReport } from "@desk/shared";
import type { Deps } from "../deps.js";

export const HEARTBEAT_KEY = "workers:heartbeat";
export const INVARIANT_KEY = "invariants:latest";
/** Workers tick every 15 s; three missed ticks = down. */
const WORKER_STALE_S = 60;
const PRICE_STALE_S = 30;

type Level = "operational" | "degraded" | "down";

export async function publicRoutes(app: FastifyInstance, deps: Deps) {
  app.get("/status", async () => {
    const [hbRaw, invRaw, db] = await Promise.all([
      deps.redis.get(HEARTBEAT_KEY).catch(() => null),
      deps.redis.get(INVARIANT_KEY).catch(() => null),
      deps.db.select({ id: moments.id }).from(moments).limit(1).then(() => true, () => false),
    ]);
    const hb = hbRaw ? (JSON.parse(hbRaw) as { at: string; failedJobs: string[]; tickMs: number }) : null;
    const hbAge = hb ? (deps.now().getTime() - new Date(hb.at).getTime()) / 1000 : Infinity;
    const inv = invRaw ? (JSON.parse(invRaw) as { settled: number; passed: number; breaches: unknown[]; checkedAt: string }) : null;
    await deps.prices.ensureFresh().catch(() => {});
    const priceAge = deps.prices.ageS();

    const components: Record<string, { status: Level; detail: string }> = {
      api: { status: db ? "operational" : "down", detail: db ? "ok" : "database unreachable" },
      prices: { status: priceAge < PRICE_STALE_S ? "operational" : "down", detail: `last read ${Math.round(priceAge)}s ago` },
      settlement: {
        status: hbAge > WORKER_STALE_S ? "down" : hb?.failedJobs.length ? "degraded" : "operational",
        detail: hb ? `last run ${Math.round(hbAge)}s ago${hb.failedJobs.length ? `; failing: ${hb.failedJobs.join(", ")}` : ""}` : "no heartbeat",
      },
      maxLossGuarantee: {
        status: !inv ? "degraded" : inv.breaches.length ? "down" : "operational",
        detail: inv ? `${inv.passed} of ${inv.settled} settled trades within max loss` : "no report yet",
      },
    };
    const levels = Object.values(components).map((c) => c.status);
    const overall: Level = levels.includes("down") ? "down" : levels.includes("degraded") ? "degraded" : "operational";
    return { status: overall, components, at: deps.now().toISOString() } satisfies StatusReport;
  });

  app.get("/resolutions", async (req) => {
    const limit = Math.min(Number((req.query as { limit?: string }).limit ?? 100) || 100, 500);
    const rows = await deps.db
      .select({ p: protectionMarkets, ticker: moments.ticker, sources: moments.sources })
      .from(protectionMarkets)
      .innerJoin(moments, eq(moments.id, protectionMarkets.momentId))
      .where(isNotNull(protectionMarkets.resolution))
      .orderBy(desc(protectionMarkets.endTs))
      .limit(limit);
    return {
      resolutions: rows
        // Test moments (scripts/e3-cycle.ts) aren't product events.
        .filter((r) => !(r.sources as { test?: string } | null)?.test)
        .map(({ p, ticker }) => ({
          momentId: p.momentId,
          ticker,
          direction: p.direction,
          thresholdBps: p.thresholdBps,
          market: p.pmMarket,
          resolution: p.resolution!, // filtered by isNotNull
          tx: p.resolutionTx,
          evidence: p.evidence,
          endTs: p.endTs.toISOString(),
        })),
    } satisfies ResolutionList;
  });
}
