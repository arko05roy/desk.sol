/**
 * hour-creator (PRD v2 §6.3 step 2, V3.1). At HH:00, for each Hourly symbol: one transaction =
 * oracle price post + pm-AMM `initialize_market` (50/50) + `deposit_liquidity` (the seed) +
 * router `init_hour_book`, signed by the oracle and the market creator (who is also the LP).
 *
 * Crash-safe: the `hours` row is written as CREATING with the planned market id before the
 * send. A later tick finishes it from the chain (book exists) or retries with a new id.
 * An hour is skipped, never faked, when Phoenix's price is stale past the late limit or the
 * symbol isn't live.
 */
import { randomBytes } from "node:crypto";
import { address, type Address, type KeyPairSigner } from "@solana/kit";
import { ComputeBudgetProgram, PublicKey } from "@solana/web3.js";
import { and, eq, hours, inArray, symbols, vaultLedger, type Db } from "@desk/db";
import { hourBookAddress, router } from "@desk/sdk";
import { MAX_PRICE_AGE_S, offHoursBoundBps, USDC_UNIT, type AssetClass, type PhoenixCalendar } from "@desk/shared";
import { PhoenixClient, toPriceE8, type PmAmmVenue, type SimClient } from "@desk/venues";
import { log } from "../lib/chain.js";
import { fromWeb3, rpc, send } from "../lib/kit.js";
import { classify, dueHours, hourId, hourRuleText, HOUR_S, marketName, sessionFlags } from "./plan.js";

export const HOURLY_SYMBOLS = (process.env.HOURLY_SYMBOLS ?? "NVDA,GOLD,SKHY").split(",").map((s) => s.trim()).filter(Boolean);
/** Devnet default; PRD §6.4 proposes 500 once the LP holds enough mUSDC. */
export const HOURLY_SEED_USD = Number(process.env.HOURLY_SEED_USD ?? 100);
/** Test mode (PRD V5.1) runs shorter "hours"; on-chain the router accepts 300–3600 s. */
export const HOUR_LEN_S = Number(process.env.HOUR_LEN_S ?? HOUR_S);
/** Past this, an hour that doesn't exist yet is skipped rather than opened late. */
export const CREATE_MAX_LATE_S = Number(process.env.HOUR_CREATE_MAX_LATE_S ?? Math.min(600, HOUR_LEN_S / 6));
const INITIAL_PRICE_BPS = 5_000;
const CALENDAR_TTL_MS = 6 * 3_600_000;

export interface HourCtx {
  db: Db;
  now: () => Date;
  routerProgram: Address;
  pm: PmAmmVenue;
  sim: SimClient;
  oracle: KeyPairSigner;
  creator: KeyPairSigner;
  phx?: PhoenixClient;
}

const calendars = new Map<string, { at: number; cal: PhoenixCalendar }>();
async function calendarFor(uri: string): Promise<PhoenixCalendar> {
  const hit = calendars.get(uri);
  if (hit && Date.now() - hit.at < CALENDAR_TTL_MS) return hit.cal;
  const res = await fetch(uri, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`calendar ${uri}: HTTP ${res.status}`);
  const cal = (await res.json()) as PhoenixCalendar;
  calendars.set(uri, { at: Date.now(), cal });
  return cal;
}

/** pm-AMM market ids are u64; the SDK uses 48 random bits, so do we. */
const randomMarketId = () => Number(randomBytes(6).readUIntBE(0, 6));

async function skip(db: Db, h: { symbol: string; startS: number; endS: number }, assetClass: string, reason: string) {
  await db
    .insert(hours)
    .values({
      id: hourId(h.symbol, h.startS),
      symbol: h.symbol,
      assetClass,
      hourStart: new Date(h.startS * 1000),
      endTs: new Date(h.endS * 1000),
      session: "OPEN",
      boundBps: 0,
      ruleText: "",
      state: "SKIPPED",
      skipReason: reason,
    })
    .onConflictDoNothing();
  log("hour-creator", "skipped", { id: hourId(h.symbol, h.startS), reason });
}

/** Finishes CREATING rows from the chain: OPEN if the book landed, otherwise retried. */
async function reconcile(ctx: HourCtx): Promise<void> {
  const pending = await ctx.db.select().from(hours).where(eq(hours.state, "CREATING"));
  for (const row of pending) {
    const book = await router.fetchMaybeHourBook(rpc(), address(row.hourBook!));
    if (book.exists) {
      await markOpen(ctx, row.id, book.data, row.createTx ?? "unknown", row.seededUsdc ?? 0n, row.updownMarket!);
    } else {
      // Never landed: drop the row so this tick (or the next) plans it again with a new id.
      await ctx.db.delete(hours).where(eq(hours.id, row.id));
      log("hour-creator", "retry", { id: row.id });
    }
  }
}

async function markOpen(ctx: HourCtx, id: string, book: router.HourBook, tx: string, seeded: bigint, market: string) {
  await ctx.db.transaction(async (t) => {
    await t
      .update(hours)
      .set({ state: "OPEN", openPriceE8: book.openE8, openPublishTs: Number(book.openPublishTs), createTx: tx, updatedAt: new Date() })
      .where(eq(hours.id, id));
    await t.insert(vaultLedger).values({ hourId: id, market, kind: "SEED", usdcDelta: -seeded, tx }).onConflictDoNothing();
  });
}

export async function hourCreator(ctx: HourCtx): Promise<{ created: string[]; skipped: string[] }> {
  await reconcile(ctx);
  const nowS = Math.floor(ctx.now().getTime() / 1000);
  const startS = Math.floor(nowS / HOUR_LEN_S) * HOUR_LEN_S;
  // Bounded runs (V3/V5 checks): no hours starting at or after this time.
  const until = process.env.HOURS_CREATE_UNTIL ? Date.parse(process.env.HOURS_CREATE_UNTIL) / 1000 : Infinity;
  if (startS >= until) return { created: [], skipped: [] };
  const ids = HOURLY_SYMBOLS.map((s) => hourId(s, startS));
  const existing = new Set((await ctx.db.select({ id: hours.id }).from(hours).where(inArray(hours.id, ids))).map((r) => r.id));
  const plan = dueHours({ nowS, symbols: HOURLY_SYMBOLS, existing, lenS: HOUR_LEN_S, maxLateS: CREATE_MAX_LATE_S });
  const out = { created: [] as string[], skipped: [] as string[] };
  if (!plan.create.length && !plan.skip.length) return out;

  const syms = new Map(
    (await ctx.db.select().from(symbols).where(and(inArray(symbols.symbol, HOURLY_SYMBOLS), eq(symbols.active, true)))).map((s) => [s.symbol, s]),
  );
  for (const h of plan.skip) {
    await skip(ctx.db, h, syms.get(h.symbol)?.assetClass ?? "equities", "first seen past the creation window");
    out.skipped.push(hourId(h.symbol, h.startS));
  }
  if (!plan.create.length) return out;

  const phx = ctx.phx ?? new PhoenixClient();
  const [stats, markets, observed] = await Promise.all([phx.latestStats(), phx.markets(), phx.markPrice(plan.create[0]!.symbol)]);
  const stat = new Map(stats.map((s) => [s.symbol, s]));
  const meta = new Map(markets.map((m) => [m.symbol, m]));

  for (const h of plan.create) {
    const id = hourId(h.symbol, h.startS);
    const sym = syms.get(h.symbol);
    if (!sym) {
      await skip(ctx.db, h, "equities", "symbol not live on the sim");
      out.skipped.push(id);
      continue;
    }
    const s = stat.get(h.symbol);
    const ageS = s ? nowS - Math.floor(Number(s.timestamp_ms) / 1000) : Infinity;
    if (!s || !(s.mark_price > 0) || ageS > MAX_PRICE_AGE_S) {
      // Phoenix stale: try again next tick; the late limit turns it into a skip.
      log("hour-creator", "waiting for a fresh Phoenix price", { id, ageS });
      continue;
    }
    try {
      const cls = sym.assetClass as AssetClass;
      const uri = meta.get(h.symbol)?.metadata.calendar?.calendarUri;
      const cal = cls === "fx" ? null : await calendarFor(uri ?? "");
      const info = classify(cls, cal, h.startS);
      const boundBps = offHoursBoundBps(sym.maxLeverageBps);
      const seed = BigInt(Math.round(HOURLY_SEED_USD)) * USDC_UNIT;
      const marketId = randomMarketId();
      const market = ctx.pm.client.marketPda(marketId);
      const book = await hourBookAddress(ctx.routerProgram, h.symbol, BigInt(h.startS));

      await ctx.db.insert(hours).values({
        id,
        symbol: h.symbol,
        assetClass: cls,
        hourStart: new Date(h.startS * 1000),
        endTs: new Date(h.endS * 1000),
        session: info.session,
        sessionFlags: sessionFlags(info),
        boundBps,
        ruleText: hourRuleText({ symbol: h.symbol, assetClass: cls, startS: h.startS, endS: h.endS, session: info.session, boundBps }),
        state: "CREATING",
        marketId: BigInt(marketId),
        updownMarket: market.toBase58(),
        hourBook: book,
        seededUsdc: seed,
      });

      const creatorPk = new PublicKey(ctx.creator.address);
      const post = await ctx.sim.postPrices(new PublicKey(ctx.oracle.address), [
        { market: ctx.sim.marketPda(h.symbol), priceE8: toPriceE8(s.mark_price), publishTs: Math.floor(Number(s.timestamp_ms) / 1000), sourceSlot: BigInt(observed.slot) },
      ]);
      const init = await ctx.pm.client.ix.initializeMarket({ authority: creatorPk, marketId, endTs: h.endS, name: marketName(h.symbol, h.startS), initialPriceBps: INITIAL_PRICE_BPS });
      const deposit = await ctx.pm.client.ix.depositLiquidity({ signer: creatorPk, market, amount: seed });
      const sym16 = new Uint8Array(16);
      sym16.set(new TextEncoder().encode(h.symbol));
      const initBook = await router.getInitHourBookInstructionAsync(
        {
          marketCreator: ctx.creator,
          hourBook: book,
          simMarket: address(ctx.sim.marketPda(h.symbol).toBase58()),
          updownMarket: address(market.toBase58()),
          symbol: sym16,
          hourStart: BigInt(h.startS),
          endTs: BigInt(h.endS),
          sessionFlags: sessionFlags(info),
        },
        { programAddress: ctx.routerProgram },
      );
      const signers = [ctx.oracle, ctx.creator];
      const ixs = [
        fromWeb3(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 })),
        fromWeb3(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 })),
        fromWeb3(post, signers),
        fromWeb3(init, signers),
        fromWeb3(deposit, signers),
        initBook,
      ];
      const tx = await send(ixs, ctx.creator);
      await ctx.db.update(hours).set({ createTx: tx }).where(eq(hours.id, id));
      const onChain = await router.fetchHourBook(rpc(), book);
      await markOpen(ctx, id, onChain.data, tx, seed, market.toBase58());
      log("hour-creator", "created", { id, session: info.session, open: Number(onChain.data.openE8) / 1e8, market: market.toBase58(), tx, lateS: nowS - h.startS });
      out.created.push(id);
    } catch (e) {
      // The CREATING row (if written) is reconciled next tick.
      log("hour-creator", "create failed", { id, error: (e as Error).message.slice(0, 400) });
    }
  }
  return out;
}
