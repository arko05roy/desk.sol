/**
 * The worker process (PRD §5.5): settlement jobs every TICK_S, calendar-sync hourly,
 * invariant report to Redis for the API's /invariants. One instance per environment.
 *
 *   tsx src/runner.ts            loop
 *   tsx src/runner.ts --once     one pass (scripts, cron)
 */
import { Redis } from "ioredis";
import { address } from "@solana/kit";
import { createDb } from "@desk/db";
import { router } from "@desk/sdk";
import { PMAMM_PROGRAM_ID, PROTECTION_DEFAULTS } from "@desk/shared";
import { PmAmmVenue } from "@desk/venues";
import { runCalendarSync } from "./calendar-sync.js";
import { connect, env, loadRole, log, simClient } from "./lib/chain.js";
import { allTrades, roleSigner, rpc } from "./lib/kit.js";
import { claimer, invariantChecker, keeper, marketCreator, resolver, snapshots, type Ctx } from "./settlement.js";

export const INVARIANT_KEY = "invariants:latest";
const TICK_S = Number(process.env.WORKER_TICK_S ?? 15);
const CALENDAR_EVERY_S = 3600;

export async function createCtx(): Promise<Ctx & { close: () => Promise<void>; redis: Redis }> {
  const routerProgram = address(process.env.DESK_ROUTER_PROGRAM_ID ?? "");
  const [cfgPda] = await router.findConfigPda({ programAddress: routerProgram });
  const cfg = (await router.fetchConfig(rpc(), cfgPda)).data;
  const conn = connect();
  const { db, close } = createDb();
  const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 2 });
  const webhook = process.env.ALERT_WEBHOOK_URL;
  return {
    db,
    redis,
    now: () => new Date(),
    routerProgram,
    simProgram: cfg.simProgram,
    mint: cfg.mint,
    marketCreator: cfg.marketCreator,
    admin: await roleSigner("admin"),
    keeper: await roleSigner("keeper"),
    pm: new PmAmmVenue({ rpcUrl: env.rpcUrl(), programId: PMAMM_PROGRAM_ID, collateralMint: cfg.mint, authority: loadRole("resolver") }),
    sim: simClient(conn),
    seedUsd: Number(process.env.PROTECTION_SEED_USD ?? PROTECTION_DEFAULTS.seedUsd),
    alert: async (msg, data) => {
      log("alert", msg, data);
      if (webhook) await fetch(webhook, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: `desk.sol: ${msg}`, data }, (_, v) => (typeof v === "bigint" ? v.toString() : v)) }).catch(() => {});
    },
    close: async () => {
      redis.disconnect();
      await close();
    },
  };
}

/** One pass of every settlement job, in dependency order. A failing job doesn't stop the rest. */
export async function tick(ctx: Ctx & { redis: Redis }): Promise<void> {
  const step = async (name: string, f: () => Promise<unknown>) => {
    try {
      await f();
    } catch (e) {
      log(name, "failed", { error: (e as Error).message.slice(0, 400) });
    }
  };
  await step("market-creator", () => marketCreator(ctx));
  await step("snapshots", () => snapshots(ctx));
  let trades: Awaited<ReturnType<typeof allTrades>> | undefined;
  await step("trades", async () => (trades = await allTrades(ctx.routerProgram)));
  if (!trades) return;
  await step("keeper", () => keeper(ctx, trades));
  await step("resolver", () => resolver(ctx));
  // Fresh read: keeper/resolver just changed states.
  await step("claimer", async () => claimer(ctx, await allTrades(ctx.routerProgram)));
  await step("invariant", async () => {
    const report = await invariantChecker(ctx, await allTrades(ctx.routerProgram));
    await ctx.redis.set(INVARIANT_KEY, JSON.stringify(report));
  });
}

if (process.argv[1]?.endsWith("runner.ts") || process.argv[1]?.endsWith("runner.js")) {
  const ctx = await createCtx();
  if (process.argv.includes("--once")) {
    await tick(ctx);
    await ctx.close();
    process.exit(0);
  }
  let lastCalendar = 0;
  let stop = false;
  for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => (stop = true));
  log("runner", "started", { tickS: TICK_S, seedUsd: ctx.seedUsd });
  while (!stop) {
    const t0 = Date.now();
    if (Date.now() - lastCalendar > CALENDAR_EVERY_S * 1000) {
      await runCalendarSync().catch((e) => log("calendar-sync", "failed", { error: (e as Error).message }));
      lastCalendar = Date.now();
    }
    await tick(ctx);
    await new Promise((r) => setTimeout(r, Math.max(1000, TICK_S * 1000 - (Date.now() - t0))));
  }
  await ctx.close();
  process.exit(0);
}
