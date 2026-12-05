/**
 * E3 settlement workers (PRD §5.5). Each job is one idempotent pass; `runner.ts` calls them on
 * a tick. The chain is the source of truth for trades; the DB holds moments, markets, prices
 * and the audit trail.
 *
 *   market-creator  T−48h: GAP_UP + GAP_DOWN pm-AMM markets, seeded, plus one ALT each.
 *   snapshots       reference prices at window open and window close (relayed Phoenix mark).
 *   liquidator      any time: liquidate a perp leg the sim would accept (mirrors its margin check).
 *   keeper          at window close: close every open perp leg (sync if the sim already closed it).
 *   resolver        after the market's endTs: apply the published rule, resolve, store evidence.
 *   claimer         claim protection for every trade on a resolved market (to the user's ATA).
 *   invariant       every settled trade: loss ≤ max loss. Breaches go to audit_log and the alert hook.
 */
import { and, eq, gte, isNull, lte, ne } from "@desk/db";
import { address, type Address, type KeyPairSigner } from "@solana/kit";
import { PublicKey } from "@solana/web3.js";
import { auditLog, moments, protectionMarkets, referencePrices, type Db } from "@desk/db";
import { buildCreateMomentLookupTable, momentAccounts, momentLookupTableAddresses, router, tradeAccounts, type MomentAccounts } from "@desk/sdk";
import { MAX_PRICE_AGE_S, PMAMM_MIN_MARKET_DURATION_S, PROTECTION_DEFAULTS, TRADING_CUTOFF_BEFORE_CLOSE_S, USDC_UNIT, type ProtectionDirection } from "@desk/shared";
import { simMath, type PmAmmVenue, type SimClient } from "@desk/venues";
import { ruleText, type Window } from "./calendar/moments.js";
import { log } from "./lib/chain.js";
import { accountExists, allTrades, rpc, send, type ChainTrade } from "./lib/kit.js";

export const CREATE_LEAD_S = 48 * 3600;
/** pm market endTs = window close + this; the keeper closes perps in between. */
export const RESOLVE_BUFFER_S = Number(process.env.RESOLVE_BUFFER_S ?? 300);
/** A reference price taken later than this after its target time is marked late in the evidence. */
export const SNAPSHOT_LATE_S = 120;

export interface Ctx {
  db: Db;
  now: () => Date;
  routerProgram: Address;
  simProgram: Address;
  mint: Address;
  marketCreator: Address;
  admin: KeyPairSigner;
  keeper: KeyPairSigner;
  /** v2: signs the price post in hour-creation transactions. */
  oracle: KeyPairSigner;
  /** v2: the pm-AMM market creator (resolver key), also the hours' LP. */
  creator: KeyPairSigner;
  /** Resolver-authority pm venue (creates, seeds and resolves markets). */
  pm: PmAmmVenue;
  sim: SimClient;
  seedUsd: number;
  alert: (msg: string, data: Record<string, unknown>, key?: string) => Promise<void>;
}

type PmRow = typeof protectionMarkets.$inferSelect;
const unix = (d: Date) => Math.floor(d.getTime() / 1000);

async function audit(db: Db, entity: string, entityId: string, action: string, payload: unknown, tx?: string) {
  await db.insert(auditLog).values({ entity, entityId, action, payload, tx: tx ?? null, actor: "workers" });
}

async function accountsFor(ctx: Ctx, symbol: string, pmMarket: Address): Promise<MomentAccounts> {
  return momentAccounts({
    programs: { router: ctx.routerProgram, sim: ctx.simProgram },
    mint: ctx.mint,
    symbol,
    pmMarket,
    marketCreator: ctx.marketCreator,
  });
}

// ─── rule ────────────────────────────────────────────────────────────────────────────────

export interface Evidence {
  rule: string;
  direction: ProtectionDirection;
  thresholdBps: number;
  open: { priceE8: string; ts: string; source: string; slot: string | null };
  close: { priceE8: string; ts: string; source: string; slot: string | null };
  /** (close − open) / open, bps, rounded toward zero. */
  moveBps: number;
  outcome: "YES" | "NO";
  late?: string[];
}

/** The published rule (calendar/moments.ts ruleText). Pure; exact integer math. */
export function outcome(direction: ProtectionDirection, thresholdBps: number, openE8: bigint, closeE8: bigint): { moveBps: number; yes: boolean } {
  const diff = closeE8 - openE8;
  const moveBps = Number((diff * 10_000n) / openE8);
  // |diff| / open ≥ t / 10_000  ⇔  |diff| · 10_000 ≥ t · open  (no rounding at the edge)
  const big = (d: bigint) => d * 10_000n >= BigInt(thresholdBps) * openE8;
  const yes = direction === "GAP_UP" ? diff > 0n && big(diff) : diff < 0n && big(-diff);
  return { moveBps, yes };
}

// ─── market-creator ──────────────────────────────────────────────────────────────────────

export async function marketCreator(ctx: Ctx): Promise<void> {
  const now = ctx.now();
  const due = await ctx.db
    .select()
    .from(moments)
    .where(
      and(
        eq(moments.status, "UPCOMING"),
        eq(moments.dateConfirmed, true),
        lte(moments.windowOpenTs, new Date(now.getTime() + CREATE_LEAD_S * 1000)),
        gte(moments.windowCloseTs, new Date(now.getTime() + TRADING_CUTOFF_BEFORE_CLOSE_S * 1000)),
      ),
    );
  for (const m of due) {
    if (m.expectedMoveBps === null) continue;
    const threshold = Math.round(m.expectedMoveBps * PROTECTION_DEFAULTS.thresholdMultiple);
    const have = await ctx.db.select().from(protectionMarkets).where(eq(protectionMarkets.momentId, m.id));
    for (const direction of ["GAP_UP", "GAP_DOWN"] as const) {
      if (have.some((p) => p.direction === direction)) continue;
      const endTs = Math.max(unix(m.windowCloseTs) + RESOLVE_BUFFER_S, unix(now) + PMAMM_MIN_MARKET_DURATION_S + 60);
      const name = `${m.ticker} ${direction === "GAP_UP" ? "up" : "down"} ${(threshold / 100).toFixed(1)}%`;
      const seed = BigInt(ctx.seedUsd) * USDC_UNIT;
      const created = await ctx.pm.createMarket({ name, endTs, initialPriceBps: PROTECTION_DEFAULTS.initialPriceBps, seedUsdc: seed });
      // Row first, ALT second: a crash in between leaves a market we still track.
      await ctx.db.insert(protectionMarkets).values({
        momentId: m.id,
        direction,
        thresholdBps: threshold,
        pmMarket: created.market.toBase58(),
        endTs: new Date(endTs * 1000),
        seededUsdc: seed,
      });
      await audit(ctx.db, "protection_market", created.market.toBase58(), "created", { momentId: m.id, direction, threshold, endTs, seed: seed.toString() }, created.signature);
      log("market-creator", "market", { moment: m.id, direction, market: created.market.toBase58(), tx: created.signature });
    }
    const rule = ruleText(m.ticker, m as unknown as Window, threshold);
    if (m.ruleText !== rule) await ctx.db.update(moments).set({ ruleText: rule, updatedAt: new Date() }).where(eq(moments.id, m.id));
  }

  // Lookup tables for markets that don't have one yet.
  for (const p of await ctx.db.select().from(protectionMarkets).where(isNull(protectionMarkets.lookupTable))) {
    const [m] = await ctx.db.select().from(moments).where(eq(moments.id, p.momentId));
    if (!m) continue;
    const accounts = await accountsFor(ctx, m.ticker, address(p.pmMarket));
    const recentSlot = await rpc().getSlot({ commitment: "finalized" }).send();
    const alt = await buildCreateMomentLookupTable({ authority: ctx.admin, payer: ctx.admin, recentSlot, addresses: momentLookupTableAddresses(accounts) });
    const sig = await send(alt.instructions, ctx.admin);
    await ctx.db.update(protectionMarkets).set({ lookupTable: alt.lookupTable }).where(eq(protectionMarkets.id, p.id));
    await audit(ctx.db, "protection_market", p.pmMarket, "lookup-table", { lookupTable: alt.lookupTable }, sig);
    log("market-creator", "alt", { market: p.pmMarket, lookupTable: alt.lookupTable, tx: sig });
  }
}

// ─── snapshots ───────────────────────────────────────────────────────────────────────────

export async function snapshots(ctx: Ctx): Promise<void> {
  const now = ctx.now();
  const live = await ctx.db
    .select()
    .from(moments)
    .where(and(ne(moments.status, "CANCELLED"), ne(moments.status, "RESOLVED"), lte(moments.windowOpenTs, now)));
  for (const m of live) {
    const marketsFor = await ctx.db.select().from(protectionMarkets).where(eq(protectionMarkets.momentId, m.id));
    if (!marketsFor.length) continue;
    const have = await ctx.db.select().from(referencePrices).where(eq(referencePrices.momentId, m.id));
    for (const [kind, at] of [["OPEN", m.windowOpenTs], ["CLOSE", m.windowCloseTs]] as const) {
      if (now < at || have.some((r) => r.kind === kind)) continue;
      const sm = await ctx.sim.fetchMarket(m.ticker);
      if (!sm) continue;
      const override = sm.overridePriceE8 > 0n;
      const fresh = override || (sm.relayPriceE8 > 0n && unix(now) - sm.relayPublishTs <= MAX_PRICE_AGE_S);
      if (!fresh) {
        log("snapshots", "price stale, retrying", { moment: m.id, kind });
        continue;
      }
      await ctx.db.insert(referencePrices).values({
        momentId: m.id,
        kind,
        priceE8: override ? sm.overridePriceE8 : sm.relayPriceE8,
        source: override ? "sim-override (devnet oracle driver)" : "phoenix-mark via sim relay",
        slot: override ? null : sm.relaySourceSlot,
        ts: override ? now : new Date(sm.relayPublishTs * 1000),
      }).onConflictDoNothing();
      log("snapshots", "reference", { moment: m.id, kind, lateS: Math.round((now.getTime() - at.getTime()) / 1000) });
    }
  }
}

// ─── keeper ──────────────────────────────────────────────────────────────────────────────

export async function keeper(ctx: Ctx, trades?: ChainTrade[]): Promise<void> {
  const now = unix(ctx.now());
  for (const t of trades ?? (await allTrades(ctx.routerProgram))) {
    const d = t.data;
    if (d.state !== router.TradeState.Open && d.state !== router.TradeState.ProtectionClaimed) continue;
    if (now < Number(d.windowClose)) continue;
    try {
      if (!(await accountExists(d.perpPosition))) {
        // Liquidated or closed on the sim directly: record it, payout read from the sim event.
        const ix = router.getSyncClosedPositionInstruction({ trade: t.address, simPosition: d.perpPosition }, { programAddress: ctx.routerProgram });
        log("keeper", "synced", { trade: t.address, tx: await send([ix], ctx.keeper) });
        continue;
      }
      const m = await accountsFor(ctx, t.symbol, d.pmMarket);
      const ta = await tradeAccounts(m, d.user, t.momentId, d.nonce);
      const ix = await router.getCloseEventTradeInstructionAsync(
        {
          caller: ctx.keeper,
          trade: t.address,
          user: d.user,
          userUsdc: ta.userUsdc,
          mint: ctx.mint,
          simProgram: ctx.simProgram,
          simConfig: m.simConfig,
          simMarket: d.simMarket,
          simPosition: d.perpPosition,
          simVault: m.simVault,
        },
        { programAddress: ctx.routerProgram },
      );
      const sig = await send([ix], ctx.keeper);
      await audit(ctx.db, "event_trade", t.address, "keeper-close", { user: d.user }, sig);
      log("keeper", "closed", { trade: t.address, tx: sig });
    } catch (e) {
      // Retried next tick; force_close is permissionless after window_close + grace anyway.
      log("keeper", "close failed", { trade: t.address, error: (e as Error).message.slice(0, 300) });
    }
  }
}

// ─── liquidator ──────────────────────────────────────────────────────────────────────────

/**
 * Liquidate perp legs below maintenance margin, through the router (permissionless). Checked
 * off-chain with the sim's own math first, so we only send transactions the sim will accept.
 */
export async function liquidator(ctx: Ctx, trades: ChainTrade[]): Promise<void> {
  const open = trades.filter((t) => t.data.state === router.TradeState.Open || t.data.state === router.TradeState.ProtectionClaimed);
  if (!open.length) return;
  const markets = new Map((await ctx.sim.fetchMarkets()).map((m) => [m.symbol, m]));
  for (const t of open) {
    const sm = markets.get(t.symbol);
    if (!sm) continue;
    const mark = sm.overridePriceE8 > 0n ? sm.overridePriceE8 : sm.relayPriceE8;
    if (mark <= 0n) continue;
    const pos = await ctx.sim.fetchPosition(new PublicKey(t.data.perpPosition));
    if (!pos) continue;
    const p = simMath.pnl(pos.side, pos.notional, pos.entryPriceE8, mark);
    if (!simMath.isLiquidatable(pos.margin, pos.notional, BigInt(sm.mmBps), p)) continue;
    try {
      const d = t.data;
      const m = await accountsFor(ctx, t.symbol, d.pmMarket);
      const ta = await tradeAccounts(m, d.user, t.momentId, d.nonce);
      const ix = await router.getLiquidateEventTradeInstructionAsync(
        {
          caller: ctx.keeper,
          trade: t.address,
          user: d.user,
          userUsdc: ta.userUsdc,
          mint: ctx.mint,
          simProgram: ctx.simProgram,
          simConfig: m.simConfig,
          simMarket: d.simMarket,
          simPosition: d.perpPosition,
          simVault: m.simVault,
        },
        { programAddress: ctx.routerProgram },
      );
      const sig = await send([ix], ctx.keeper);
      await audit(ctx.db, "event_trade", t.address, "liquidated", { user: d.user, markE8: mark.toString(), pnl: p.toString() }, sig);
      log("liquidator", "liquidated", { trade: t.address, mark: mark.toString(), tx: sig });
    } catch (e) {
      log("liquidator", "liquidate failed", { trade: t.address, error: (e as Error).message.slice(0, 300) });
    }
  }
}

// ─── resolver ────────────────────────────────────────────────────────────────────────────

export async function resolver(ctx: Ctx): Promise<void> {
  const now = ctx.now();
  const due = await ctx.db
    .select()
    .from(protectionMarkets)
    .where(and(isNull(protectionMarkets.resolution), lte(protectionMarkets.endTs, now)));
  for (const p of due) {
    const refs = await ctx.db.select().from(referencePrices).where(eq(referencePrices.momentId, p.momentId));
    const [m] = await ctx.db.select().from(moments).where(eq(moments.id, p.momentId));
    const open = refs.find((r) => r.kind === "OPEN");
    const close = refs.find((r) => r.kind === "CLOSE");
    if (!m || !open || !close) {
      log("resolver", "waiting for reference prices", { market: p.pmMarket, open: !!open, close: !!close });
      continue;
    }
    const { moveBps, yes } = outcome(p.direction, p.thresholdBps, open.priceE8, close.priceE8);
    const late = (
      [
        ["open", open.ts, m.windowOpenTs],
        ["close", close.ts, m.windowCloseTs],
      ] as const
    ).flatMap(([k, got, want]) => (Math.abs(got.getTime() - want.getTime()) > SNAPSHOT_LATE_S * 1000 ? [`${k} price taken at ${got.toISOString()}`] : []));
    const ref = (r: typeof open) => ({ priceE8: r.priceE8.toString(), ts: r.ts.toISOString(), source: r.source, slot: r.slot?.toString() ?? null });
    const evidence: Evidence = {
      rule: m.ruleText,
      direction: p.direction,
      thresholdBps: p.thresholdBps,
      open: ref(open),
      close: ref(close),
      moveBps,
      outcome: yes ? "YES" : "NO",
      ...(late.length ? { late } : {}),
    };
    const market = new PublicKey(p.pmMarket);
    const account = await ctx.pm.fetchMarket(market);
    let sig: string | null = null;
    if (!account.resolved) sig = await ctx.pm.resolve(market, yes ? "yes" : "no");
    else if ((account.winningSide === 1) !== yes) {
      await ctx.alert("pm market resolved against the rule", { market: p.pmMarket, onChain: account.winningSide, expected: yes });
    }
    await ctx.db.update(protectionMarkets).set({ resolution: yes ? "YES" : "NO", resolutionTx: sig, evidence }).where(eq(protectionMarkets.id, p.id));
    await audit(ctx.db, "protection_market", p.pmMarket, "resolved", evidence, sig ?? undefined);
    log("resolver", "resolved", { market: p.pmMarket, direction: p.direction, moveBps, outcome: evidence.outcome, tx: sig });

    const all = await ctx.db.select().from(protectionMarkets).where(eq(protectionMarkets.momentId, p.momentId));
    if (all.every((x) => x.resolution || x.id === p.id)) {
      await ctx.db.update(moments).set({ status: "RESOLVED", updatedAt: new Date() }).where(eq(moments.id, p.momentId));
    }
  }
}

// ─── claimer ─────────────────────────────────────────────────────────────────────────────

export async function claimer(ctx: Ctx, trades?: ChainTrade[]): Promise<void> {
  const resolved = new Map<string, PmRow>();
  for (const p of await ctx.db.select().from(protectionMarkets)) if (p.resolution) resolved.set(p.pmMarket, p);
  for (const t of trades ?? (await allTrades(ctx.routerProgram))) {
    const d = t.data;
    if (d.state !== router.TradeState.Open && d.state !== router.TradeState.PerpClosed) continue;
    const p = resolved.get(d.pmMarket);
    if (!p) continue;
    try {
      const m = await accountsFor(ctx, t.symbol, d.pmMarket);
      const ta = await tradeAccounts(m, d.user, t.momentId, d.nonce);
      const ix = await router.getClaimProtectionInstructionAsync(
        {
          caller: ctx.keeper,
          trade: t.address,
          user: d.user,
          userUsdc: ta.userUsdc,
          mint: ctx.mint,
          pmProgram: m.programs.pm,
          pmMarket: d.pmMarket,
          yesMint: m.yesMint,
          noMint: m.noMint,
          pmVault: m.pmVault,
          escrowUsdc: ta.escrowUsdc,
          escrowYes: ta.escrowYes,
          escrowNo: ta.escrowNo,
        },
        { programAddress: ctx.routerProgram },
      );
      const alt = p.lookupTable ? { table: address(p.lookupTable), addresses: momentLookupTableAddresses(m) } : undefined;
      const sig = await send([ix], ctx.keeper, alt);
      await audit(ctx.db, "event_trade", t.address, "claim", { user: d.user, resolution: p.resolution }, sig);
      log("claimer", "claimed", { trade: t.address, resolution: p.resolution, tx: sig });
    } catch (e) {
      log("claimer", "claim failed", { trade: t.address, error: (e as Error).message.slice(0, 300) });
    }
  }
}

// ─── invariant-checker ───────────────────────────────────────────────────────────────────

export interface InvariantReport {
  checkedAt: string;
  settled: number;
  passed: number;
  breaches: { trade: string; loss: string; maxLoss: string }[];
  /** Perp payout unknown on-chain (sim liquidated it directly): counted, not passed or failed. */
  unverified: string[];
}

/** PRD §3.4 / brand.md §12: on 100% of settled trades, debit − returned ≤ max_loss. */
export function checkInvariant(trades: ChainTrade[], now: Date): InvariantReport {
  const r: InvariantReport = { checkedAt: now.toISOString(), settled: 0, passed: 0, breaches: [], unverified: [] };
  for (const t of trades) {
    const d = t.data;
    if (d.state !== router.TradeState.Settled) continue;
    r.settled++;
    if (!d.perpPayoutKnown) {
      // The perp leg can still only have lost its margin; the cap holds if margin + fee + premium ≤ max loss.
      if (d.debit <= d.maxLoss) r.passed++;
      else r.unverified.push(t.address);
      continue;
    }
    const loss = d.debit - d.perpPayout - d.protectionPayout;
    if (loss <= d.maxLoss) r.passed++;
    else r.breaches.push({ trade: t.address, loss: loss.toString(), maxLoss: d.maxLoss.toString() });
  }
  return r;
}

export async function invariantChecker(ctx: Ctx, trades?: ChainTrade[]): Promise<InvariantReport> {
  const report = checkInvariant(trades ?? (await allTrades(ctx.routerProgram)), ctx.now());
  for (const b of report.breaches) {
    const seen = await ctx.db.select().from(auditLog).where(and(eq(auditLog.entityId, b.trade), eq(auditLog.action, "invariant-breach")));
    if (seen.length) continue;
    await audit(ctx.db, "event_trade", b.trade, "invariant-breach", b);
    await ctx.alert("max-loss invariant breached", b);
  }
  return report;
}
