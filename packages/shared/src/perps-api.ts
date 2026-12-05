import { z } from "zod";
import { HourId } from "./hours-api.js";
import { Side } from "./schemas.js";

/**
 * Trade tab wire contract (PRD V8.3): plain perps on every sim market, and the refund window
 * a refunded trade from the Trade tab uses. Same conventions as api.ts: money = decimal
 * strings of base units (6 dp); prices are display numbers; every `reason` is user-facing.
 */

const isoTs = z.iso.datetime();
const baseUnits = z.string().regex(/^\d+$/);
const signedBaseUnits = z.string().regex(/^-?\d+$/);
const Symbol = z.string().regex(/^[A-Z0-9]{1,16}$/);
const Pubkey = z.string().min(32).max(44);

export const PerpMarket = z
  .object({
    symbol: Symbol,
    assetClass: z.enum(["equities", "commodities", "fx"]),
    price: z.number().nullable(),
    /** False when the relayed Phoenix price is stale (trading paused). */
    fresh: z.boolean(),
    maxLeverage: z.number(),
    /** Maintenance margin, bps of notional. */
    mmBps: z.number().int(),
    takerFeeBps: z.number().int(),
    /** Most a position can win, bps of notional. */
    maxProfitBps: z.number().int(),
    active: z.boolean(),
  })
  .meta({ id: "PerpMarket" });
export type PerpMarket = z.infer<typeof PerpMarket>;

export const PerpMarketList = z
  .object({
    markets: z.array(PerpMarket),
    /** Vault balance not reserved for open positions; caps a new position's max profit. */
    vaultFree: baseUnits,
  })
  .meta({ id: "PerpMarketList" });
export type PerpMarketList = z.infer<typeof PerpMarketList>;

export const PerpQuoteRequest = z
  .object({ symbol: Symbol, side: Side, marginUsd: z.number().positive(), leverage: z.number().min(1) })
  .meta({ id: "PerpQuoteRequest" });
export type PerpQuoteRequest = z.infer<typeof PerpQuoteRequest>;

export const PerpQuote = z
  .object({
    symbol: Symbol,
    side: Side,
    margin: baseUnits,
    leverage: z.number(),
    notional: baseUnits,
    openFee: baseUnits,
    /** What leaves the wallet at open: margin + open fee. */
    debit: baseUnits,
    markPrice: z.number(),
    liqPrice: z.number(),
    maxProfit: baseUnits,
    tradable: z.boolean(),
    reason: z.string().nullable(),
  })
  .meta({ id: "PerpQuote" });
export type PerpQuote = z.infer<typeof PerpQuote>;

export const PerpBuildRequest = PerpQuoteRequest.extend({ user: Pubkey }).meta({ id: "PerpBuildRequest" });
export type PerpBuildRequest = z.infer<typeof PerpBuildRequest>;

export const PerpBuildResponse = z
  .object({
    tradeId: z.uuid(),
    /** Unsigned v0 transaction, base64 (only the oracle's price post is pre-signed). */
    tx: z.string(),
  })
  .meta({ id: "PerpBuildResponse" });
export type PerpBuildResponse = z.infer<typeof PerpBuildResponse>;

export const CloseRequest = z.object({ user: Pubkey }).meta({ id: "CloseRequest" });
export type CloseRequest = z.infer<typeof CloseRequest>;

export const CloseResponse = z.object({ tx: z.string() }).meta({ id: "CloseResponse" });
export type CloseResponse = z.infer<typeof CloseResponse>;

export const PerpTradeState = z.enum(["QUOTED", "SIGNED", "LIVE", "CLOSED", "LIQUIDATED", "FAILED"]);
export type PerpTradeState = z.infer<typeof PerpTradeState>;

export const PerpTradeView = z
  .object({
    id: z.uuid(),
    user: z.string(),
    symbol: Symbol,
    side: Side,
    margin: baseUnits,
    leverage: z.number(),
    notional: baseUnits,
    position: z.string(),
    state: PerpTradeState,
    entryPrice: z.number().nullable(),
    markPrice: z.number().nullable(),
    liqPrice: z.number().nullable(),
    /** Live positions: unrealized at the mark. Closed: realized (payout − margin). */
    pnl: signedBaseUnits.nullable(),
    payout: baseUnits.nullable(),
    openTx: z.string().nullable(),
    closeTx: z.string().nullable(),
    createdAt: isoTs,
    closedAt: isoTs.nullable(),
  })
  .meta({ id: "PerpTradeView" });
export type PerpTradeView = z.infer<typeof PerpTradeView>;

export const PerpTradeList = z.object({ trades: z.array(PerpTradeView) }).meta({ id: "PerpTradeList" });
export type PerpTradeList = z.infer<typeof PerpTradeList>;

// ─── refund windows ──────────────────────────────────────────────────────────────────────

export const RefundWindowRequest = z.object({ symbol: Symbol }).meta({ id: "RefundWindowRequest" });
export type RefundWindowRequest = z.infer<typeof RefundWindowRequest>;

export const RefundWindow = z
  .object({
    /** Use with /refunded/quote, /refunded/prepare and /refunded/build. */
    hourId: HourId,
    symbol: Symbol,
    startTs: isoTs,
    endTs: isoTs,
    /** A refunded trade closes by this time if still open. */
    closeBy: isoTs,
    /** No new refunded trades in this window after this; the next window opens on the hour. */
    refundCutoffTs: isoTs,
    /** Price at the window's open: refund levels are set from it. */
    openPrice: z.number(),
  })
  .meta({ id: "RefundWindow" });
export type RefundWindow = z.infer<typeof RefundWindow>;
