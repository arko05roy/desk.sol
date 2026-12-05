import { z } from "zod";

/**
 * Stocks flow wire contract (PRD-stocks §5): devnet test tokens of the Trade tab's 59
 * markets, bought and sold at the relayed Phoenix mark ± spread. Same conventions as
 * perps-api.ts: money and token amounts are decimal strings of base units (6 dp), prices
 * are display numbers, every `reason` is user-facing.
 */

const baseUnits = z.string().regex(/^\d+$/);
const Symbol = z.string().regex(/^[A-Z0-9]{1,16}$/);
const Pubkey = z.string().min(32).max(44);

/**
 * Real tokenized versions on Solana mainnet, where one was confirmed (PRD-stocks S-R3).
 * "none" = confirmed that none exists. A symbol missing here hasn't been checked yet, so the
 * UI says nothing rather than guess.
 */
export const MAINNET_EQUIVALENT: Record<string, string> = {
  GOLD: "PAXG / XAUt",
  ANT: "none",
  SPCX: "none",
  CBRS: "none",
  SHAZ: "none",
  COPPER: "none",
  WTIOIL: "none",
  EURUSD: "none",
  GBPUSD: "none",
  USDJPY: "none",
};

export const StockRow = z
  .object({
    symbol: Symbol,
    /** "<SYMBOL>x". */
    ticker: z.string(),
    /** e.g. "NVIDIA (desk test)". */
    name: z.string(),
    assetClass: z.enum(["equities", "commodities", "fx"]),
    mint: Pubkey,
    price: z.number().nullable(),
    fresh: z.boolean(),
    /** See MAINNET_EQUIVALENT; null = not checked. */
    mainnet: z.string().nullable(),
    /** The user's balance, base units; null when no user was given. */
    held: baseUnits.nullable(),
    active: z.boolean(),
  })
  .meta({ id: "StockRow" });
export type StockRow = z.infer<typeof StockRow>;

export const StockList = z
  .object({
    stocks: z.array(StockRow),
    /** The spread a fill gets right now. */
    spreadBps: z.number().int(),
    /** Weekend or outside Phoenix's external session: the mark is Phoenix's order book. */
    offHours: z.boolean(),
    /** The user's remaining buy allowance (per-wallet cap), base units; null without user. */
    walletRoom: baseUnits.nullable(),
  })
  .meta({ id: "StockList" });
export type StockList = z.infer<typeof StockList>;

export const StockSide = z.enum(["BUY", "SELL"]);
export type StockSide = z.infer<typeof StockSide>;

export const StockQuoteRequest = z
  .object({
    symbol: Symbol,
    side: StockSide,
    /** BUY: USD to spend. */
    amountUsd: z.number().positive().optional(),
    /** SELL: tokens to sell, base units. */
    tokens: baseUnits.optional(),
  })
  .refine((q) => (q.side === "BUY" ? q.amountUsd !== undefined : q.tokens !== undefined), {
    message: "BUY needs amountUsd, SELL needs tokens",
  })
  .meta({ id: "StockQuoteRequest" });
export type StockQuoteRequest = z.infer<typeof StockQuoteRequest>;

export const StockQuote = z
  .object({
    symbol: Symbol,
    ticker: z.string(),
    side: StockSide,
    /** Phoenix mark the fill uses. */
    markPrice: z.number(),
    spreadBps: z.number().int(),
    /** mark × (1 ± spread). */
    fillPrice: z.number(),
    /** Tokens received (BUY) or sold (SELL), base units. */
    tokens: baseUnits,
    /** USDC paid (BUY) or received (SELL), base units. */
    usdc: baseUnits,
    /** The minimum the transaction accepts (1% below this quote). */
    minOut: baseUnits,
    offHours: z.boolean(),
    /** "Price: Phoenix mark, $182.40 · spread 0.30%" or the weekend wording. */
    priceLabel: z.string(),
    tradable: z.boolean(),
    reason: z.string().nullable(),
  })
  .meta({ id: "StockQuote" });
export type StockQuote = z.infer<typeof StockQuote>;

export const StockBuildRequest = z
  .object({
    symbol: Symbol,
    side: StockSide,
    amountUsd: z.number().positive().optional(),
    tokens: baseUnits.optional(),
    user: Pubkey,
  })
  .refine((q) => (q.side === "BUY" ? q.amountUsd !== undefined : q.tokens !== undefined), {
    message: "BUY needs amountUsd, SELL needs tokens",
  })
  .meta({ id: "StockBuildRequest" });
export type StockBuildRequest = z.infer<typeof StockBuildRequest>;

export const StockBuildResponse = z
  .object({
    quote: StockQuote,
    /** Unsigned v0 transaction, base64 (only the oracle's price post is pre-signed). */
    tx: z.string(),
  })
  .meta({ id: "StockBuildResponse" });
export type StockBuildResponse = z.infer<typeof StockBuildResponse>;
