/**
 * PRD §5.4: build an unsigned open (the server never signs for the user), record the
 * signature, and report trades with the chain as the source of truth.
 */
import { randomBytes } from "node:crypto";
import { and, desc, eq } from "@desk/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createSignerFromKeyPair,
  type Instruction,
  compressTransactionMessageUsingAddressLookupTables,
  createNoopSigner,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  partiallySignTransactionMessageWithSigners,
  setTransactionMessageLifetimeUsingBlockhash,
  signature as toSignature,
} from "@solana/kit";
import { eventTrades, moments, protectionMarkets } from "@desk/db";
import { router, sim, buildOpenEventTrade, momentAccounts, momentLookupTableAddresses } from "@desk/sdk";
import { BuildTradeRequest, PROTECTION_DEFAULTS, SubmittedRequest, type TradeState, type TradeView } from "@desk/shared";
import type { Deps } from "../deps.js";
import { tradability } from "../tradability.js";
import { quoteKey, type StoredQuote } from "./quote.js";

const BPS = 10_000n;

/** Country from the edge (Vercel / Cloudflare). Unknown = allowed in dev, refused when GEOFENCE_STRICT=1. */
export function countryOf(req: FastifyRequest): string | null {
  const h = req.headers["x-vercel-ip-country"] ?? req.headers["cf-ipcountry"];
  return typeof h === "string" && h.length === 2 ? h.toUpperCase() : null;
}

/** On-chain state → API state. */
export function chainState(s: router.TradeState): TradeState {
  if (s === router.TradeState.Open) return "LIVE";
  if (s === router.TradeState.Settled) return "SETTLED";
  return "CLOSING";
}

type TradeRow = typeof eventTrades.$inferSelect;

export function tradeView(t: TradeRow): TradeView {
  return {
    id: t.id,
    user: t.userPubkey,
    momentId: t.momentId,
    side: t.side,
    maxLoss: t.maxLoss.toString(),
    margin: t.margin.toString(),
    premium: t.premium.toString(),
    notional: t.notional.toString(),
    leverage: t.leverageBps / 10_000,
    routerTradePda: t.routerTradePda,
    perpPositionRef: t.perpPositionRef,
    yesTokens: t.yesTokens?.toString() ?? null,
    debit: t.debit?.toString() ?? null,
    state: t.state,
    openTx: t.openTx,
    closeTx: t.closeTx,
    claimTx: t.claimTx,
    realizedPnl: t.realizedPnl?.toString() ?? null,
    entryPrice: null,
    createdAt: t.createdAt.toISOString(),
    settledAt: t.settledAt?.toISOString() ?? null,
  };
}

/** A single trade's view with its live entry price (lists skip the extra read). */
export async function tradeDetail(deps: Deps, t: TradeRow): Promise<TradeView> {
  const view = tradeView(t);
  if (!t.perpPositionRef || t.state === "SETTLED" || t.state === "FAILED_REFUNDED" || t.state === "QUOTED") return view;
  return { ...view, entryPrice: await deps.chain.entryPrice(t.perpPositionRef).catch(() => null) };
}

/** Pull chain truth into the row: fills, settlement, P&L. Returns the updated row. */
export async function reconcile(deps: Deps, t: TradeRow): Promise<TradeRow> {
  if (!t.routerTradePda || t.state === "SETTLED" || t.state === "FAILED_REFUNDED") return t;
  const a = await deps.chain.eventTrade(t.routerTradePda);
  if (!a) return t;
  const state = chainState(a.state);
  const settled = a.state === router.TradeState.Settled;
  const patch: Partial<TradeRow> = {
    state,
    yesTokens: a.yesAmount,
    debit: a.debit,
    perpPositionRef: a.perpPosition,
    ...(settled
      ? { realizedPnl: a.perpPayout + a.protectionPayout - a.debit, settledAt: new Date(Number(a.settledAt) * 1000) }
      : {}),
  };
  if (patch.state === t.state && patch.yesTokens === t.yesTokens && !settled) return t;
  const [row] = await deps.db.update(eventTrades).set(patch).where(eq(eventTrades.id, t.id)).returning();
  return row ?? t;
}

/**
 * The relayed Phoenix price for this symbol, posted in the same transaction as the open and
 * signed by the oracle key (serverless: no relay loop keeps it fresh). The program skips a
 * post that isn't newer than what it has, so this can't make the open fail.
 */
export async function pricePostIx(deps: Deps, symbol: string): Promise<Instruction | null> {
  const p = deps.prices.get(symbol);
  if (!p || p.override || !deps.config.oracle) return null;
  const [config] = await sim.findConfigPda({ programAddress: deps.config.simProgram });
  const ix = sim.getPostPricesInstruction(
    {
      oracleAuthority: await createSignerFromKeyPair(deps.config.oracle.keyPair),
      config,
      prices: [{ priceE8: p.priceE8, publishTs: BigInt(p.publishTs), sourceSlot: p.sourceSlot }],
    },
    { programAddress: deps.config.simProgram },
  );
  return { ...ix, accounts: [...ix.accounts, { address: address(p.market.address.toBase58()), role: AccountRole.WRITABLE }] };
}

export async function tradesRoutes(app: FastifyInstance, deps: Deps) {
  app.post("/trades/build", async (req, reply) => {
    const body = BuildTradeRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad request", issues: body.error.issues });
    const country = countryOf(req);
    if ((country && deps.config.blockedCountries.has(country)) || (!country && process.env.GEOFENCE_STRICT === "1")) {
      return reply.code(451).send({ error: "desk.sol isn't available where you are." });
    }

    const raw = await deps.redis.get(quoteKey(body.data.quoteId));
    if (!raw) return reply.code(404).send({ error: "Quote not found. Get a new one." });
    const sq = JSON.parse(raw) as StoredQuote;
    const now = deps.now();
    if (new Date(sq.quote.expiresAt) < now) return reply.code(410).send({ error: "Quote expired. Get a new one." });
    if (sq.quote.indicative || !sq.pmMarket) return reply.code(409).send({ error: "Getting this moment ready. Try again shortly." });

    const [m] = await deps.db.select().from(moments).where(eq(moments.id, sq.quote.momentId));
    const [pm] = await deps.db.select().from(protectionMarkets).where(eq(protectionMarkets.pmMarket, sq.pmMarket));
    if (!m || !pm) return reply.code(404).send({ error: "no such moment" });
    await deps.prices.ensureFresh();
    const t = tradability(m, pm, !!deps.prices.get(m.ticker)?.fresh, now);
    if (!t.tradable) return reply.code(409).send({ error: t.reason });

    const maxLoss = BigInt(sq.quote.maxLoss);
    const balance = await deps.chain.usdcBalance(body.data.user);
    if (balance < maxLoss) return reply.code(422).send({ error: "Not enough USDC in your wallet for this max loss." });

    const user = createNoopSigner(address(body.data.user));
    const accounts = await momentAccounts({
      programs: { router: deps.config.routerProgram, sim: deps.config.simProgram },
      mint: deps.config.mint,
      symbol: sq.symbol,
      pmMarket: address(pm.pmMarket),
      marketCreator: deps.config.marketCreator,
    });
    const nonce = randomBytes(8).readBigUInt64LE() >> 1n;
    const yesOut = BigInt(sq.quote.yesOut);
    const built = await buildOpenEventTrade({
      moment: accounts,
      user,
      momentId: m.id,
      nonce,
      side: sq.quote.side,
      margin: BigInt(sq.quote.margin),
      leverageBps: sq.leverageBps,
      premium: BigInt(sq.quote.premium),
      minYesOut: (yesOut * (BPS - BigInt(PROTECTION_DEFAULTS.slippageBps))) / BPS,
      maxLoss,
      windowClose: BigInt(Math.floor(m.windowCloseTs.getTime() / 1000)),
    });

    const pricePost = await pricePostIx(deps, sq.symbol);
    const { value: blockhash } = await deps.chain.rpc.getLatestBlockhash().send();
    const msg = pipe(
      createTransactionMessage({ version: 0 }),
      (x) => setTransactionMessageFeePayerSigner(user, x),
      (x) => setTransactionMessageLifetimeUsingBlockhash(blockhash, x),
      (x) => appendTransactionMessageInstructions(pricePost ? [pricePost, ...built.instructions] : built.instructions, x),
    );
    const compressed = pm.lookupTable
      ? compressTransactionMessageUsingAddressLookupTables(msg, { [address(pm.lookupTable)]: momentLookupTableAddresses(accounts) })
      : msg;
    // Only the oracle signs here (its price post). The user's slot stays empty for the wallet.
    const tx = getBase64EncodedWireTransaction(
      pricePost ? await partiallySignTransactionMessageWithSigners(compressed) : compileTransaction(compressed),
    );

    await deps.db.insert(eventTrades).values({
      id: sq.quote.id,
      userPubkey: body.data.user,
      momentId: m.id,
      side: sq.quote.side,
      nonce,
      maxLoss,
      margin: BigInt(sq.quote.margin),
      premium: BigInt(sq.quote.premium),
      notional: BigInt(sq.quote.notional),
      leverageBps: sq.leverageBps,
      routerTradePda: built.trade,
      perpPositionRef: built.position,
      state: "QUOTED",
    }).onConflictDoNothing();
    // One build per quote.
    await deps.redis.del(quoteKey(body.data.quoteId));
    return { tradeId: sq.quote.id, tx };
  });

  app.post<{ Params: { id: string } }>("/trades/:id/submitted", async (req, reply) => {
    const body = SubmittedRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad request" });
    const [t] = await deps.db.select().from(eventTrades).where(eq(eventTrades.id, req.params.id));
    if (!t) return reply.code(404).send({ error: "no such trade" });
    let sig;
    try {
      sig = toSignature(body.data.signature);
    } catch {
      return reply.code(400).send({ error: "bad signature" });
    }
    if (t.state === "QUOTED") {
      await deps.db.update(eventTrades).set({ state: "SIGNED", openTx: sig }).where(eq(eventTrades.id, t.id));
    }
    const { value } = await deps.chain.rpc.getSignatureStatuses([sig]).send();
    const st = value[0];
    if (st?.err) {
      const [row] = await deps.db.update(eventTrades).set({ state: "FAILED_REFUNDED" }).where(eq(eventTrades.id, t.id)).returning();
      // A failed open is atomic: nothing left the wallet beyond the network fee.
      return tradeView(row!);
    }
    const [row] = await deps.db.select().from(eventTrades).where(eq(eventTrades.id, t.id));
    return tradeDetail(deps, await reconcile(deps, row!));
  });

  app.get("/trades", async (req, reply) => {
    const user = (req.query as { user?: string }).user;
    if (!user) return reply.code(400).send({ error: "user is required" });
    const rows = await deps.db.select().from(eventTrades).where(eq(eventTrades.userPubkey, user)).orderBy(desc(eventTrades.createdAt)).limit(100);
    const out = await Promise.all(rows.filter((r) => r.state !== "QUOTED").map((r) => reconcile(deps, r).catch(() => r)));
    return { trades: out.map(tradeView) };
  });

  app.get<{ Params: { id: string } }>("/trades/:id", async (req, reply) => {
    const [t] = await deps.db.select().from(eventTrades).where(and(eq(eventTrades.id, req.params.id)));
    if (!t) return reply.code(404).send({ error: "no such trade" });
    return tradeDetail(deps, await reconcile(deps, t).catch(() => t));
  });
}
