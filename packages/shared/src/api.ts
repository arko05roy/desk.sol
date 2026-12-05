import { z } from "zod";
import {
  BuildTradeRequest,
  BuildTradeResponse,
  MomentId,
  MomentKind,
  MomentStatus,
  ProtectionDirection,
  Quote,
  QuoteRequest,
  ReportTiming,
  Side,
  SubmittedRequest,
  TradeState,
} from "./schemas.js";

/**
 * Wire contract of desk-api (PRD §5.4, E6). These are the exact response bodies the
 * routes return; `docs/openapi.json` is generated from them (`pnpm --filter @desk/api openapi`).
 * Money: decimal strings of base units (6 dp). `price`/`leverage`: display numbers.
 */

const isoTs = z.iso.datetime();
const baseUnits = z.string().regex(/^\d+$/);
const signedBaseUnits = z.string().regex(/^-?\d+$/);

export const ApiError = z
  .object({
    /** Plain-English, safe to show the user. */
    error: z.string(),
    code: z.string().optional(),
    issues: z.array(z.unknown()).optional(),
  })
  .meta({ id: "ApiError" });
export type ApiError = z.infer<typeof ApiError>;

export const LivePrice = z
  .object({ value: z.number(), publishTs: z.number(), fresh: z.boolean() })
  .meta({ id: "LivePrice", description: "Relayed Phoenix mark. publishTs is unix seconds." });

export const ProtectionView = z
  .object({
    direction: ProtectionDirection,
    thresholdBps: z.number().int(),
    market: z.string(),
    endTs: isoTs,
    resolution: z.enum(["YES", "NO"]).nullable(),
    resolutionTx: z.string().nullable(),
    /** Resolver evidence JSON once resolved. */
    evidence: z.unknown().nullable(),
  })
  .meta({ id: "ProtectionView" });

export const MomentView = z
  .object({
    id: MomentId,
    ticker: z.string(),
    /** Company name. */
    name: z.string(),
    kind: MomentKind,
    eventTs: isoTs,
    /** YYYY-MM-DD */
    eventDate: z.string(),
    timing: ReportTiming,
    dateConfirmed: z.boolean(),
    confirmation: z
      .object({ method: z.string().nullable(), source: z.string().nullable(), headline: z.string().nullable() })
      .nullable(),
    windowOpenTs: isoTs,
    windowCloseTs: isoTs,
    expectedMoveBps: z.number().int().nullable(),
    ruleText: z.string(),
    priceSource: z.string(),
    status: MomentStatus,
    tradable: z.boolean(),
    /** Why not tradable, in brand voice. Null when tradable. */
    reason: z.string().nullable(),
    price: LivePrice.nullable(),
    protection: z.array(ProtectionView),
  })
  .meta({ id: "MomentView" });
export type MomentView = z.infer<typeof MomentView>;

export const MomentDetail = MomentView.extend({
  /** Past earnings reactions the expected move is computed from. */
  expectedMoveEvidence: z.unknown().nullable(),
  /** Date sources (Nasdaq, Phoenix, press release). */
  sources: z.unknown().nullable(),
}).meta({ id: "MomentDetail" });
export type MomentDetail = z.infer<typeof MomentDetail>;

export const MomentList = z.object({ moments: z.array(MomentView) }).meta({ id: "MomentList" });
export type MomentList = z.infer<typeof MomentList>;

export const TradeView = z
  .object({
    id: z.uuid(),
    user: z.string(),
    momentId: MomentId,
    side: Side,
    maxLoss: baseUnits,
    margin: baseUnits,
    premium: baseUnits,
    notional: baseUnits,
    leverage: z.number(),
    routerTradePda: z.string().nullable(),
    perpPositionRef: z.string().nullable(),
    yesTokens: baseUnits.nullable(),
    /** What left the wallet at open (on-chain). */
    debit: baseUnits.nullable(),
    state: TradeState,
    openTx: z.string().nullable(),
    closeTx: z.string().nullable(),
    claimTx: z.string().nullable(),
    /** Negative is a loss. Set once SETTLED. */
    realizedPnl: signedBaseUnits.nullable(),
    /** Perp entry price, read from the open position on chain. Null once it's closed (and in lists). */
    entryPrice: z.number().nullable(),
    createdAt: isoTs,
    settledAt: isoTs.nullable(),
  })
  .meta({ id: "TradeView" });
export type TradeView = z.infer<typeof TradeView>;

export const TradeList = z.object({ trades: z.array(TradeView) }).meta({ id: "TradeList" });
export type TradeList = z.infer<typeof TradeList>;

/** WS /live messages. */
export const LiveMessage = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("prices"),
      prices: z.array(z.object({ symbol: z.string(), price: z.number(), publishTs: z.number(), fresh: z.boolean() })),
    }),
    z.object({ type: z.literal("trade"), trade: TradeView }),
  ])
  .meta({ id: "LiveMessage" });
export type LiveMessage = z.infer<typeof LiveMessage>;

const Level = z.enum(["operational", "degraded", "down"]);
export const StatusReport = z
  .object({
    status: Level,
    components: z.record(z.string(), z.object({ status: Level, detail: z.string() })),
    at: isoTs,
  })
  .meta({ id: "StatusReport" });
export type StatusReport = z.infer<typeof StatusReport>;

export const ResolutionList = z
  .object({
    resolutions: z.array(
      z.object({
        momentId: MomentId,
        ticker: z.string(),
        direction: ProtectionDirection,
        thresholdBps: z.number().int(),
        market: z.string(),
        resolution: z.enum(["YES", "NO"]),
        tx: z.string().nullable(),
        evidence: z.unknown().nullable(),
        endTs: isoTs,
      }),
    ),
  })
  .meta({ id: "ResolutionList" });
export type ResolutionList = z.infer<typeof ResolutionList>;

export const Health = z
  .object({ ok: z.boolean(), redis: z.boolean(), priceAgeS: z.number() })
  .meta({ id: "Health" });

export const InvariantReport = z
  .object({ ok: z.boolean(), settled: z.number(), passed: z.number(), breaches: z.array(z.unknown()), checkedAt: isoTs })
  .loose()
  .meta({ id: "InvariantReport" });

// Request bodies and Quote live in schemas.ts; register the same instances by name
// (`.meta()` would return a copy) so the spec references them.
for (const [id, s] of Object.entries({ QuoteRequest, Quote, BuildTradeRequest, BuildTradeResponse, SubmittedRequest })) {
  if (!z.globalRegistry.has(s)) z.globalRegistry.add(s, { id });
}
