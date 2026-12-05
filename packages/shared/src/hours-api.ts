import { z } from "zod";
import { LivePrice } from "./api.js";
import { Side } from "./schemas.js";

/**
 * v2 wire contract (PRD v2 §7): Hourly Up/Down and refunded trades. Same conventions as
 * api.ts: money = decimal strings of base units (6 dp); prices and probabilities are display
 * numbers; every `reason` is user-facing text.
 */

const isoTs = z.iso.datetime();
const baseUnits = z.string().regex(/^\d+$/);
const signedBaseUnits = z.string().regex(/^-?\d+$/);

/** `{SYMBOL}-{YYYYMMDDHH}` (UTC start; test-mode hours add MM). */
export const HourId = z.string().regex(/^[A-Z0-9]{1,16}-\d{10}(\d{2})?$/);

export const HourSessionName = z.enum(["OPEN", "CLOSED", "REOPEN"]);
export const HourStatus = z.enum(["UPCOMING", "OPEN", "CLOSING", "RESOLVED", "SKIPPED"]);

export const TouchView = z
  .object({
    /** Down touch = refund for Up trades; up touch = refund for Down trades. */
    dir: z.enum(["down", "up"]),
    level: z.number(),
    market: z.string().nullable(),
    resolution: z.enum(["YES", "NO"]).nullable(),
  })
  .meta({ id: "TouchView" });

export const HourView = z
  .object({
    id: HourId,
    symbol: z.string(),
    assetClass: z.enum(["equities", "commodities", "fx"]),
    hourStart: isoTs,
    endTs: isoTs,
    session: HourSessionName,
    /** Plain label, e.g. "US market closed (Phoenix price, ±5.00%)". Null in session. */
    sessionLabel: z.string().nullable(),
    busyLabel: z.string().nullable(),
    status: HourStatus,
    ruleText: z.string(),
    /** The open price posted in the hour's opening transaction. */
    openPrice: z.number().nullable(),
    price: LivePrice.nullable(),
    /** Pool prices (0–1) of Up and Down. Null before the market exists or after liquidity leaves. */
    upPrice: z.number().nullable(),
    downPrice: z.number().nullable(),
    /** Hourly quotes stop here. */
    cutoffTs: isoTs,
    /** Refunded trades stop here. */
    refundCutoffTs: isoTs,
    tradable: z.boolean(),
    reason: z.string().nullable(),
    result: z.enum(["UP", "DOWN"]).nullable(),
  })
  .meta({ id: "HourView" });
export type HourView = z.infer<typeof HourView>;

export const HourList = z.object({ hours: z.array(HourView) }).meta({ id: "HourList" });
export type HourList = z.infer<typeof HourList>;

export const HourDetail = HourView.extend({
  updownMarket: z.string().nullable(),
  touch: z.array(TouchView),
  /** Resolver evidence once resolved: the posts used, with their transactions. */
  evidence: z.unknown().nullable(),
  /** Our liquidity is still in the pool (it leaves 120 s before the end). */
  liquidity: z.boolean(),
}).meta({ id: "HourDetail" });
export type HourDetail = z.infer<typeof HourDetail>;

// ─── Hourly ──────────────────────────────────────────────────────────────────────────────

export const HourlyQuoteRequest = z.object({ hourId: HourId, side: Side, amountUsd: z.number().positive() }).meta({ id: "HourlyQuoteRequest" });
export type HourlyQuoteRequest = z.infer<typeof HourlyQuoteRequest>;

export const HourlyQuote = z
  .object({
    id: z.uuid(),
    hourId: HourId,
    side: Side,
    /** Debit = amount exactly. What you can lose = amount. */
    amount: baseUnits,
    tokensOut: baseUnits,
    /** "If you're right": tokens × $1. */
    ifRight: baseUnits,
    /** Average price per token, 0–1. */
    price: z.number(),
    pmFee: baseUnits,
    minOut: baseUnits,
    expiresAt: isoTs,
    tradable: z.boolean(),
    reason: z.string().nullable(),
  })
  .meta({ id: "HourlyQuote" });
export type HourlyQuote = z.infer<typeof HourlyQuote>;

export const BuildPositionRequest = z
  .object({
    quoteId: z.uuid(),
    user: z.string().min(32).max(44),
    /** S4, refunded trades: pay the amount by selling held tokens of this (other) symbol. */
    payWith: z.string().regex(/^[A-Z0-9]{1,16}$/).optional(),
  })
  .meta({ id: "BuildPositionRequest" });
export type BuildPositionRequest = z.infer<typeof BuildPositionRequest>;

export const BuildPositionResponse = z
  .object({
    positionId: z.uuid(),
    /** Unsigned v0 transaction, base64 (only the oracle's price post is pre-signed). */
    tx: z.string(),
    /** S4: when the token sale didn't fit in `tx`, sign and send this first (it sells the tokens). */
    preTx: z.string().optional(),
    /** S4: what the sale pays in: tokens sold and USDC received, base units. */
    paidWith: z.object({ symbol: z.string(), tokens: z.string(), usdc: z.string(), haircutBps: z.number().int() }).optional(),
  })
  .meta({ id: "BuildPositionResponse" });
export type BuildPositionResponse = z.infer<typeof BuildPositionResponse>;

// ─── refunded trades ─────────────────────────────────────────────────────────────────────

export const RefundedQuoteRequest = z.object({ hourId: HourId, side: Side, amountUsd: z.number().positive() }).meta({ id: "RefundedQuoteRequest" });
export type RefundedQuoteRequest = z.infer<typeof RefundedQuoteRequest>;

export const RefundedQuote = z
  .object({
    id: z.uuid(),
    hourId: HourId,
    side: Side,
    amount: baseUnits,
    /** Set by the desk so liquidation sits at the refund level. */
    leverage: z.number(),
    margin: baseUnits,
    notional: baseUnits,
    markPrice: z.number(),
    liqPrice: z.number(),
    /** The touch level: refund paid if any posted price this hour reaches it. */
    level: z.number(),
    /** "Refund if liquidated": USDC paid if the level is touched. */
    refund: baseUnits,
    refundCost: baseUnits,
    feesEst: baseUnits,
    /** What leaves the wallet at open (≤ amount). */
    debit: baseUnits,
    /** False until /refunded/prepare has created this hour's touch market for the side. */
    prepared: z.boolean(),
    expiresAt: isoTs,
    tradable: z.boolean(),
    reason: z.string().nullable(),
  })
  .meta({ id: "RefundedQuote" });
export type RefundedQuote = z.infer<typeof RefundedQuote>;

/** When no refunded trade can be sized (too close to the level, too small, …). */
export const RefundedRefusal = z
  .object({ hourId: HourId, side: Side, tradable: z.literal(false), reason: z.string() })
  .meta({ id: "RefundedRefusal" });
export type RefundedRefusal = z.infer<typeof RefundedRefusal>;

export const PrepareRefundedRequest = z.object({ hourId: HourId, side: Side }).meta({ id: "PrepareRefundedRequest" });
export type PrepareRefundedRequest = z.infer<typeof PrepareRefundedRequest>;

export const PrepareRefundedResponse = z
  .object({
    hourId: HourId,
    side: Side,
    touchMarket: z.string(),
    level: z.number(),
    /** False when it already existed (idempotent). */
    created: z.boolean(),
    tx: z.string().nullable(),
  })
  .meta({ id: "PrepareRefundedResponse" });
export type PrepareRefundedResponse = z.infer<typeof PrepareRefundedResponse>;

// ─── positions ───────────────────────────────────────────────────────────────────────────

export const PositionState = z.enum(["QUOTED", "SIGNED", "LIVE", "CLOSING", "SETTLED", "FAILED"]);
export type PositionState = z.infer<typeof PositionState>;

export const PositionView = z
  .object({
    id: z.uuid(),
    kind: z.enum(["HOURLY", "REFUNDED"]),
    user: z.string(),
    hourId: HourId,
    symbol: z.string(),
    side: Side,
    amount: baseUnits,
    /** On-chain HourPosition (Hourly) or EventTrade (refunded). */
    pda: z.string().nullable(),
    state: PositionState,
    /** Hourly: outcome tokens. Refunded: refund size. */
    tokens: baseUnits.nullable(),
    debit: baseUnits.nullable(),
    /** Total paid back once settled. */
    payout: baseUnits.nullable(),
    /** Negative is a loss. Set once settled. */
    pnl: signedBaseUnits.nullable(),
    /** Refunded only. */
    leverage: z.number().nullable(),
    liqPrice: z.number().nullable(),
    level: z.number().nullable(),
    refunded: z.boolean().nullable(),
    /** S3: the symbol whose holder vault backs (and pays) this refund; null = the desk. */
    refundBackedBy: z.string().nullable().optional(),
    openTx: z.string().nullable(),
    createdAt: isoTs,
    settledAt: isoTs.nullable(),
  })
  .meta({ id: "PositionView" });
export type PositionView = z.infer<typeof PositionView>;

export const PositionList = z.object({ positions: z.array(PositionView) }).meta({ id: "PositionList" });
export type PositionList = z.infer<typeof PositionList>;

const VaultLine = z.object({ hours: z.number().int(), pnl: signedBaseUnits, fees: signedBaseUnits });
export const VaultReport = z
  .object({
    checkedAt: isoTs.nullable(),
    total: VaultLine,
    bySymbol: z.record(z.string(), VaultLine),
    bySession: z.record(z.string(), VaultLine),
    weekend: VaultLine,
    weekday: VaultLine,
  })
  .meta({ id: "VaultReport" });
export type VaultReport = z.infer<typeof VaultReport>;

/** WS /live `hour` frames (alongside v1 `prices` / `trade`). */
export const HourLiveMessage = z
  .object({ type: z.literal("hour"), hourId: HourId, upPrice: z.number().nullable(), downPrice: z.number().nullable(), secondsLeft: z.number().int() })
  .meta({ id: "HourLiveMessage" });
export type HourLiveMessage = z.infer<typeof HourLiveMessage>;
