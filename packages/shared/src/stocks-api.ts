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

// ─── Earn: the holder vault (PRD-stocks §2.2, §3.2) ──────────────────────────────────────

const signedBaseUnits = z.string().regex(/^-?\d+$/);

export const EarnPosition = z
  .object({
    shares: baseUnits,
    /** What the shares are worth now, USDC base units. */
    value: baseUnits,
    /** Value at deposit of what's still in. */
    cost: baseUnits,
    /** value − cost. */
    earned: signedBaseUnits,
    /** Tokens of theirs the vault returns first. */
    tokenClaim: baseUnits,
  })
  .meta({ id: "EarnPosition" });
export type EarnPosition = z.infer<typeof EarnPosition>;

export const EarnVault = z
  .object({
    symbol: Symbol,
    ticker: z.string(),
    price: z.number().nullable(),
    /** Deposited tokens and their value. */
    tokens: baseUnits,
    tokensUsd: baseUnits,
    buffer: baseUnits,
    /** The hedge short (0 when none). */
    shortNotional: baseUnits,
    shortEntry: z.number().nullable(),
    /** |short size in tokens − tokens held| / tokens held, bps. I5 holds while ≤ 200. */
    hedgeDriftBps: z.number().int(),
    nav: baseUnits,
    totalShares: baseUnits,
    /** Running totals since the vault opened. */
    fundingTotal: signedBaseUnits,
    feesTotal: baseUnits,
    refundFeesTotal: baseUnits,
    refundsPaidTotal: baseUnits,
    /** funding + refund costs − refunds paid − hedge fees. */
    net: signedBaseUnits,
    /** net / deposits, annualised over the vault's age; null while too young or empty. */
    apySoFar: z.number().nullable(),
    /** S3: USDC this vault has in touch markets right now (at cost), backing open refunds. */
    seededOut: baseUnits,
    /** S5: 90-day backtest APY (funding + refunds − hedge fees), fraction; null when not run. */
    backtestApy: z.number().nullable(),
    /** Phoenix's realized funding over the last 24 h, annualised (what a short earns). */
    fundingNowApr: z.number().nullable(),
    createdAt: z.iso.datetime(),
    you: EarnPosition.nullable(),
  })
  .meta({ id: "EarnVault" });
export type EarnVault = z.infer<typeof EarnVault>;

export const EarnList = z
  .object({
    vaults: z.array(EarnVault),
    totals: z.object({ depositsUsd: baseUnits, fundingTotal: signedBaseUnits, refundFeesTotal: baseUnits, refundsPaidTotal: baseUnits, net: signedBaseUnits }),
  })
  .meta({ id: "EarnList" });
export type EarnList = z.infer<typeof EarnList>;

export const EarnAction = z.enum(["DEPOSIT", "WITHDRAW"]);
export type EarnAction = z.infer<typeof EarnAction>;

export const EarnBuildRequest = z
  .object({
    symbol: Symbol,
    action: EarnAction,
    /** DEPOSIT: tokens, base units. */
    tokens: baseUnits.optional(),
    /** WITHDRAW: share of your position, 1–100. */
    pct: z.number().int().min(1).max(100).optional(),
    user: Pubkey,
    /** true = only price it (no tx). */
    preview: z.boolean().optional(),
  })
  .refine((q) => (q.action === "DEPOSIT" ? q.tokens !== undefined : q.pct !== undefined), { message: "DEPOSIT needs tokens, WITHDRAW needs pct" })
  .meta({ id: "EarnBuildRequest" });
export type EarnBuildRequest = z.infer<typeof EarnBuildRequest>;

export const EarnBuildResponse = z
  .object({
    action: EarnAction,
    /** DEPOSIT: tokens in and their value; WITHDRAW: tokens + USDC out and the total value. */
    tokens: baseUnits,
    usdc: baseUnits,
    value: baseUnits,
    shares: baseUnits,
    tradable: z.boolean(),
    reason: z.string().nullable(),
    /** Unsigned v0 transaction, base64; null for a preview or when not tradable. */
    tx: z.string().nullable(),
  })
  .meta({ id: "EarnBuildResponse" });
export type EarnBuildResponse = z.infer<typeof EarnBuildResponse>;

// ---------------------------------------------------------------- trade from Earn (desk_vault margin.rs)

/** Loan ≤ this share of the pledged Earn shares' value (`MARGIN_LTV_BPS`). */
export const MARGIN_LTV_BPS = 8_500;
const signedUnits = z.string().regex(/^-?\d+$/);

export const MarginBuildRequest = z
  .object({
    symbol: Symbol,
    user: Pubkey,
    side: z.enum(["UP", "DOWN"]),
    /** Margin, USDC base units. */
    margin: baseUnits,
    /** 1–max leverage of the market, e.g. 5 = 5x. */
    leverage: z.number().min(1).max(50),
    preview: z.boolean().optional(),
  })
  .meta({ id: "MarginBuildRequest" });
export type MarginBuildRequest = z.infer<typeof MarginBuildRequest>;

export const MarginBuildResponse = z
  .object({
    symbol: Symbol,
    side: z.enum(["UP", "DOWN"]),
    margin: baseUnits,
    notional: baseUnits,
    /** Open fee, and the loan (margin + fee) the vault lends. */
    fee: baseUnits,
    loan: baseUnits,
    /** Earn shares locked for this trade and their value now. */
    pledgeShares: baseUnits,
    pledgeValue: baseUnits,
    /** Your whole Earn position's value, and the most margin it can back at this leverage. */
    earnValue: baseUnits,
    maxMargin: baseUnits,
    entry: z.number().nullable(),
    liqPrice: z.number().nullable(),
    /** What you'd lose at most: the pledged shares worth the loan. */
    maxLoss: baseUnits,
    tradable: z.boolean(),
    reason: z.string().nullable(),
    tx: z.string().nullable(),
  })
  .meta({ id: "MarginBuildResponse" });
export type MarginBuildResponse = z.infer<typeof MarginBuildResponse>;

export const MarginTradeView = z
  .object({
    address: Pubkey,
    symbol: Symbol,
    ticker: z.string(),
    side: z.enum(["UP", "DOWN"]),
    margin: baseUnits,
    leverage: z.number(),
    notional: baseUnits,
    loan: baseUnits,
    pledgeShares: baseUnits,
    pledgeValue: baseUnits,
    entry: z.number(),
    mark: z.number().nullable(),
    liqPrice: z.number().nullable(),
    /** Unrealised P&L after the close fee, USDC base units, signed. */
    pnl: signedUnits,
    /** false once the sim closed it (liquidated): settle to get the rest of your shares back. */
    live: z.boolean(),
    openedAt: z.iso.datetime(),
  })
  .meta({ id: "MarginTradeView" });
export type MarginTradeView = z.infer<typeof MarginTradeView>;

export const MarginList = z.object({ trades: z.array(MarginTradeView) }).meta({ id: "MarginList" });
export type MarginList = z.infer<typeof MarginList>;

export const MarginCloseRequest = z.object({ user: Pubkey, trade: Pubkey }).meta({ id: "MarginCloseRequest" });
export type MarginCloseRequest = z.infer<typeof MarginCloseRequest>;
