import { randomUUID } from "node:crypto";
import { and, eq } from "@desk/db";
import type { FastifyInstance } from "fastify";
import { moments, protectionMarkets, symbols } from "@desk/db";
import { computeQuote, QuoteError, toQuote } from "@desk/quote";
import { CAPS, PMAMM_FEE_BPS, PROTECTION_DEFAULTS, protectionFor, QUOTE_DEFAULTS, QuoteRequest, usdToBase, type Quote } from "@desk/shared";
import { quoteSwap } from "@desk/venues";
import type { Deps } from "../deps.js";
import { tradability } from "../tradability.js";

/** What /trades/build needs from a quote, kept in Redis for its lifetime. */
export interface StoredQuote {
  quote: Quote;
  symbol: string;
  leverageBps: number;
  pmMarket: string | null;
}

export const quoteKey = (id: string) => `quote:${id}`;
const BPS = 10_000n;

/** Planned-market YES price for previews before market-creator has run. */
function indicativeYes(usdcIn: bigint) {
  const feeUsdc = (usdcIn * BigInt(PMAMM_FEE_BPS)) / BPS;
  return { yesOut: ((usdcIn - feeUsdc) * BPS) / BigInt(PROTECTION_DEFAULTS.initialPriceBps), feeUsdc };
}

export async function quoteRoutes(app: FastifyInstance, deps: Deps) {
  app.post("/quote", async (req, reply) => {
    const body = QuoteRequest.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "bad request", issues: body.error.issues });
    const { momentId, side, maxLossUsd } = body.data;
    if (maxLossUsd < CAPS.minMaxLossUsd || maxLossUsd > CAPS.maxLossPerTradeUsd) {
      return reply.code(422).send({ error: `Max loss must be between $${CAPS.minMaxLossUsd} and $${CAPS.maxLossPerTradeUsd}.` });
    }

    const [r] = await deps.db
      .select({ m: moments, s: symbols })
      .from(moments)
      .innerJoin(symbols, eq(symbols.symbol, moments.ticker))
      .where(eq(moments.id, momentId));
    if (!r) return reply.code(404).send({ error: "no such moment" });
    if (r.m.expectedMoveBps === null) return reply.code(422).send({ error: "Not enough history to price this one." });
    await deps.prices.ensureFresh();
    const price = deps.prices.get(r.m.ticker);
    if (!price || price.priceE8 <= 0n) return reply.code(503).send({ error: "Prices are paused. Try again shortly." });

    const [pm] = await deps.db
      .select()
      .from(protectionMarkets)
      .where(and(eq(protectionMarkets.momentId, momentId), eq(protectionMarkets.direction, protectionFor(side))));
    const account = pm ? await deps.chain.pmMarket(pm.pmMarket) : null;
    const now = deps.now();
    const quoteYes = account
      ? (usdcIn: bigint) => {
          const q = quoteSwap(account, "usdcToYes", Number(usdcIn), Math.floor(now.getTime() / 1000));
          return { yesOut: BigInt(q.out), feeUsdc: BigInt(q.fee) };
        }
      : indicativeYes;

    let core;
    try {
      core = computeQuote({
        maxLoss: usdToBase(maxLossUsd),
        side,
        expectedMoveBps: r.m.expectedMoveBps,
        markPrice: price.priceE8,
        maxLeverageBps: r.s.maxLeverageBps,
        mmBps: r.s.mmBps,
        takerFeeBps: r.s.takerFeeBps,
        quoteYes,
      });
    } catch (e) {
      if (e instanceof QuoteError) return reply.code(422).send({ error: e.message, code: e.code });
      if (e instanceof Error && /resolved or expired/.test(e.message)) return reply.code(422).send({ error: "Trading is closed for this moment." });
      throw e;
    }

    const t = tradability(r.m, pm, price.fresh, now);
    const quote = toQuote(core, { id: randomUUID(), momentId, now, tradable: t.tradable, reason: t.reason, indicative: !account });
    const stored: StoredQuote = { quote, symbol: r.m.ticker, leverageBps: Number(core.leverageBps), pmMarket: pm?.pmMarket ?? null };
    // A little past expiry so /trades/build can say "expired" instead of "unknown".
    await deps.redis.set(quoteKey(quote.id), JSON.stringify(stored), "EX", QUOTE_DEFAULTS.quoteTtlS + 60);
    return quote;
  });
}
