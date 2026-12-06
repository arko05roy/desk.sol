/**
 * v2 routes (PRD v2 §7): the hour timeline, Hourly Up/Down and refunded trades. Same rules as
 * v1: the server never signs for the user (only the oracle's price post, and the market
 * creator's `/refunded/prepare`), geofence at build (451), every quote says `tradable` + why.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { ComputeBudgetProgram, PublicKey } from "@solana/web3.js";
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createNoopSigner,
  createSignerFromKeyPair,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  partiallySignTransactionMessageWithSigners,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signature as toSignature,
  type Address,
  type Instruction,
} from "@solana/kit";
import { and, desc, eq, gte, hourPositions, hours, inArray, lte, symbols, vaultLedger } from "@desk/db";
import {
  associatedTokenAddress,
  momentAccounts,
  buildCreateMomentLookupTable,
  buildOpenRefundedTrade,
  buildTakeHour,
  fromLegacyInstruction,
  hourBookAddress,
  pmMarketAccounts,
  router,
  symbolLookupTableAddresses,
} from "@desk/sdk";
import { liquidationClearsLevel, QuoteError, quoteHourly, quoteRefunded, refundDistanceBps, simLiqPrice, touchLevels, touchPrior } from "@desk/quote";
import {
  BuildPositionRequest,
  CloseRequest,
  CLOSED_SIGMA_FACTOR,
  DEFAULT_HOURLY_SIGMA_BPS,
  DEFAULT_REFUND_DISTANCE_BPS,
  HOUR_DEFAULTS,
  HOURLY_QUOTE_CUTOFF_S,
  HOURLY_SIGMA_BPS,
  HourlyQuoteRequest,
  hourId as makeHourId,
  hourlySymbols,
  hourlyUpdownOn,
  REFUND_WINDOW,
  refundWindowStart,
  RefundWindowRequest,
  type RefundWindow,
  hourRuleText,
  hourSession,
  offHoursBoundBps,
  PMAMM_FEE_BPS,
  PrepareRefundedRequest,
  PROTECTION_DEFAULTS,
  QUOTE_DEFAULTS,
  REFUND_DEFAULTS,
  REFUND_DISTANCE_BPS,
  RefundedQuoteRequest,
  SubmittedRequest,
  USDC_UNIT,
  type AssetClass,
  type HourDetail,
  type HourlyQuote,
  type HourView,
  type PositionState,
  type PositionView,
  type RefundedQuote,
  type RefundedRefusal,
} from "@desk/shared";
import { fetchPhoenixCalendar, marketState, quoteSwap } from "@desk/venues";
import type { Deps } from "../deps.js";
import { chainMomentId, hourStatus, refundDistanceFor, hourTradability, hourWindow, sessionLabel } from "../hours-view.js";
import { sendSigned } from "../send.js";
import { vaultSeedIx } from "../vault-seed.js";
import { INVARIANT_KEY } from "./public.js";
import { chainState, countryOf, pricePostIx } from "./trades.js";
import { sellToCover } from "./stocks.js";

type HourRow = typeof hours.$inferSelect;
type SymbolRow = typeof symbols.$inferSelect;
type PositionRow = typeof hourPositions.$inferSelect;

const BPS = 10_000n;
const DEFAULT_PUBKEY = "11111111111111111111111111111111";
const E8 = 1e8;
/**
 * Refunded sizing assumes the entry may be this much further from the level than the quote's
 * price (the open posts a fresh price): a higher entry for a long only moves its liquidation
 * price toward the level, so leverage is sized for the worse case.
 */
const ENTRY_BUFFER_BPS = 20n;
const usd = (n: number) => BigInt(Math.round(n * 1e6)) * (USDC_UNIT / 1_000_000n);

export interface StoredHourQuote {
  kind: "HOURLY" | "REFUNDED";
  id: string;
  hourId: string;
  symbol: string;
  side: "UP" | "DOWN";
  amount: string;
  expiresAt: string;
  minOut?: string;
  tokensOut?: string;
  leverageBps?: number;
  margin?: string;
  notional?: string;
  refundCost?: string;
  refund?: string;
  levelE8?: string;
  liqPriceE8?: string;
  touchMarket?: string | null;
}
export const hourQuoteKey = (id: string) => `hquote:${id}`;

function geofenced(req: FastifyRequest, deps: Deps): boolean {
  const country = countryOf(req);
  return (!!country && deps.config.blockedCountries.has(country)) || (!country && process.env.GEOFENCE_STRICT === "1");
}

async function hourRow(deps: Deps, id: string): Promise<HourRow | undefined> {
  return (await deps.db.select().from(hours).where(eq(hours.id, id)))[0];
}
async function symbolRow(deps: Deps, symbol: string): Promise<SymbolRow | undefined> {
  return (await deps.db.select().from(symbols).where(eq(symbols.symbol, symbol)))[0];
}
export async function hourBook(deps: Deps, row: HourRow) {
  if (!row.hourBook) return null;
  const a = await router.fetchMaybeHourBook(deps.chain.rpc, address(row.hourBook));
  return a.exists ? a.data : null;
}

/** Up/Down pool prices; null when there's no pool or our liquidity has left. */
async function poolPrices(deps: Deps, row: HourRow, now: Date): Promise<{ up: number | null; down: number | null; liquidity: boolean }> {
  if (!row.updownMarket) return { up: null, down: null, liquidity: false };
  const m = await deps.chain.pmMarket(row.updownMarket).catch(() => null);
  if (!m) return { up: null, down: null, liquidity: false };
  const s = marketState(m, Math.floor(now.getTime() / 1000));
  if (s.resolved) return { up: s.winner === "yes" ? 1 : 0, down: s.winner === "yes" ? 0 : 1, liquidity: false };
  const liquidity = BigInt(m.totalLpShares.toString()) > 0n;
  return liquidity ? { up: s.price, down: 1 - s.price, liquidity } : { up: null, down: null, liquidity };
}

function livePrice(deps: Deps, symbol: string) {
  const p = deps.prices.get(symbol);
  return p ? { value: Number(p.priceE8) / E8, publishTs: p.publishTs, fresh: p.fresh } : null;
}

async function hourView(deps: Deps, row: HourRow, now: Date): Promise<HourView> {
  const pool = row.state === "OPEN" || row.state === "RESOLVED" || row.state === "LP_RECLAIMED" ? await poolPrices(deps, row, now) : { up: null, down: null };
  const t = hourTradability(row, "hourly", !!deps.prices.get(row.symbol)?.fresh, now);
  return {
    id: row.id,
    symbol: row.symbol,
    assetClass: row.assetClass as AssetClass,
    hourStart: row.hourStart.toISOString(),
    endTs: row.endTs.toISOString(),
    session: row.session as HourView["session"],
    sessionLabel: sessionLabel(row.session, row.assetClass, row.boundBps),
    busyLabel: row.busyLabel,
    status: hourStatus(row, now),
    ruleText: row.ruleText,
    openPrice: row.openPriceE8 ? Number(row.openPriceE8) / E8 : null,
    price: livePrice(deps, row.symbol),
    upPrice: pool.up,
    downPrice: pool.down,
    cutoffTs: new Date(row.endTs.getTime() - HOURLY_QUOTE_CUTOFF_S * 1000).toISOString(),
    refundCutoffTs: new Date(row.endTs.getTime() - HOUR_DEFAULTS.refundCutoffS * 1000).toISOString(),
    tradable: t.tradable,
    reason: t.reason,
    result: row.resolutionUpdown ? (row.resolutionUpdown === "YES" ? "UP" : "DOWN") : null,
  };
}

/** An hour that doesn't exist yet, shown with the session and rule its market will carry. */
async function upcomingView(deps: Deps, sym: SymbolRow, startS: number, lenS: number, calendarUri: string | undefined): Promise<HourView> {
  const cls = sym.assetClass as AssetClass;
  const cal = cls === "fx" || !calendarUri ? null : await fetchPhoenixCalendar(calendarUri).catch(() => null);
  const info = hourSession(cls, cal, startS);
  const boundBps = offHoursBoundBps(sym.maxLeverageBps);
  const end = new Date((startS + lenS) * 1000);
  return {
    id: makeHourId(sym.symbol, startS),
    symbol: sym.symbol,
    assetClass: cls,
    hourStart: new Date(startS * 1000).toISOString(),
    endTs: end.toISOString(),
    session: info.session,
    sessionLabel: sessionLabel(info.session, cls, boundBps),
    busyLabel: null,
    status: "UPCOMING",
    ruleText: hourRuleText({ symbol: sym.symbol, assetClass: cls, startS, endS: startS + lenS, session: info.session, boundBps }),
    openPrice: null,
    price: livePrice(deps, sym.symbol),
    upPrice: null,
    downPrice: null,
    cutoffTs: new Date(end.getTime() - HOURLY_QUOTE_CUTOFF_S * 1000).toISOString(),
    refundCutoffTs: new Date(end.getTime() - HOUR_DEFAULTS.refundCutoffS * 1000).toISOString(),
    tradable: false,
    reason: `Opens at ${new Date(startS * 1000).toISOString().slice(11, 16)} UTC.`,
    result: null,
  };
}

/** The level and market for a side: down touch for Up trades, up touch for Down trades. */
export function touchFor(side: "UP" | "DOWN", book: router.HourBook | null) {
  const market = side === "UP" ? book?.touchDownMarket : book?.touchUpMarket;
  const level = side === "UP" ? book?.downLevelE8 : book?.upLevelE8;
  return market && market !== DEFAULT_PUBKEY ? { market: market as string, levelE8: level! } : null;
}

/** Opening price (bps) of the hour's touch market for a side, from the time left now. */
function priorFor(row: HourRow, book: router.HourBook, side: "UP" | "DOWN", now: Date, mmBps: number): number {
  const sigma = (HOURLY_SIGMA_BPS[row.symbol] ?? DEFAULT_HOURLY_SIGMA_BPS) * (row.session === "OPEN" ? 1 : CLOSED_SIGMA_FACTOR);
  return touchPrior({ distanceBps: distanceFor(row, mmBps), sigmaHourlyBps: sigma, remainingS: Number(book.endTs) - Math.floor(now.getTime() / 1000), dir: side === "UP" ? "down" : "up" });
}

function distanceFor(row: HourRow, mmBps: number): number {
  return refundDistanceFor(row.symbol, row.session, row.boundBps, mmBps);
}

// ─── positions ───────────────────────────────────────────────────────────────────────────

function positionView(p: PositionRow, row: Pick<HourRow, "symbol">): PositionView {
  const q = p.quote as StoredHourQuote;
  return {
    id: p.id,
    kind: p.kind as PositionView["kind"],
    user: p.userPubkey,
    hourId: p.hourId,
    symbol: row.symbol,
    side: p.side,
    amount: p.amount.toString(),
    pda: p.pda,
    state: p.state as PositionState,
    tokens: p.tokens?.toString() ?? (q.tokensOut ?? q.refund ?? null),
    debit: p.debit?.toString() ?? null,
    payout: p.payout?.toString() ?? null,
    pnl: p.pnl?.toString() ?? null,
    leverage: q.leverageBps ? q.leverageBps / 10_000 : null,
    liqPrice: q.liqPriceE8 ? Number(q.liqPriceE8) / E8 : null,
    level: q.levelE8 ? Number(q.levelE8) / E8 : null,
    refunded: p.refunded,
    refundBackedBy: (q as { refundBackedBy?: string | null }).refundBackedBy ?? null,
    openTx: p.openTx,
    createdAt: p.createdAt.toISOString(),
    settledAt: p.settledAt?.toISOString() ?? null,
  };
}

/** Pull chain truth into the row. */
async function reconcilePosition(deps: Deps, p: PositionRow, row: HourRow): Promise<PositionRow> {
  if (p.state === "SETTLED" || p.state === "FAILED" || p.state === "QUOTED") return p;
  let patch: Partial<PositionRow> | null = null;
  if (p.kind === "HOURLY") {
    const a = await router.fetchMaybeHourPosition(deps.chain.rpc, address(p.pda));
    if (!a.exists) return p;
    const d = a.data;
    const paid = d.state === router.HourPositionState.Paid;
    const live: PositionState = deps.now() >= row.endTs ? "CLOSING" : "LIVE";
    patch = {
      state: paid ? "SETTLED" : live,
      tokens: d.tokens,
      debit: d.debit,
      ...(paid ? { payout: d.payout, pnl: d.payout - d.debit, settledAt: new Date(Number(d.settledAt) * 1000) } : {}),
    };
  } else {
    const t = await deps.chain.eventTrade(p.pda);
    if (!t) return p;
    const s = chainState(t.state);
    const settled = s === "SETTLED";
    const payout = t.perpPayout + t.protectionPayout;
    patch = {
      state: s === "LIVE" ? "LIVE" : s === "SETTLED" ? "SETTLED" : "CLOSING",
      tokens: t.yesAmount,
      debit: t.debit,
      ...(settled ? { payout, pnl: payout - t.debit, refunded: t.protectionPayout > 0n, settledAt: new Date(Number(t.settledAt) * 1000) } : {}),
    };
  }
  if (patch.state === p.state && patch.tokens === p.tokens && patch.state !== "SETTLED") return p;
  const [updated] = await deps.db.update(hourPositions).set(patch).where(eq(hourPositions.id, p.id)).returning();
  return updated ?? p;
}

// ─── touch market + lookup table (server-signed) ─────────────────────────────────────────

/** Creates the symbol's lookup table once; returns it and its addresses. */
async function ensureSymbolTable(deps: Deps, sym: SymbolRow): Promise<{ table: Address; addresses: Address[] }> {
  const creator = deps.config.creator!;
  const addresses = await symbolLookupTableAddresses({
    programs: { router: deps.config.routerProgram, sim: deps.config.simProgram },
    mint: deps.config.mint,
    symbol: sym.symbol,
    marketCreator: deps.config.marketCreator,
  });
  if (sym.hourLookupTable) return { table: address(sym.hourLookupTable), addresses };
  const signer = await createSignerFromKeyPair(creator.keyPair);
  const recentSlot = await deps.chain.rpc.getSlot({ commitment: "finalized" }).send();
  const built = await buildCreateMomentLookupTable({ authority: signer, payer: signer, recentSlot, addresses });
  await sendSigned(deps.chain, built.instructions, signer);
  // A new table is usable from the next slot.
  const slot = await deps.chain.rpc.getSlot({ commitment: "confirmed" }).send();
  for (let i = 0; i < 20 && (await deps.chain.rpc.getSlot({ commitment: "confirmed" }).send()) <= slot; i++) await new Promise((r) => setTimeout(r, 300));
  await deps.db.update(symbols).set({ hourLookupTable: built.lookupTable }).where(eq(symbols.symbol, sym.symbol));
  return { table: built.lookupTable, addresses };
}

/** Lazily creates this hour's touch market for a side (PRD v2 §3.2.6). Idempotent. */
export async function prepareTouch(deps: Deps, row: HourRow, side: "UP" | "DOWN"): Promise<{ market: string; levelE8: bigint; created: boolean; tx: string | null }> {
  const book = await hourBook(deps, row);
  if (!book) throw new HttpError(409, "Opening this hour. Try again in a few seconds.");
  const existing = touchFor(side, book);
  if (existing) return { ...existing, created: false, tx: null };
  const pm = deps.hours?.pmCreator;
  const creator = deps.config.creator;
  if (!pm || !creator) throw new HttpError(503, "Refunded trades are paused. Try again later.");
  const now = deps.now();
  const t = hourTradability(row, "refunded", true, now);
  if (!t.tradable) throw new HttpError(409, t.reason!);

  // One creator per hour+side; a concurrent caller waits for the book to show the market.
  const lockKey = `prepare:${row.id}:${side}`;
  const got = await deps.redis.set(lockKey, "1", "EX", 60, "NX");
  if (got !== "OK") {
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const b = await hourBook(deps, row);
      const m = touchFor(side, b);
      if (m) return { ...m, created: false, tx: null };
    }
    throw new HttpError(503, "Getting this trade ready. Try again shortly.");
  }
  try {
    const sym = await symbolRow(deps, row.symbol);
    if (!sym) throw new HttpError(404, "no such symbol");
    await ensureSymbolTable(deps, sym);
    const dir = side === "UP" ? "down" : "up";
    const distance = distanceFor(row, sym.mmBps);
    const levels = touchLevels(book.openE8, distance);
    const levelE8 = dir === "down" ? levels.downE8 : levels.upE8;
    const endS = Number(book.endTs);
    const prior = priorFor(row, book, side, now, sym.mmBps);
    const marketId = randomBytes(6).readUIntBE(0, 6);
    const market = pm.client.marketPda(marketId);
    const creatorPk = new PublicKey(creator.address);
    const seed = BigInt(REFUND_DEFAULTS.seedUsd) * USDC_UNIT;
    // S3: the symbol's holder vault seeds it when its buffer allows; else the creator does.
    const vs = await vaultSeedIx(deps, row.symbol, address(market.toBase58()), seed).catch((e) => {
      console.warn("vault seed unavailable, creator seeds", { symbol: row.symbol, error: (e as Error).message.slice(0, 200) });
      return null;
    });
    // The creator seeds the touch market; without the funds the deposit would fail on chain.
    if (!vs && (await deps.chain.usdcBalance(creator.address)) < seed) {
      console.warn("refund seed: market creator is short of USDC", { need: seed.toString() });
      throw new HttpError(503, "Refunded trades are paused. Try again later.");
    }
    const signer = await createSignerFromKeyPair(creator.keyPair);
    const name = `${row.symbol} touch ${dir} ${row.hourStart.toISOString().slice(0, 16).replace("T", " ")} UTC`;
    const ixs: Instruction[] = [
      // initialize (~115k CU) + deposit (~485k CU) exceed the 600k default; same budget as hour creation.
      fromLegacyInstruction(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 })),
      fromLegacyInstruction(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 })),
      fromLegacyInstruction(await pm.client.ix.initializeMarket({ authority: creatorPk, marketId, endTs: endS, name, initialPriceBps: prior }), [signer]),
      vs ? vs.ix : fromLegacyInstruction(await pm.client.ix.depositLiquidity({ signer: creatorPk, market, amount: seed }), [signer]),
      await router.getSetTouchMarketInstructionAsync(
        {
          marketCreator: signer,
          hourBook: address(row.hourBook!),
          touchMarket: address(market.toBase58()),
          dir: dir === "down" ? router.TouchDir.Down : router.TouchDir.Up,
          levelE8,
        },
        { programAddress: deps.config.routerProgram },
      ),
    ];
    const tx = await sendSigned(deps.chain, ixs, signer, undefined, vs?.tables);
    const patch = dir === "down" ? { touchDownMarket: market.toBase58(), downLevelE8: levelE8 } : { touchUpMarket: market.toBase58(), upLevelE8: levelE8 };
    await deps.db.update(hours).set({ ...patch, updatedAt: new Date() }).where(eq(hours.id, row.id));
    // The LP-key ledger books only the creator's own seeds; a vault seed is on chain (SeedRecord).
    if (!vs) await deps.db.insert(vaultLedger).values({ hourId: row.id, market: market.toBase58(), kind: "SEED", usdcDelta: -seed, tx }).onConflictDoNothing();
    if (vs) await deps.redis.set(`touch:vault:${market.toBase58()}`, row.symbol);
    console.info("touch market seeded", { symbol: row.symbol, market: market.toBase58(), by: vs ? `vault ${vs.vault}` : "creator", tx });
    return { market: market.toBase58(), levelE8, created: true, tx };
  } finally {
    await deps.redis.del(lockKey);
  }
}

/**
 * The symbol's current refund window (PRD V8), created on demand by the first refunded trade:
 * oracle price post + `init_hour_book` with no Up/Down market (system program), signed by the
 * market creator. Starts REFUND_WINDOW.offsetS after the UTC hour so it never shares an
 * Hourly book's address or id. Idempotent; one creator at a time per window.
 */
export async function ensureRefundWindow(deps: Deps, symbol: string): Promise<HourRow> {
  const nowS = Math.floor(deps.now().getTime() / 1000);
  const startS = refundWindowStart(nowS);
  const endS = startS - REFUND_WINDOW.offsetS + REFUND_WINDOW.lenS;
  const id = makeHourId(symbol, startS);
  const have = await hourRow(deps, id);
  if (have?.state === "OPEN") return have;
  if (have && have.state !== "CREATING") throw new HttpError(409, "This refund window has closed. The next one opens on the hour.");
  const creator = deps.config.creator;
  if (!creator || !deps.config.oracle) throw new HttpError(503, "Refunded trades are paused. Try again later.");
  const sym = await symbolRow(deps, symbol);
  if (!sym?.active) throw new HttpError(404, "no such symbol");
  await deps.prices.ensureFresh().catch(() => {});
  if (!deps.prices.get(symbol)?.fresh) throw new HttpError(409, "Prices are paused. Try again shortly.");

  const lockKey = `window:${id}`;
  if ((await deps.redis.set(lockKey, "1", "EX", 60, "NX")) !== "OK") {
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const r = await hourRow(deps, id);
      if (r?.state === "OPEN") return r;
    }
    throw new HttpError(503, "Getting this trade ready. Try again shortly.");
  }
  try {
    const book = await hourBookAddress(deps.config.routerProgram, symbol, BigInt(startS));
    let tx = have?.createTx ?? null;
    if (!(await router.fetchMaybeHourBook(deps.chain.rpc, book)).exists) {
      const cls = sym.assetClass as AssetClass;
      const uri = deps.hours ? (await deps.hours.phx.markets().catch(() => [])).find((m) => m.symbol === symbol)?.metadata?.calendar?.calendarUri : undefined;
      const cal = cls === "fx" || !uri ? null : await fetchPhoenixCalendar(uri).catch(() => null);
      const info = hourSession(cls, cal, startS);
      const flags = (info.session === "CLOSED" ? 1 : 0) | (info.session === "REOPEN" ? 2 : 0);
      const boundBps = offHoursBoundBps(sym.maxLeverageBps);
      if (!have) {
        await deps.db
          .insert(hours)
          .values({
            id,
            kind: "REFUND",
            symbol,
            assetClass: cls,
            hourStart: new Date(startS * 1000),
            endTs: new Date(endS * 1000),
            session: info.session,
            sessionFlags: flags,
            boundBps,
            ruleText: refundWindowRule(symbol, startS, endS),
            state: "CREATING",
            hourBook: book,
            seededUsdc: 0n,
          })
          .onConflictDoNothing();
      }
      const signer = await createSignerFromKeyPair(creator.keyPair);
      const post = await pricePostIx(deps, symbol);
      const sym16 = new Uint8Array(16);
      sym16.set(new TextEncoder().encode(symbol));
      const init = await router.getInitHourBookInstructionAsync(
        {
          marketCreator: signer,
          hourBook: book,
          simMarket: address((await simMarketAddress(deps, symbol)).toString()),
          updownMarket: address(DEFAULT_PUBKEY),
          symbol: sym16,
          hourStart: BigInt(startS),
          endTs: BigInt(endS),
          sessionFlags: flags,
        },
        { programAddress: deps.config.routerProgram },
      );
      tx = await sendSigned(deps.chain, [...(post ? [post] : []), init], signer);
    }
    const b = (await router.fetchHourBook(deps.chain.rpc, book)).data;
    const [row] = await deps.db
      .update(hours)
      .set({ state: "OPEN", openPriceE8: b.openE8, openPublishTs: Number(b.openPublishTs), createTx: tx ?? "unknown", updatedAt: new Date() })
      .where(eq(hours.id, id))
      .returning();
    return row!;
  } finally {
    await deps.redis.del(lockKey);
  }
}

async function simMarketAddress(deps: Deps, symbol: string) {
  const m = (await deps.chain.simMarkets()).find((x) => x.symbol === symbol);
  if (!m) throw new HttpError(404, "no such symbol");
  return m.address.toBase58();
}

const hhmmUtc = (s: number) => new Date(s * 1000).toISOString().slice(11, 16) + " UTC";
function refundWindowRule(symbol: string, startS: number, endS: number): string {
  return (
    `${symbol} refund window, ${new Date(startS * 1000).toISOString().slice(0, 10)} ${hhmmUtc(startS)} to ${hhmmUtc(endS)}. ` +
    `The window's open is the price posted as it was created. A refund level is touched if any posted price from the open until ` +
    `the end reaches it (at or below a down level, at or above an up level). Refunded trades close by ${HOUR_DEFAULTS.refundCloseLeadS / 60} minutes before the end.`
  );
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

// ─── routes ──────────────────────────────────────────────────────────────────────────────

export async function hoursRoutes(app: FastifyInstance, deps: Deps) {
  app.get("/hours", async (req, reply) => {
    const q = req.query as { symbols?: string; from?: string; to?: string };
    const now = deps.now();
    const w = hourWindow(q, now);
    if (!w) return reply.code(400).send({ error: "bad from/to (max 7 days)" });
    const wanted = q.symbols ? q.symbols.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean).slice(0, 20) : hourlySymbols();
    await deps.prices.ensureFresh().catch(() => {});
    const rows = await deps.db
      .select()
      .from(hours)
      .where(and(eq(hours.kind, "HOURLY"), inArray(hours.symbol, wanted), gte(hours.endTs, w.from), lte(hours.hourStart, w.to)))
      .orderBy(hours.hourStart);
    const out = await Promise.all(rows.map((r) => hourView(deps, r, now)));
    // Upcoming hours (not created yet) for the Hourly symbols in the window.
    const have = new Set(rows.map((r) => r.id));
    const hourly = new Set(hourlySymbols());
    const syms = (await deps.db.select().from(symbols).where(inArray(symbols.symbol, wanted))).filter((s) => hourly.has(s.symbol) && s.active);
    if (syms.length && deps.hours && hourlyUpdownOn()) {
      const meta = new Map((await deps.hours.phx.markets().catch(() => [])).map((m) => [m.symbol, m.metadata?.calendar?.calendarUri]));
      const lenS = 3_600;
      const nowS = Math.floor(now.getTime() / 1000);
      for (let s = Math.ceil(nowS / lenS) * lenS; s * 1000 <= w.to.getTime(); s += lenS) {
        for (const sym of syms) {
          if (!have.has(makeHourId(sym.symbol, s))) out.push(await upcomingView(deps, sym, s, lenS, meta.get(sym.symbol)));
        }
      }
    }
    out.sort((a, b) => a.hourStart.localeCompare(b.hourStart) || a.symbol.localeCompare(b.symbol));
    return { hours: out };
  });

  app.get<{ Params: { id: string } }>("/hours/:id", async (req, reply) => {
    const row = await hourRow(deps, req.params.id);
    if (!row) return reply.code(404).send({ error: "no such hour" });
    const now = deps.now();
    await deps.prices.ensureFresh().catch(() => {});
    const view = await hourView(deps, row, now);
    const pool = row.updownMarket ? await poolPrices(deps, row, now) : { liquidity: false };
    const detail: HourDetail = {
      ...view,
      updownMarket: row.updownMarket,
      touch: [
        { dir: "down", level: row.downLevelE8 ? Number(row.downLevelE8) / E8 : 0, market: row.touchDownMarket, resolution: row.resolutionTouchDown },
        { dir: "up", level: row.upLevelE8 ? Number(row.upLevelE8) / E8 : 0, market: row.touchUpMarket, resolution: row.resolutionTouchUp },
      ].filter((t) => t.market) as HourDetail["touch"],
      evidence: row.evidence ?? null,
      liquidity: pool.liquidity,
    };
    return detail;
  });

  // ── Hourly ──
  app.post("/hourly/quote", async (req, reply) => {
    const body = HourlyQuoteRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad request", issues: body.error.issues });
    const { hourId, side, amountUsd } = body.data;
    if (amountUsd < 1 || amountUsd > HOUR_DEFAULTS.maxHourAmountUsd) {
      return reply.code(422).send({ error: `Amount must be between $1 and $${HOUR_DEFAULTS.maxHourAmountUsd}.` });
    }
    const row = await hourRow(deps, hourId);
    if (!row) return reply.code(404).send({ error: "no such hour" });
    const now = deps.now();
    await deps.prices.ensureFresh().catch(() => {});
    const t = hourTradability(row, "hourly", !!deps.prices.get(row.symbol)?.fresh, now);
    const account = row.updownMarket ? await deps.chain.pmMarket(row.updownMarket) : null;
    if (!account) return reply.code(409).send({ error: t.reason ?? "Opening this hour. Try again in a few seconds." });
    const nowS = Math.floor(now.getTime() / 1000);
    let q;
    try {
      q = quoteHourly({
        side,
        amount: usd(amountUsd),
        maxAmount: usd(HOUR_DEFAULTS.maxHourAmountUsd),
        slippageBps: PROTECTION_DEFAULTS.slippageBps,
        buy: (n) => {
          const s = quoteSwap(account, side === "UP" ? "usdcToYes" : "usdcToNo", Number(n), nowS);
          return { out: BigInt(s.out), feeUsdc: BigInt(s.fee) };
        },
      });
    } catch (e) {
      if (e instanceof QuoteError) return reply.code(422).send({ error: e.message, code: e.code });
      if (e instanceof Error && /resolved|expired|liquidity/i.test(e.message)) return reply.code(422).send({ error: "This hour is closed." });
      throw e;
    }
    const id = randomUUID();
    const expiresAt = new Date(now.getTime() + QUOTE_DEFAULTS.quoteTtlS * 1000).toISOString();
    const quote: HourlyQuote = {
      id,
      hourId,
      side,
      amount: q.amount.toString(),
      tokensOut: q.tokensOut.toString(),
      ifRight: q.tokensOut.toString(),
      price: Number(q.priceBps) / 10_000,
      pmFee: q.pmFee.toString(),
      minOut: q.minOut.toString(),
      expiresAt,
      tradable: t.tradable,
      reason: t.reason,
    };
    const stored: StoredHourQuote = { kind: "HOURLY", id, hourId, symbol: row.symbol, side, amount: quote.amount, expiresAt, minOut: quote.minOut, tokensOut: quote.tokensOut };
    await deps.redis.set(hourQuoteKey(id), JSON.stringify(stored), "EX", QUOTE_DEFAULTS.quoteTtlS + 60);
    return quote;
  });

  app.post("/hourly/build", async (req, reply) => {
    const body = BuildPositionRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad request", issues: body.error.issues });
    if (geofenced(req, deps)) return reply.code(451).send({ error: "desk.sol isn't available where you are." });
    const sq = await loadQuote(deps, body.data.quoteId, "HOURLY");
    if ("status" in sq) return reply.code(sq.status).send({ error: sq.error });
    const row = (await hourRow(deps, sq.hourId))!;
    const now = deps.now();
    await deps.prices.ensureFresh().catch(() => {});
    const t = hourTradability(row, "hourly", !!deps.prices.get(row.symbol)?.fresh, now);
    if (!t.tradable) return reply.code(409).send({ error: t.reason });
    const amount = BigInt(sq.amount);
    if ((await deps.chain.usdcBalance(body.data.user)) < amount) return reply.code(422).send({ error: "Not enough USDC in your wallet for this amount." });

    const user = createNoopSigner(address(body.data.user));
    const nonce = randomBytes(8).readBigUInt64LE() >> 1n;
    const built = await buildTakeHour({
      programs: { router: deps.config.routerProgram, sim: deps.config.simProgram },
      mint: deps.config.mint,
      hourBook: address(row.hourBook!),
      updown: await pmMarketAccounts({ mint: deps.config.mint, market: address(row.updownMarket!), marketCreator: deps.config.marketCreator }),
      user,
      nonce,
      side: sq.side,
      amount,
      minOut: BigInt(sq.minOut!),
    });
    const sym = await symbolRow(deps, row.symbol);
    const tx = await userTx(deps, row.symbol, user, built.instructions, sym?.hourLookupTable ?? null);
    await deps.db
      .insert(hourPositions)
      .values({ id: sq.id, kind: "HOURLY", userPubkey: body.data.user, hourId: row.id, side: sq.side, amount, nonce, pda: built.position, quote: sq, state: "QUOTED" })
      .onConflictDoNothing();
    await deps.redis.del(hourQuoteKey(sq.id));
    return { positionId: sq.id, tx };
  });

  // ── refunded ──
  app.post("/refunded/quote", async (req, reply) => {
    const body = RefundedQuoteRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad request", issues: body.error.issues });
    const { hourId, side, amountUsd } = body.data;
    const presets = HOUR_DEFAULTS.refundedAmountPresetsUsd;
    if (amountUsd < 10 || amountUsd > HOUR_DEFAULTS.maxHourAmountUsd) {
      return reply.code(422).send({ error: `Amount must be between $10 and $${HOUR_DEFAULTS.maxHourAmountUsd} (e.g. $${presets.join(", $")}).` });
    }
    const row = await hourRow(deps, hourId);
    if (!row) return reply.code(404).send({ error: "no such hour" });
    const refuse = (reason: string): RefundedRefusal => ({ hourId, side, tradable: false, reason });
    const now = deps.now();
    await deps.prices.ensureFresh().catch(() => {});
    const price = deps.prices.get(row.symbol);
    const t = hourTradability(row, "refunded", !!price?.fresh, now);
    const book = await hourBook(deps, row);
    if (!book || !price || price.priceE8 <= 0n) return refuse(t.reason ?? "Opening this hour. Try again in a few seconds.");
    const sym = await symbolRow(deps, row.symbol);
    if (!sym) return reply.code(404).send({ error: "no such symbol" });

    const touch = touchFor(side, book);
    const levels = touchLevels(book.openE8, distanceFor(row, sym.mmBps));
    const levelE8 = touch?.levelE8 ?? (side === "UP" ? levels.downE8 : levels.upE8);
    const account = touch ? await deps.chain.pmMarket(touch.market) : null;
    const nowS = Math.floor(now.getTime() / 1000);
    // Before prepare: price the refund at the touch prior the market will open with (preview).
    const prior = priorFor(row, book, side, now, sym.mmBps);
    const buyYes = account
      ? (n: bigint) => {
          const s = quoteSwap(account, "usdcToYes", Number(n), nowS);
          return { out: BigInt(s.out), feeUsdc: BigInt(s.fee) };
        }
      : (n: bigint) => {
          const fee = (n * BigInt(PMAMM_FEE_BPS) + BPS - 1n) / BPS;
          return { out: ((n - fee) * BPS) / BigInt(prior), feeUsdc: fee };
        };
    const E = price.priceE8;
    const sizedEntry = side === "UP" ? (E * (BPS + ENTRY_BUFFER_BPS)) / BPS : (E * (BPS - ENTRY_BUFFER_BPS)) / BPS;
    let q;
    try {
      q = quoteRefunded({
        side,
        amount: usd(amountUsd),
        entryE8: sizedEntry,
        levelE8,
        mmBps: sym.mmBps,
        maxLeverageBps: sym.maxLeverageBps,
        takerFeeBps: sym.takerFeeBps,
        buyYes,
        refundShareBps: REFUND_DEFAULTS.refundShareBps,
        epsBps: REFUND_DEFAULTS.epsBps,
      });
    } catch (e) {
      if (e instanceof QuoteError) {
        const next = `Next hour opens at ${row.endTs.toISOString().slice(11, 16)} UTC.`;
        if (row.kind === "REFUND") return refuse(e.code === "MOVE_TOO_LARGE" ? "The price has moved close to this window's refund level. Try again on the next hour." : "Amount too small for a refunded trade.");
        return refuse(e.code === "MOVE_TOO_LARGE" ? `Too close to this hour's refund level. ${next}` : "Amount too small for a refunded trade.");
      }
      if (e instanceof Error && /resolved|expired|liquidity/i.test(e.message)) return refuse("Refunded trades for this hour have closed.");
      throw e;
    }
    const mm = BigInt(sym.mmBps);
    // Shown liquidation price at today's price (the sizing used the worse entry).
    const liqE8 = simLiqPrice(side, q.margin, q.notional, mm, E);
    if (!liquidationClearsLevel(side, q.margin, q.notional, mm, E, levelE8)) return refuse("Prices are moving fast. Try again in a moment.");
    const id = randomUUID();
    const expiresAt = new Date(now.getTime() + QUOTE_DEFAULTS.quoteTtlS * 1000).toISOString();
    const quote: RefundedQuote = {
      id,
      hourId,
      side,
      amount: q.amount.toString(),
      leverage: Number(q.leverageBps) / 10_000,
      margin: q.margin.toString(),
      notional: q.notional.toString(),
      markPrice: Number(E) / E8,
      liqPrice: Number(liqE8) / E8,
      level: Number(levelE8) / E8,
      refund: q.refund.toString(),
      refundCost: q.refundCost.toString(),
      feesEst: (q.openFee + q.closeFee + q.networkFee).toString(),
      debit: q.debit.toString(),
      prepared: !!touch,
      expiresAt,
      tradable: t.tradable,
      reason: t.reason,
    };
    const stored: StoredHourQuote = {
      kind: "REFUNDED",
      id,
      hourId,
      symbol: row.symbol,
      side,
      amount: quote.amount,
      expiresAt,
      leverageBps: Number(q.leverageBps),
      margin: quote.margin,
      notional: quote.notional,
      refundCost: quote.refundCost,
      refund: quote.refund,
      levelE8: levelE8.toString(),
      liqPriceE8: liqE8.toString(),
      touchMarket: touch?.market ?? null,
    };
    await deps.redis.set(hourQuoteKey(id), JSON.stringify(stored), "EX", QUOTE_DEFAULTS.quoteTtlS + 60);
    return quote;
  });

  app.post("/refunded/window", async (req, reply) => {
    const body = RefundWindowRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad request", issues: body.error.issues });
    let row;
    try {
      row = await ensureRefundWindow(deps, body.data.symbol);
    } catch (e) {
      if (e instanceof HttpError) return reply.code(e.status).send({ error: e.message });
      throw e;
    }
    const out: RefundWindow = {
      hourId: row.id,
      symbol: row.symbol,
      startTs: row.hourStart.toISOString(),
      endTs: row.endTs.toISOString(),
      closeBy: new Date(row.endTs.getTime() - HOUR_DEFAULTS.refundCloseLeadS * 1000).toISOString(),
      refundCutoffTs: new Date(row.endTs.getTime() - HOUR_DEFAULTS.refundCutoffS * 1000).toISOString(),
      openPrice: Number(row.openPriceE8 ?? 0n) / E8,
    };
    return out;
  });

  app.post("/refunded/prepare", async (req, reply) => {
    const body = PrepareRefundedRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad request", issues: body.error.issues });
    const row = await hourRow(deps, body.data.hourId);
    if (!row) return reply.code(404).send({ error: "no such hour" });
    let r;
    try {
      r = await prepareTouch(deps, row, body.data.side);
    } catch (e) {
      if (e instanceof HttpError) return reply.code(e.status).send({ error: e.message });
      throw e;
    }
    return { hourId: row.id, side: body.data.side, touchMarket: r.market, level: Number(r.levelE8) / E8, created: r.created, tx: r.tx };
  });

  app.post("/refunded/build", async (req, reply) => {
    const body = BuildPositionRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad request", issues: body.error.issues });
    if (geofenced(req, deps)) return reply.code(451).send({ error: "desk.sol isn't available where you are." });
    const sq = await loadQuote(deps, body.data.quoteId, "REFUNDED");
    if ("status" in sq) return reply.code(sq.status).send({ error: sq.error });
    if (!sq.touchMarket) return reply.code(409).send({ error: "Getting this trade ready. Call /refunded/prepare, then quote again." });
    const row = (await hourRow(deps, sq.hourId))!;
    const now = deps.now();
    await deps.prices.ensureFresh().catch(() => {});
    const t = hourTradability(row, "refunded", !!deps.prices.get(row.symbol)?.fresh, now);
    if (!t.tradable) return reply.code(409).send({ error: t.reason });
    const amount = BigInt(sq.amount);
    const sym = await symbolRow(deps, row.symbol);
    // S4: pay with held tokens of another symbol, sold at mark in front of the open.
    const payWith = body.data.payWith ?? null;
    let sale: Awaited<ReturnType<typeof sellToCover>> | null = null;
    if (payWith) {
      if (payWith === row.symbol) return reply.code(409).send({ error: `Pay with a different stock: ${payWith}x would fall with this trade.` });
      const paySym = await symbolRow(deps, payWith);
      if (!paySym?.active) return reply.code(404).send({ error: "no such symbol" });
      sale = await sellToCover(deps, payWith, paySym.assetClass, amount, address(body.data.user));
      if ("error" in sale) return reply.code(409).send({ error: sale.error });
    } else if ((await deps.chain.usdcBalance(body.data.user)) < amount) return reply.code(422).send({ error: "Not enough USDC in your wallet for this amount." });
    if (!sym?.hourLookupTable) return reply.code(409).send({ error: "Getting this trade ready. Try again shortly." });

    const user = createNoopSigner(address(body.data.user));
    const nonce = randomBytes(8).readBigUInt64LE() >> 1n;
    const refund = BigInt(sq.refund!);
    const built = await buildOpenRefundedTrade({
      programs: { router: deps.config.routerProgram, sim: deps.config.simProgram },
      mint: deps.config.mint,
      symbol: row.symbol,
      marketCreator: deps.config.marketCreator,
      hourBook: await hourBookAddress(deps.config.routerProgram, row.symbol, BigInt(Math.floor(row.hourStart.getTime() / 1000))),
      touchMarket: address(sq.touchMarket),
      user,
      momentId: chainMomentId(row.symbol, row.hourStart),
      nonce,
      side: sq.side,
      margin: BigInt(sq.margin!),
      leverageBps: sq.leverageBps!,
      premium: BigInt(sq.refundCost!),
      minYesOut: (refund * (BPS - BigInt(PROTECTION_DEFAULTS.slippageBps))) / BPS,
      maxLoss: amount,
      windowClose: BigInt(Math.floor(row.endTs.getTime() / 1000) - HOUR_DEFAULTS.refundCloseLeadS),
    });
    let tx: string;
    let preTx: string | undefined;
    if (sale && !("error" in sale)) {
      const payPost = await pricePostIx(deps, payWith!);
      const saleIxs = payPost ? [payPost, sale.ix] : [sale.ix];
      tx = await userTx(deps, row.symbol, user, [...saleIxs, ...built.instructions], sym.hourLookupTable);
      // Too big for one transaction: the sale goes first, on its own.
      if (Buffer.from(tx, "base64").length > 1232) {
        preTx = await userTx(deps, payWith!, user, [sale.ix], null);
        tx = await userTx(deps, row.symbol, user, built.instructions, sym.hourLookupTable);
      }
    } else tx = await userTx(deps, row.symbol, user, built.instructions, sym.hourLookupTable);
    await deps.db
      .insert(hourPositions)
      .values({
        id: sq.id,
        kind: "REFUNDED",
        userPubkey: body.data.user,
        hourId: row.id,
        side: sq.side,
        amount,
        nonce,
        pda: built.trade,
        perpPosition: built.position,
        // S3: which holder vault backs this refund (null = the desk's LP key).
        quote: { ...sq, refundBackedBy: await deps.redis.get(`touch:vault:${sq.touchMarket}`) },
        state: "QUOTED",
      })
      .onConflictDoNothing();
    await deps.redis.del(hourQuoteKey(sq.id));
    const paidWith = sale && !("error" in sale) ? { symbol: payWith!, tokens: sale.tokens.toString(), usdc: sale.usdc.toString(), haircutBps: sale.haircutBps } : undefined;
    return { positionId: sq.id, tx, preTx, paidWith };
  });

  // ── positions ──
  app.post<{ Params: { id: string } }>("/positions/:id/submitted", async (req, reply) => {
    const body = SubmittedRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad request" });
    const [p] = await deps.db.select().from(hourPositions).where(eq(hourPositions.id, req.params.id));
    if (!p) return reply.code(404).send({ error: "no such position" });
    let sig;
    try {
      sig = toSignature(body.data.signature);
    } catch {
      return reply.code(400).send({ error: "bad signature" });
    }
    const row = (await hourRow(deps, p.hourId))!;
    if (p.state === "QUOTED") await deps.db.update(hourPositions).set({ state: "SIGNED", openTx: sig }).where(eq(hourPositions.id, p.id));
    const st = (await deps.chain.rpc.getSignatureStatuses([sig]).send()).value[0];
    if (st?.err) {
      // A failed open is atomic: nothing left the wallet beyond the network fee.
      const [failed] = await deps.db.update(hourPositions).set({ state: "FAILED" }).where(eq(hourPositions.id, p.id)).returning();
      return positionView(failed!, row);
    }
    const [cur] = await deps.db.select().from(hourPositions).where(eq(hourPositions.id, p.id));
    return positionView(await reconcilePosition(deps, cur!, row).catch(() => cur!), row);
  });

  app.get("/positions", async (req, reply) => {
    const user = (req.query as { user?: string }).user;
    if (!user) return reply.code(400).send({ error: "user is required" });
    const rows = await deps.db
      .select({ p: hourPositions, h: hours })
      .from(hourPositions)
      .innerJoin(hours, eq(hours.id, hourPositions.hourId))
      .where(eq(hourPositions.userPubkey, user))
      .orderBy(desc(hourPositions.createdAt))
      .limit(100);
    const out = await Promise.all(
      rows.filter((r) => r.p.state !== "QUOTED").map(async (r) => positionView(await reconcilePosition(deps, r.p, r.h).catch(() => r.p), r.h)),
    );
    return { positions: out };
  });

  app.get<{ Params: { id: string } }>("/positions/:id", async (req, reply) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return reply.code(404).send({ error: "no such position" });
    const [r] = await deps.db
      .select({ p: hourPositions, h: hours })
      .from(hourPositions)
      .innerJoin(hours, eq(hours.id, hourPositions.hourId))
      .where(eq(hourPositions.id, req.params.id));
    if (!r || r.p.state === "QUOTED") return reply.code(404).send({ error: "no such position" });
    return positionView(await reconcilePosition(deps, r.p, r.h).catch(() => r.p), r.h);
  });

  /** Close a refunded trade before its window ends (PRD V8.4). The refund still pays if its level was touched. */
  app.post<{ Params: { id: string } }>("/positions/:id/close", async (req, reply) => {
    const body = CloseRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad request" });
    const [r] = await deps.db
      .select({ p: hourPositions, h: hours })
      .from(hourPositions)
      .innerJoin(hours, eq(hours.id, hourPositions.hourId))
      .where(eq(hourPositions.id, req.params.id));
    if (!r || r.p.userPubkey !== body.data.user || r.p.kind !== "REFUNDED") return reply.code(404).send({ error: "no such position" });
    const t = await deps.chain.eventTrade(r.p.pda);
    if (!t || t.state !== router.TradeState.Open) return reply.code(409).send({ error: "This trade is already closed." });
    const owner = address(body.data.user);
    const user = createNoopSigner(owner);
    const m = await momentAccounts({
      programs: { router: deps.config.routerProgram, sim: deps.config.simProgram },
      mint: deps.config.mint,
      symbol: r.h.symbol,
      pmMarket: t.pmMarket,
      marketCreator: deps.config.marketCreator,
    });
    const ix = await router.getCloseEventTradeInstructionAsync(
      {
        caller: user,
        trade: address(r.p.pda),
        user: owner,
        userUsdc: await associatedTokenAddress(owner, deps.config.mint),
        mint: deps.config.mint,
        simProgram: deps.config.simProgram,
        simConfig: m.simConfig,
        simMarket: t.simMarket,
        simPosition: t.perpPosition,
        simVault: m.simVault,
      },
      { programAddress: deps.config.routerProgram },
    );
    const sym = await symbolRow(deps, r.h.symbol);
    return { tx: await userTx(deps, r.h.symbol, user, [ix], sym?.hourLookupTable ?? null) };
  });

  app.get("/vault", async (_req, reply) => {
    const raw = await deps.redis.get(INVARIANT_KEY);
    const r = raw ? (JSON.parse(raw) as { hours?: { checkedAt: string; vault: object } }) : null;
    if (!r?.hours) return reply.code(503).send({ error: "no report yet" });
    return { checkedAt: r.hours.checkedAt, ...r.hours.vault };
  });
}

async function loadQuote(deps: Deps, id: string, kind: StoredHourQuote["kind"]): Promise<StoredHourQuote | { status: number; error: string }> {
  const raw = await deps.redis.get(hourQuoteKey(id));
  if (!raw) return { status: 404, error: "Quote not found. Get a new one." };
  const sq = JSON.parse(raw) as StoredHourQuote;
  if (sq.kind !== kind) return { status: 404, error: "Quote not found. Get a new one." };
  if (new Date(sq.expiresAt) < deps.now()) return { status: 410, error: "Quote expired. Get a new one." };
  return sq;
}

/** User-paid v0 tx: [oracle price post] + instructions, compressed with the symbol table; only the oracle pre-signs. */
export async function userTx(deps: Deps, symbol: string, user: ReturnType<typeof createNoopSigner>, ixs: Instruction[], table: string | null): Promise<string> {
  const pricePost = await pricePostIx(deps, symbol);
  const { value: blockhash } = await deps.chain.rpc.getLatestBlockhash().send();
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (x) => setTransactionMessageFeePayerSigner(user, x),
    (x) => setTransactionMessageLifetimeUsingBlockhash(blockhash, x),
    (x) => appendTransactionMessageInstructions(pricePost ? [pricePost, ...ixs] : ixs, x),
  );
  const addresses = table
    ? await symbolLookupTableAddresses({
        programs: { router: deps.config.routerProgram, sim: deps.config.simProgram },
        mint: deps.config.mint,
        symbol,
        marketCreator: deps.config.marketCreator,
      })
    : [];
  const compressed = table ? compressTransactionMessageUsingAddressLookupTables(msg, { [address(table)]: addresses }) : msg;
  return getBase64EncodedWireTransaction(pricePost ? await partiallySignTransactionMessageWithSigners(compressed) : compileTransaction(compressed));
}
