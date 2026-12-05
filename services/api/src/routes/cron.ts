/**
 * Serverless workers (Vercel Hobby): nothing runs between requests, so an external pinger
 * (cron-job.org every minute, GitHub Actions as a backup) calls these. Each run is one pass,
 * idempotent, and holds a Redis lock so overlapping pings do nothing.
 *
 *   /cron/tick      every minute  prices on-chain + settlement jobs (runner.tick)
 *   /cron/calendar  hourly        calendar-sync
 *   /cron/markets   daily         market-sync (Phoenix market list → sim)
 *
 * Auth: `Authorization: Bearer $CRON_SECRET`. Unset secret = endpoints disabled.
 */
import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Deps } from "../deps.js";

type Workers = typeof import("@desk/workers");
type Ctx = Awaited<ReturnType<Workers["createCtx"]>>;

/** Under Vercel Hobby's 300 s function limit, so a lock never outlives its run by much. */
const LOCK_S = { tick: 240, calendar: 290, markets: 290 } as const;

let workers: Promise<Workers> | null = null;
let ctx: Promise<Ctx> | null = null;
// Loaded on first cron call: keeps the API's cold start free of the worker deps.
const loadWorkers = () => (workers ??= import("@desk/workers"));
const loadCtx = () =>
  (ctx ??= loadWorkers()
    .then((w) => w.createCtx())
    .catch((e) => {
      ctx = null;
      throw e;
    }));

export function authorized(req: FastifyRequest, secret: string | undefined): boolean {
  return !!secret && req.headers.authorization === `Bearer ${secret}`;
}

export async function cronRoutes(app: FastifyInstance, deps: Deps) {
  const run = (job: keyof typeof LOCK_S, f: () => Promise<unknown>) => async (req: FastifyRequest, reply: FastifyReply) => {
    if (!process.env.CRON_SECRET) return reply.code(503).send({ error: "cron disabled (CRON_SECRET not set)" });
    if (!authorized(req, process.env.CRON_SECRET)) return reply.code(401).send({ error: "unauthorized" });
    const key = `cron:lock:${job}`;
    const token = randomUUID();
    if ((await deps.redis.set(key, token, "EX", LOCK_S[job], "NX")) !== "OK") return { ok: true, skipped: "already running" };
    const t0 = Date.now();
    try {
      const result = await f();
      return { ok: true, job, ms: Date.now() - t0, result: result ?? null };
    } finally {
      if ((await deps.redis.get(key)) === token) await deps.redis.del(key);
    }
  };

  const tick = run("tick", async () => {
    const [w, c] = await Promise.all([loadWorkers(), loadCtx()]);
    await w.tick(c, { refreshPrices: () => w.relayRound(), refreshEveryS: 30 });
  });
  const calendar = run("calendar", async () => {
    const r = await (await loadWorkers()).runCalendarSync();
    return { upserted: r.upserted.length, confirmed: r.confirmed.length, cancelled: r.cancelled.length };
  });
  const markets = run("markets", async () => {
    const plan = await (await loadWorkers()).runMarketSync();
    return { created: plan.create.length, updated: plan.update.length, deactivated: plan.deactivate.length };
  });

  for (const [path, h] of [["/cron/tick", tick], ["/cron/calendar", calendar], ["/cron/markets", markets]] as const) {
    app.get(path, h);
    app.post(path, h);
  }
}
