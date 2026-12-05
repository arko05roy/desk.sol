/**
 * Trade tab (PRD V8.3): plain perps on every sim market. The user owns the sim position and
 * signs open and close; the server only pre-signs the oracle's price post (as in v1). The
 * perp-liquidator worker liquidates positions recorded here. Refunded trades from the same
 * tab use /refunded/window, then the /refunded/* routes.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { address, createNoopSigner, signature as toSignature, type Address } from "@solana/kit";
import { and, desc, eq, perpTrades, symbols } from "@desk/db";
import { associatedTokenAddress, sim } from "@desk/sdk";
import {
  CloseRequest,
  PerpBuildRequest,
  PerpQuoteRequest,
  SubmittedRequest,
  USDC_UNIT,
  type AssetClass,
  type PerpMarket,
  type PerpQuote,
  type PerpTradeState,
  type PerpTradeView,
} from "@desk/shared";
import { simMath } from "@desk/venues";
import type { Deps } from "../deps.js";
import { countryOf } from "./trades.js";
import { userTx } from "./hours.js";

type PerpRow = typeof perpTrades.$inferSelect;

const E8 = 1e8;
/** Same caps as the other products while on devnet. */
const MIN_MARGIN_USD = 1;
const MAX_MARGIN_USD = 1_000;
const usd = (n: number) => BigInt(Math.round(n * 1e6)) * (USDC_UNIT / 1_000_000n);

const ata = (owner: Address, mint: Address) => associatedTokenAddress(owner, mint);

/** Numbers for a new position, exactly as the sim computes them; `reason` set when it would fail. */
async function quote(deps: Deps, q: PerpQuoteRequest): Promise<PerpQuote | { status: number; error: string }> {
  const m = (await deps.chain.simMarkets()).find((x) => x.symbol === q.symbol);
  const [row] = await deps.db.select().from(symbols).where(eq(symbols.symbol, q.symbol));
  if (!m || !row) return { status: 404, error: "no such symbol" };
  if (q.marginUsd < MIN_MARGIN_USD || q.marginUsd > MAX_MARGIN_USD) {
    return { status: 422, error: `Amount must be between $${MIN_MARGIN_USD} and $${MAX_MARGIN_USD}.` };
  }
  const maxLev = m.maxLeverageBps / 10_000;
  const leverageBps = Math.round(q.leverage * 10_000);
  if (leverageBps < 10_000 || leverageBps > m.maxLeverageBps) return { status: 422, error: `Leverage must be between 1x and ${maxLev}x for ${q.symbol}.` };
  await deps.prices.ensureFresh().catch(() => {});
  const p = deps.prices.get(q.symbol);
  const mark = p?.priceE8 ?? 0n;
  const margin = usd(q.marginUsd);
  const notional = simMath.notional(margin, BigInt(leverageBps));
  const openFee = simMath.bpsOfCeil(notional, BigInt(m.takerFeeBps));
  const maxProfit = simMath.bpsOfCeil(notional, BigInt(m.maxProfitBps));
  const liq = mark > 0n ? simMath.liqPrice(q.side, margin, notional, BigInt(m.mmBps), mark) : 0n;
  let reason: string | null = null;
  if (!m.active || !row.active) reason = `${q.symbol} isn't trading right now.`;
  else if (!p?.fresh || mark <= 0n) reason = "Prices are paused. Try again shortly.";
  else if ((await deps.chain.simVaultFree()) < maxProfit) reason = "This size is too large for the desk right now. Try a smaller amount.";
  return {
    symbol: q.symbol,
    side: q.side,
    margin: margin.toString(),
    leverage: leverageBps / 10_000,
    notional: notional.toString(),
    openFee: openFee.toString(),
    debit: (margin + openFee).toString(),
    markPrice: Number(mark) / E8,
    liqPrice: Number(liq) / E8,
    maxProfit: maxProfit.toString(),
    tradable: reason === null,
    reason,
  };
}

/** USDC the owner received in a landed transaction (the close payout). */
async function usdcReceived(deps: Deps, sig: string, owner: string): Promise<bigint | null> {
  for (let i = 0; i < 10; i++) {
    const tx = await deps.chain.rpc
      .getTransaction(toSignature(sig), { maxSupportedTransactionVersion: 0, encoding: "json", commitment: "confirmed" })
      .send()
      .catch(() => null);
    if (tx?.meta) {
      if (tx.meta.err) return null;
      const sum = (bs: readonly { owner?: string; mint: string; uiTokenAmount: { amount: string } }[] | null | undefined) =>
        (bs ?? []).filter((b) => b.owner === owner && b.mint === deps.config.mint).reduce((a, b) => a + BigInt(b.uiTokenAmount.amount), 0n);
      return sum(tx.meta.postTokenBalances) - sum(tx.meta.preTokenBalances);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}

/** Pull chain truth into the row: open landed → LIVE (with entry), position gone → CLOSED. */
async function reconcile(deps: Deps, t: PerpRow): Promise<PerpRow> {
  if (t.state !== "SIGNED" && t.state !== "LIVE") return t;
  const pos = await deps.chain.simPosition(t.position).catch(() => undefined);
  if (pos === undefined) return t;
  let patch: Partial<PerpRow> | null = null;
  if (pos && t.state === "SIGNED") patch = { state: "LIVE", entryPriceE8: pos.entryPriceE8, notional: pos.notional };
  if (!pos && t.state === "LIVE") patch = { state: "CLOSED", closedAt: new Date() };
  if (!pos && t.state === "SIGNED" && t.openTx) {
    const st = (await deps.chain.rpc.getSignatureStatuses([toSignature(t.openTx)]).send()).value[0];
    if (st?.err || deps.now().getTime() - t.createdAt.getTime() > 120_000) patch = { state: "FAILED" };
  }
  if (!patch) return t;
  const [u] = await deps.db.update(perpTrades).set(patch).where(eq(perpTrades.id, t.id)).returning();
  return u ?? t;
}

function view(deps: Deps, t: PerpRow, mmBps: number | null): PerpTradeView {
  const mark = deps.prices.get(t.symbol)?.priceE8 ?? null;
  const entry = t.entryPriceE8;
  const live = t.state === "LIVE" && entry && mark;
  const pnl = live ? simMath.pnl(t.side, t.notional, entry, mark) : t.pnl;
  const liq = entry && mmBps !== null ? simMath.liqPrice(t.side, t.margin, t.notional, BigInt(mmBps), entry) : null;
  return {
    id: t.id,
    user: t.userPubkey,
    symbol: t.symbol,
    side: t.side,
    margin: t.margin.toString(),
    leverage: t.leverageBps / 10_000,
    notional: t.notional.toString(),
    position: t.position,
    state: t.state as PerpTradeState,
    entryPrice: entry ? Number(entry) / E8 : null,
    markPrice: mark ? Number(mark) / E8 : null,
    liqPrice: liq !== null ? Number(liq) / E8 : null,
    pnl: pnl?.toString() ?? null,
    payout: t.payout?.toString() ?? null,
    openTx: t.openTx,
    closeTx: t.closeTx,
    createdAt: t.createdAt.toISOString(),
    closedAt: t.closedAt?.toISOString() ?? null,
  };
}

export async function perpsRoutes(app: FastifyInstance, deps: Deps) {
  app.get("/perps/markets", async () => {
    await deps.prices.ensureFresh().catch(() => {});
    const [ms, rows, free] = await Promise.all([deps.chain.simMarkets(), deps.db.select().from(symbols), deps.chain.simVaultFree()]);
    const cls = new Map(rows.map((r) => [r.symbol, r]));
    const markets: PerpMarket[] = ms
      .filter((m) => cls.has(m.symbol))
      .map((m) => {
        const p = deps.prices.get(m.symbol);
        return {
          symbol: m.symbol,
          assetClass: cls.get(m.symbol)!.assetClass as AssetClass,
          price: p ? Number(p.priceE8) / E8 : null,
          fresh: !!p?.fresh,
          maxLeverage: m.maxLeverageBps / 10_000,
          mmBps: m.mmBps,
          takerFeeBps: m.takerFeeBps,
          maxProfitBps: m.maxProfitBps,
          active: m.active && cls.get(m.symbol)!.active,
        };
      })
      .sort((a, b) => a.symbol.localeCompare(b.symbol));
    return { markets, vaultFree: free.toString() };
  });

  app.post("/perps/quote", async (req, reply) => {
    const body = PerpQuoteRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad request", issues: body.error.issues });
    const q = await quote(deps, body.data);
    if ("status" in q) return reply.code(q.status).send({ error: q.error });
    return q;
  });

  app.post("/perps/build", async (req, reply) => {
    const body = PerpBuildRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad request", issues: body.error.issues });
    const country = countryOf(req);
    if ((country && deps.config.blockedCountries.has(country)) || (!country && process.env.GEOFENCE_STRICT === "1")) {
      return reply.code(451).send({ error: "desk.sol isn't available where you are." });
    }
    const q = await quote(deps, body.data);
    if ("status" in q) return reply.code(q.status).send({ error: q.error });
    if (!q.tradable) return reply.code(409).send({ error: q.reason });
    if ((await deps.chain.usdcBalance(body.data.user)) < BigInt(q.debit)) return reply.code(422).send({ error: "Not enough USDC in your wallet for this amount." });

    const owner = address(body.data.user);
    const user = createNoopSigner(owner);
    const nonce = randomBytes(8).readBigUInt64LE() >> 1n;
    const programAddress = deps.config.simProgram;
    const [position] = await sim.findPositionPda({ owner, nonce }, { programAddress });
    const [vault] = await sim.findVaultPda({ programAddress });
    const market = (await deps.chain.simMarkets()).find((m) => m.symbol === q.symbol)!;
    const ix = await sim.getOpenIsolatedInstructionAsync(
      {
        payer: user,
        owner: user,
        market: address(market.address.toBase58()),
        position,
        ownerToken: await ata(owner, deps.config.mint),
        vault,
        mint: deps.config.mint,
        nonce,
        side: q.side === "UP" ? sim.Side.Up : sim.Side.Down,
        margin: BigInt(q.margin),
        leverageBps: Math.round(q.leverage * 10_000),
        // No delegate: only the owner can close; liquidation is permissionless.
        delegate: owner,
      },
      { programAddress },
    );
    const tx = await userTx(deps, q.symbol, user, [ix], null);
    const id = randomUUID();
    await deps.db.insert(perpTrades).values({
      id,
      userPubkey: body.data.user,
      symbol: q.symbol,
      side: q.side,
      nonce,
      position,
      margin: BigInt(q.margin),
      leverageBps: Math.round(q.leverage * 10_000),
      notional: BigInt(q.notional),
      state: "QUOTED",
    });
    return { tradeId: id, tx };
  });

  app.post<{ Params: { id: string } }>("/perps/:id/submitted", async (req, reply) => {
    const body = SubmittedRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad request" });
    const [t] = await deps.db.select().from(perpTrades).where(eq(perpTrades.id, req.params.id));
    if (!t) return reply.code(404).send({ error: "no such trade" });
    try {
      toSignature(body.data.signature);
    } catch {
      return reply.code(400).send({ error: "bad signature" });
    }
    const cur = t.state === "QUOTED" ? (await deps.db.update(perpTrades).set({ state: "SIGNED", openTx: body.data.signature }).where(eq(perpTrades.id, t.id)).returning())[0]! : t;
    const mm = (await deps.chain.simMarkets()).find((m) => m.symbol === t.symbol)?.mmBps ?? null;
    return view(deps, await reconcile(deps, cur).catch(() => cur), mm);
  });

  app.post<{ Params: { id: string } }>("/perps/:id/close", async (req, reply) => {
    const body = CloseRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad request" });
    const [t0] = await deps.db.select().from(perpTrades).where(eq(perpTrades.id, req.params.id));
    if (!t0 || t0.userPubkey !== body.data.user) return reply.code(404).send({ error: "no such trade" });
    const t = await reconcile(deps, t0).catch(() => t0);
    if (t.state !== "LIVE") return reply.code(409).send({ error: "This position isn't open." });
    const pos = await deps.chain.simPosition(t.position);
    if (!pos) return reply.code(409).send({ error: "This position isn't open." });
    const owner = address(body.data.user);
    const user = createNoopSigner(owner);
    const programAddress = deps.config.simProgram;
    const [vault] = await sim.findVaultPda({ programAddress });
    const ix = await sim.getCloseInstructionAsync(
      {
        signer: user,
        market: address(pos.market.toBase58()),
        position: address(t.position),
        owner,
        ownerToken: await ata(owner, deps.config.mint),
        vault,
        mint: deps.config.mint,
      },
      { programAddress },
    );
    return { tx: await userTx(deps, t.symbol, user, [ix], null) };
  });

  app.post<{ Params: { id: string } }>("/perps/:id/closed", async (req, reply) => {
    const body = SubmittedRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad request" });
    const [t] = await deps.db.select().from(perpTrades).where(eq(perpTrades.id, req.params.id));
    if (!t) return reply.code(404).send({ error: "no such trade" });
    const got = await usdcReceived(deps, body.data.signature, t.userPubkey);
    const mm = (await deps.chain.simMarkets()).find((m) => m.symbol === t.symbol)?.mmBps ?? null;
    if (got === null) return view(deps, await reconcile(deps, t).catch(() => t), mm);
    const [u] = await deps.db
      .update(perpTrades)
      .set({ state: "CLOSED", closeTx: body.data.signature, payout: got, pnl: got - t.margin, closedAt: new Date() })
      .where(and(eq(perpTrades.id, t.id), eq(perpTrades.state, "LIVE")))
      .returning();
    return view(deps, u ?? t, mm);
  });

  app.get("/perps/positions", async (req, reply) => {
    const user = (req.query as { user?: string }).user;
    if (!user) return reply.code(400).send({ error: "user is required" });
    await deps.prices.ensureFresh().catch(() => {});
    const rows = await deps.db.select().from(perpTrades).where(eq(perpTrades.userPubkey, user)).orderBy(desc(perpTrades.createdAt)).limit(100);
    const mm = new Map((await deps.chain.simMarkets()).map((m) => [m.symbol, m.mmBps]));
    const out = await Promise.all(
      rows.filter((r) => r.state !== "QUOTED").map(async (r) => view(deps, await reconcile(deps, r).catch(() => r), mm.get(r.symbol) ?? null)),
    );
    return { trades: out };
  });
}
