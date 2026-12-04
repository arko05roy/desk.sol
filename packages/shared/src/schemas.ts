import { z } from "zod";

/**
 * Domain schemas. Names follow the brand.md §15 glossary: one meaning per word.
 * Money fields that cross the wire are decimal strings of base units (6 dp) so
 * nothing loses precision in JSON. `usd` fields are display numbers only.
 */

const pubkey = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, "base58 public key");
const baseUnits = z.string().regex(/^\d+$/, "integer base units");
const isoTs = z.iso.datetime();

/** Up or Down. */
export const Side = z.enum(["UP", "DOWN"]);
export type Side = z.infer<typeof Side>;

export const MomentKind = z.enum(["EARNINGS"]);
export type MomentKind = z.infer<typeof MomentKind>;

export const MomentStatus = z.enum(["UPCOMING", "OPEN", "LIVE", "CLOSED", "RESOLVED", "CANCELLED"]);
export type MomentStatus = z.infer<typeof MomentStatus>;

/** Before market open, after market close, or unknown. */
export const ReportTiming = z.enum(["BMO", "AMC", "UNKNOWN"]);
export type ReportTiming = z.infer<typeof ReportTiming>;

/** e.g. ORCL-2026Q4-EARN */
export const MomentId = z.string().regex(/^[A-Z0-9.]{1,12}-\d{4}Q[1-4]-EARN$/);
export type MomentId = z.infer<typeof MomentId>;

/** A scheduled stock event. */
export const Moment = z.object({
  id: MomentId,
  ticker: z.string(),
  kind: MomentKind,
  eventTs: isoTs,
  timing: ReportTiming,
  /** Trading opens only once the date is confirmed. */
  dateConfirmed: z.boolean(),
  windowOpenTs: isoTs,
  windowCloseTs: isoTs,
  /** Null = not enough history: shown, never tradable. */
  expectedMoveBps: z.number().int().nonnegative().nullable(),
  ruleText: z.string(),
  priceSource: z.string(),
  status: MomentStatus,
});
export type Moment = z.infer<typeof Moment>;

export const ProtectionDirection = z.enum(["GAP_UP", "GAP_DOWN"]);
export type ProtectionDirection = z.infer<typeof ProtectionDirection>;

/** An UP trade buys YES on GAP_DOWN; a DOWN trade buys YES on GAP_UP (PRD §2.2). */
export const protectionFor = (side: Side): ProtectionDirection =>
  side === "UP" ? "GAP_DOWN" : "GAP_UP";

export const ProtectionMarket = z.object({
  id: z.string(),
  momentId: MomentId,
  direction: ProtectionDirection,
  thresholdBps: z.number().int().positive(),
  pmMarket: pubkey,
  endTs: isoTs,
  seededUsdc: baseUnits,
  resolution: z.enum(["YES", "NO"]).nullable(),
  resolutionTx: z.string().nullable(),
});
export type ProtectionMarket = z.infer<typeof ProtectionMarket>;

export const QuoteRequest = z.object({
  momentId: MomentId,
  side: Side,
  maxLossUsd: z.number().positive(),
});
export type QuoteRequest = z.infer<typeof QuoteRequest>;

export const Quote = z.object({
  id: z.uuid(),
  momentId: MomentId,
  side: Side,
  maxLoss: baseUnits,
  /** Isolated margin M. */
  margin: baseUnits,
  /** Protection premium P. */
  premium: baseUnits,
  feesEst: baseUnits,
  leverage: z.number().positive(),
  notional: baseUnits,
  yesOut: baseUnits,
  /** "If you're right: up to $X". An estimate. */
  upsideEst: baseUnits,
  liqPrice: z.number().positive(),
  markPrice: z.number().positive(),
  expiresAt: isoTs,
  /** False = a preview only; `reason` says why ("Trading opens Dec 13, 21:05 UTC"). */
  tradable: z.boolean(),
  reason: z.string().nullable(),
  /** True before the protection market exists: YES priced at its planned opening price. */
  indicative: z.boolean(),
});
export type Quote = z.infer<typeof Quote>;

/** PRD §2.6 */
export const TradeState = z.enum([
  "QUOTED",
  "SIGNED",
  "OPEN",
  "LIVE",
  "CLOSING",
  "SETTLED",
  "FAILED_REFUNDED",
]);
export type TradeState = z.infer<typeof TradeState>;

/** A side + a max loss on one moment. */
export const EventTrade = z.object({
  id: z.uuid(),
  user: pubkey,
  momentId: MomentId,
  side: Side,
  maxLoss: baseUnits,
  margin: baseUnits,
  premium: baseUnits,
  notional: baseUnits,
  leverage: z.number().positive(),
  routerTradePda: pubkey.nullable(),
  perpPositionRef: z.string().nullable(),
  yesTokens: baseUnits.nullable(),
  state: TradeState,
  openTx: z.string().nullable(),
  closeTx: z.string().nullable(),
  claimTx: z.string().nullable(),
  /** Signed decimal string of base units. Negative is a loss. */
  realizedPnl: z.string().regex(/^-?\d+$/).nullable(),
  createdAt: isoTs,
  settledAt: isoTs.nullable(),
});
export type EventTrade = z.infer<typeof EventTrade>;

export const BuildTradeRequest = z.object({ quoteId: z.uuid(), user: pubkey });
export type BuildTradeRequest = z.infer<typeof BuildTradeRequest>;

export const BuildTradeResponse = z.object({
  tradeId: z.uuid(),
  /** Unsigned v0 transaction, base64. The server never signs for the user. */
  tx: z.string(),
});
export type BuildTradeResponse = z.infer<typeof BuildTradeResponse>;

export const SubmittedRequest = z.object({ signature: z.string().min(64).max(100) });
export type SubmittedRequest = z.infer<typeof SubmittedRequest>;
