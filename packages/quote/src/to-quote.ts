import { Quote, QUOTE_DEFAULTS } from "@desk/shared";
import type { CoreQuote } from "./engine.js";

const PRICE_SCALE = 1e8;

/** Wrap a CoreQuote into the API `Quote` shape (validated by the shared zod schema). */
export function toQuote(
  core: CoreQuote,
  meta: { id: string; momentId: string; now: Date; ttlS?: number; tradable?: boolean; reason?: string | null; indicative?: boolean },
): Quote {
  const ttl = meta.ttlS ?? QUOTE_DEFAULTS.quoteTtlS;
  return Quote.parse({
    id: meta.id,
    momentId: meta.momentId,
    side: core.side,
    maxLoss: core.maxLoss.toString(),
    margin: core.margin.toString(),
    premium: core.premium.toString(),
    feesEst: core.feesEst.toString(),
    leverage: Number(core.leverageBps) / 10_000,
    notional: core.notional.toString(),
    yesOut: core.yesOut.toString(),
    upsideEst: core.upsideEst.toString(),
    liqPrice: Math.max(Number(core.liqPrice) / PRICE_SCALE, 1e-8),
    markPrice: Number(core.markPrice) / PRICE_SCALE,
    expiresAt: new Date(meta.now.getTime() + ttl * 1000).toISOString(),
    tradable: meta.tradable ?? false,
    reason: meta.reason ?? null,
    indicative: meta.indicative ?? false,
  });
}
