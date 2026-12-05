/**
 * market-sync (PRD §5.5 step 0, daily). Mirrors every active Phoenix equity/ETF, commodity
 * and FX market (PRD v2 R10)
 * into desk_perp_sim: creates missing markets, updates changed parameters, and
 * deactivates sim markets Phoenix no longer lists. A symbol without a live Phoenix
 * price is skipped (hidden), never faked.
 *
 *   tsx src/market-sync.ts            # one pass
 *   tsx src/market-sync.ts --dry-run  # print the plan only
 */
import type { TransactionInstruction } from "@solana/web3.js";
import { PhoenixClient, assetClassOf, isListed, mirrorParams, type PhoenixMarket, type SimMarketParams, type SimMarketState } from "@desk/venues";
import { createDb, symbols } from "@desk/db";
import { sql } from "@desk/db";
import { chunk, connect, loadRole, log, sendTx, simClient } from "./lib/chain.js";

/** Per-position profit ceiling: a 25% move. Earnings moves beyond that are rare, and the
 *  vault must reserve this much per open position. Upside quotes use ~1x expected move. */
export const DEFAULT_MAX_PROFIT_BPS = 2_500;
const IX_PER_TX = 5;

export interface SyncPlan {
  create: { symbol: string; params: SimMarketParams }[];
  update: { symbol: string; params: SimMarketParams; changed: string[] }[];
  deactivate: { symbol: string; params: SimMarketParams }[];
  skipped: { symbol: string; reason: string }[];
}

const ZERO_FEED = Array(32).fill(0) as number[];

export function planSync(
  phoenix: Awaited<ReturnType<PhoenixClient["markets"]>>,
  pricedSymbols: Set<string>,
  existing: SimMarketState[],
): SyncPlan {
  const plan: SyncPlan = { create: [], update: [], deactivate: [], skipped: [] };
  const bySymbol = new Map(existing.map((m) => [m.symbol, m]));
  const wanted = new Set<string>();

  for (const pm of phoenix.filter(isListed)) {
    if (!pricedSymbols.has(pm.symbol)) {
      plan.skipped.push({ symbol: pm.symbol, reason: "no live Phoenix price" });
      continue;
    }
    let mirrored;
    try {
      mirrored = mirrorParams(pm);
    } catch (e) {
      plan.skipped.push({ symbol: pm.symbol, reason: (e as Error).message });
      continue;
    }
    wanted.add(pm.symbol);
    const cur = bySymbol.get(pm.symbol);
    const params: SimMarketParams = {
      feedId: cur?.feedId ?? ZERO_FEED,
      maxLeverageBps: mirrored.maxLeverageBps,
      mmBps: mirrored.mmBps,
      takerFeeBps: mirrored.takerFeeBps,
      maxOpenInterest: cur?.maxOpenInterest ?? 0n,
      maxProfitBps: cur?.maxProfitBps ?? DEFAULT_MAX_PROFIT_BPS,
      priceSource: cur?.priceSource ?? "relay",
      active: true,
    };
    if (!cur) {
      plan.create.push({ symbol: pm.symbol, params });
      continue;
    }
    const changed = (["maxLeverageBps", "mmBps", "takerFeeBps", "active"] as const).filter(
      (k) => cur[k] !== params[k],
    );
    if (changed.length) plan.update.push({ symbol: pm.symbol, params, changed });
  }

  for (const m of existing) {
    if (!wanted.has(m.symbol) && m.active) {
      plan.deactivate.push({ symbol: m.symbol, params: { ...m, active: false } });
    }
  }
  return plan;
}

export type SymbolRow = typeof symbols.$inferInsert;

/** The `symbols` table rows: every listed Phoenix market, active iff live on the sim. */
export function symbolRows(phoenix: PhoenixMarket[], sim: SimMarketState[]): SymbolRow[] {
  const live = new Map(sim.map((m) => [m.symbol, m]));
  const rows: SymbolRow[] = [];
  for (const pm of phoenix.filter(isListed)) {
    let p;
    try {
      p = mirrorParams(pm);
    } catch {
      continue;
    }
    rows.push({
      symbol: pm.symbol,
      name: pm.metadata.name,
      assetClass: assetClassOf(pm) ?? "equities",
      classifications: (pm.metadata.classifications ?? []).map(String),
      phoenixMarket: pm.marketPubkey,
      maxLeverageBps: p.maxLeverageBps,
      mmBps: p.mmBps,
      takerFeeBps: p.takerFeeBps,
      active: live.get(pm.symbol)?.active ?? false,
      updatedAt: new Date(),
    });
  }
  return rows;
}

/** Upserts symbols; ones Phoenix dropped are marked inactive (kept for history). */
export async function writeSymbols(rows: SymbolRow[]): Promise<void> {
  const { db, close } = createDb();
  try {
    await db.transaction(async (tx) => {
      await tx.update(symbols).set({ active: false, updatedAt: new Date() });
      for (const r of rows) {
        await tx
          .insert(symbols)
          .values(r)
          .onConflictDoUpdate({
            target: symbols.symbol,
            set: {
              name: r.name,
              assetClass: r.assetClass,
              classifications: r.classifications,
              phoenixMarket: r.phoenixMarket,
              maxLeverageBps: r.maxLeverageBps,
              mmBps: r.mmBps,
              takerFeeBps: r.takerFeeBps,
              active: r.active,
              updatedAt: sql`now()`,
            },
          });
      }
    });
  } finally {
    await close();
  }
}

export async function runMarketSync(opts: { dryRun?: boolean } = {}): Promise<SyncPlan> {
  const conn = connect();
  const admin = loadRole("admin");
  const sim = simClient(conn, admin);
  const phx = new PhoenixClient();

  const [markets, stats, existing] = await Promise.all([phx.markets(), phx.latestStats(), sim.fetchMarkets()]);
  const priced = new Set(stats.filter((s) => s.mark_price > 0).map((s) => s.symbol));
  const plan = planSync(markets, priced, existing);
  log("market-sync", "plan", {
    create: plan.create.length,
    update: plan.update.map((u) => `${u.symbol}:${u.changed.join("+")}`),
    deactivate: plan.deactivate.map((d) => d.symbol),
    skipped: plan.skipped,
  });
  if (opts.dryRun) return plan;

  const ixs: TransactionInstruction[] = [];
  for (const c of plan.create) ixs.push(await sim.initMarket(admin.publicKey, c.symbol, c.params));
  for (const u of [...plan.update, ...plan.deactivate]) ixs.push(await sim.updateMarket(admin.publicKey, u.symbol, u.params));
  for (const batch of chunk(ixs, IX_PER_TX)) {
    const sig = await sendTx(conn, batch, [admin], { cuPriceMicroLamports: 1_000 });
    log("market-sync", "sent", { ixs: batch.length, sig });
  }
  const rows = symbolRows(markets, await sim.fetchMarkets());
  await writeSymbols(rows);
  log("market-sync", "db", { symbols: rows.length, active: rows.filter((r) => r.active).length });
  return plan;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runMarketSync({ dryRun: process.argv.includes("--dry-run") })
    .then(() => process.exit(0))
    .catch((e) => {
      log("market-sync", "failed", { error: (e as Error).message });
      process.exit(1);
    });
}
