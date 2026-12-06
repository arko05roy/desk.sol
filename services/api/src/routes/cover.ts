/**
 * v4 cover: protect a position that is already open (PRD v4 "protect any position").
 *
 *   POST /cover/quote    { tradeId }         → premium for a refund of 60% of margin in the
 *                                              current refund window, or why it can't be covered
 *   POST /cover/build    { quoteId, user }   → unsigned protect_position tx
 *   GET  /cover?user=                        → the user's covers (read from chain)
 *   GET  /cover/phoenix?wallet=              → a wallet's real Phoenix mainnet positions,
 *                                              read-only ("protecting these goes live with
 *                                              mainnet routing")
 */
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { address, createNoopSigner, getBase58Decoder, getBase64Encoder, type Base58EncodedBytes } from "@solana/kit";
import { eq, perpTrades, symbols } from "@desk/db";
import { buildProtectPosition, hourBookAddress, pmMarketAccounts, router } from "@desk/sdk";
import { liquidationClearsLevel, simLiqPrice } from "@desk/quote";
import { HOUR_DEFAULTS, PHOENIX_API_URL, PROTECTION_DEFAULTS, REFUND_DEFAULTS } from "@desk/shared";
import { quoteSwap } from "@desk/venues";
import type { Deps } from "../deps.js";
import { ensureRefundWindow, hourBook, prepareTouch, touchFor, userTx } from "./hours.js";

const BPS = 10_000n;
const E8 = 1e8;
const coverQuoteKey = (id: string) => `cquote:${id}`;

interface StoredCover {
  id: string;
  tradeId: string;
  user: string;
  symbol: string;
  side: "UP" | "DOWN";
  position: string;
  hourId: string;
  hourStartS: number;
  touchMarket: string;
  premium: string;
  refund: string;
}

export async function coverRoutes(app: FastifyInstance, deps: Deps) {
  app.post("/cover/quote", async (req, reply) => {
    const tradeId = (req.body as { tradeId?: string } | undefined)?.tradeId;
    if (!tradeId) return reply.code(400).send({ error: "tradeId is required" });
    const t = (await deps.db.select().from(perpTrades).where(eq(perpTrades.id, tradeId)))[0];
    if (!t) return reply.code(404).send({ error: "no such trade" });
    if (t.state !== "LIVE" || !t.entryPriceE8) return reply.code(409).send({ error: "Only open positions can be protected." });
    const sym = (await deps.db.select().from(symbols).where(eq(symbols.symbol, t.symbol)))[0];
    if (!sym) return reply.code(404).send({ error: "no such symbol" });

    let row, touch;
    try {
      row = await ensureRefundWindow(deps, t.symbol);
      touch = touchFor(t.side, await hourBook(deps, row));
      if (!touch) {
        const p = await prepareTouch(deps, row, t.side);
        touch = { market: p.market, levelE8: p.levelE8 };
      }
    } catch (e) {
      return reply.code(409).send({ error: (e as Error).message || "No refund window open right now." });
    }
    const mm = BigInt(sym.mmBps);
    const level = BigInt(touch.levelE8);
    const liq = simLiqPrice(t.side, t.margin, t.notional, mm, t.entryPriceE8);
    const base = { tradeId, symbol: t.symbol, side: t.side, liqPrice: Number(liq) / E8, level: Number(level) / E8, windowEnd: row.endTs.toISOString() };
    if (!liquidationClearsLevel(t.side, t.margin, t.notional, mm, t.entryPriceE8, level))
      return { ...base, protectable: false, reason: "Your liquidation price is inside this window's refund level. Positions at about 5x or lower qualify." };

    // Smallest premium whose YES tokens cover the refund (60% of margin).
    const account = await deps.chain.pmMarket(touch.market);
    if (!account) return reply.code(409).send({ error: "Getting cover ready. Try again shortly." });
    const nowS = Math.floor(deps.now().getTime() / 1000);
    const refund = (t.margin * BigInt(REFUND_DEFAULTS.refundShareBps)) / BPS;
    const out = (p: bigint) => BigInt(quoteSwap(account, "usdcToYes", Number(p), nowS).out);
    let lo = 1n;
    let hi = refund;
    if (out(hi) < refund) return { ...base, protectable: false, reason: "Cover is priced above the refund in this window. Try the next one." };
    while (lo < hi) {
      const mid = (lo + hi) / 2n;
      if (out(mid) >= refund) hi = mid;
      else lo = mid + 1n;
    }
    const id = randomUUID();
    const stored: StoredCover = {
      id,
      tradeId,
      user: t.userPubkey,
      symbol: t.symbol,
      side: t.side,
      position: t.position,
      hourId: row.id,
      hourStartS: Math.floor(row.hourStart.getTime() / 1000),
      touchMarket: touch.market,
      premium: lo.toString(),
      refund: refund.toString(),
    };
    await deps.redis.set(coverQuoteKey(id), JSON.stringify(stored), "EX", 120);
    return { ...base, protectable: true, quoteId: id, premium: lo.toString(), refund: refund.toString() };
  });

  app.post("/cover/build", async (req, reply) => {
    const b = req.body as { quoteId?: string; user?: string } | undefined;
    if (!b?.quoteId || !b.user) return reply.code(400).send({ error: "quoteId and user are required" });
    const raw = await deps.redis.get(coverQuoteKey(b.quoteId));
    if (!raw) return reply.code(410).send({ error: "Quote expired. Quote again." });
    const q = JSON.parse(raw) as StoredCover;
    if (q.user !== b.user) return reply.code(403).send({ error: "This position isn't yours." });
    const sym = (await deps.db.select().from(symbols).where(eq(symbols.symbol, q.symbol)))[0];
    const r = deps.config.routerProgram;
    const user = createNoopSigner(address(b.user));
    const markets = await deps.chain.simMarkets();
    const simMarket = markets.find((m) => m.symbol === q.symbol)?.address;
    if (!simMarket) return reply.code(409).send({ error: "Market not found." });
    const touch = await pmMarketAccounts({ mint: deps.config.mint, market: address(q.touchMarket), marketCreator: deps.config.marketCreator });
    const refund = BigInt(q.refund);
    const built = await buildProtectPosition({
      programs: { router: r, sim: deps.config.simProgram },
      mint: deps.config.mint,
      hourBook: await hourBookAddress(r, q.symbol, BigInt(q.hourStartS)),
      simMarket: address(simMarket.toString()),
      simPosition: address(q.position),
      touch,
      user,
      premium: BigInt(q.premium),
      minYesOut: (refund * (BPS - BigInt(PROTECTION_DEFAULTS.slippageBps))) / BPS,
    });
    const tx = await userTx(deps, q.symbol, user, built.instructions, sym?.hourLookupTable ?? null);
    await deps.redis.del(coverQuoteKey(q.id));
    return { cover: built.cover, tx, closeBy: HOUR_DEFAULTS.refundCloseLeadS };
  });

  app.get("/cover", async (req, reply) => {
    const user = (req.query as { user?: string }).user;
    if (!user) return reply.code(400).send({ error: "user is required" });
    const accounts = await deps.chain.rpc
      .getProgramAccounts(deps.config.routerProgram, {
        encoding: "base64",
        filters: [
          { memcmp: { offset: 0n, bytes: getBase58Decoder().decode(router.COVER_DISCRIMINATOR as Uint8Array) as Base58EncodedBytes, encoding: "base58" } },
          { memcmp: { offset: 8n, bytes: user as Base58EncodedBytes, encoding: "base58" } },
        ],
      })
      .send();
    const b64 = getBase64Encoder();
    const covers = accounts.map((a) => {
      const c = router.getCoverDecoder().decode(b64.encode((a.account.data as unknown as [string, string])[0]));
      return {
        cover: a.pubkey,
        position: c.position,
        side: c.side === router.Side.Up ? "UP" : "DOWN",
        level: Number(c.levelE8) / E8,
        liqPrice: Number(c.liqPriceE8) / E8,
        premium: c.premium.toString(),
        refund: c.yesAmount.toString(),
        payout: c.payout.toString(),
        state: c.state === router.CoverState.Open ? "OPEN" : "PAID",
        openedAt: new Date(Number(c.openedAt) * 1000).toISOString(),
      };
    });
    return { covers };
  });

  app.get("/cover/phoenix", async (req, reply) => {
    const wallet = (req.query as { wallet?: string }).wallet;
    if (!wallet || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) return reply.code(400).send({ error: "wallet is required" });
    const res = await fetch(`${PHOENIX_API_URL}/v1/trader/state/${wallet}`).catch(() => null);
    if (!res?.ok) return reply.code(res?.status === 404 ? 404 : 502).send({ error: res?.status === 404 ? "No Phoenix account for this wallet." : "Phoenix is not responding." });
    type Sub = { positions?: { symbol: string; basePositionLots: string; entryPriceUsd: string }[]; margin?: { positions?: Record<string, { liquidationPrice?: string; positionValue?: string }> } };
    const j = (await res.json()) as { snapshot?: { subaccounts?: Sub[] } };
    const positions = (j.snapshot?.subaccounts ?? []).flatMap((s) =>
      (s.positions ?? [])
        .filter((p) => Number(p.basePositionLots) !== 0)
        .map((p) => {
          const m = s.margin?.positions?.[p.symbol];
          const liq = Number(m?.liquidationPrice ?? -1);
          return {
            symbol: p.symbol,
            side: Number(p.basePositionLots) > 0 ? "UP" : "DOWN",
            entryPrice: Number(p.entryPriceUsd),
            liqPrice: liq > 0 ? liq : null,
            value: m?.positionValue ? Number(m.positionValue) : null,
            protectable: false,
            reason: "Protecting Phoenix mainnet positions goes live with mainnet routing.",
          };
        }),
    );
    return { wallet, positions };
  });
}
