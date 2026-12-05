/** On-chain addresses and protocol constants. Program IDs we deploy come from env. */

export const CLUSTERS = ["devnet", "mainnet-beta"] as const;
export type Cluster = (typeof CLUSTERS)[number];

/** Predict pm-AMM. Same ID on devnet and mainnet (PRD R3). */
export const PMAMM_PROGRAM_ID = "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y";
/** pm-AMM fee on the USDC leg, in bps (split 50/50 with the market creator). */
export const PMAMM_FEE_BPS = 200;
/** pm-AMM markets must last at least this long (PRD R4). */
export const PMAMM_MIN_MARKET_DURATION_S = 300;

/** Predict mock USDC on devnet. Both legs settle in it on devnet. */
export const MUSDC_MINT_DEVNET = "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ";
export const MUSDC_DECIMALS = 6;
export const MUSDC_FAUCET_URL = "https://pm-amm-devnet.vercel.app/api/faucet";
/** The faucet pays 1,000 mUSDC once per hour per wallet. */
export const MUSDC_FAUCET_AMOUNT = 1_000;
export const MUSDC_FAUCET_COOLDOWN_S = 3_600;

export const USDC_UNIT = 10n ** BigInt(MUSDC_DECIMALS);

export const PHOENIX_API_URL = "https://perp-api.phoenix.trade";
export const PYTH_HERMES_URL = "https://hermes.pyth.network";
export const PYTH_BENCHMARKS_URL = "https://benchmarks.pyth.network";

/** Max legacy/v0 transaction size in bytes. */
export const TX_SIZE_LIMIT = 1232;

/** Risk caps (PRD §2.5). */
export const CAPS = {
  /** Per-trade max loss on devnet, in USD (mUSDC). */
  maxLossPerTradeUsd: 250,
  maxLossPresetsUsd: [10, 25, 50, 100] as const,
  minMaxLossUsd: 5,
} as const;

/** Quote engine defaults (PRD §2.2, §2.3, §5.3). */
export const QUOTE_DEFAULTS = {
  /** Liquidation distance must exceed k × expected move. */
  k: 1.5,
  /** Share of max loss spent on protection premium. */
  premiumShare: 0.2,
  minPremiumShare: 0.15,
  maxPremiumShare: 0.25,
  /** Quotes expire after this many seconds. */
  quoteTtlS: 15,
} as const;

/** Window defaults (PRD §5.5). */
export const WINDOW_DEFAULTS = {
  openBeforeEventS: 24 * 3_600,
  closeAfterSessionOpenS: 30 * 60,
  /** pm-AMM market endTs = window_close + this buffer. */
  pmEndBufferS: 15 * 60,
  /** force_close becomes permissionless after window_close + grace. */
  forceCloseGraceS: 30 * 60,
  /** Protection markets are created this long before the event. */
  marketCreateLeadS: 48 * 3_600,
} as const;

/** A price older than this pauses trading on the moment. */
export const MAX_PRICE_AGE_S = 60;

/** Protection markets (PRD §2.2, B3, §5.5 market-creator). */
export const PROTECTION_DEFAULTS = {
  /** Gap threshold = this × the moment's expected move. */
  thresholdMultiple: 1,
  /** YES opening price: P(one-sided gap ≥ median |move|) ≈ 25%. */
  initialPriceBps: 2_500,
  /** Seed per market (B3: keeps a $50 premium under 10% impact). */
  seedUsd: 5_000,
  /** Slippage allowed between quote and execution on the YES buy. */
  slippageBps: 100,
} as const;

/** No new trades in the last stretch of a window, so the keeper isn't racing opens. */
export const TRADING_CUTOFF_BEFORE_CLOSE_S = 10 * 60;

/** v2 hours (PRD v2 §3, §6.4). On-chain values live in the router's HourConfig PDA. */
export const HOUR_DEFAULTS = {
  /** `take_hour` refused from end − this (the API stops quoting a little earlier). */
  hourlyCutoffS: 180,
  /** Refunded trades refused from end − this (the touch market keeps ≥ 300 s, R13). */
  refundCutoffS: 600,
  /** Refunded trades close by end − this, inside the touch window (I2). */
  refundCloseLeadS: 120,
  /** Our pm-AMM liquidity leaves at end − this (acts as the trading cutoff, §3.1.4). */
  lpWithdrawLeadS: 120,
  maxHourAmountUsd: 250,
  hourlyAmountPresetsUsd: [5, 10, 20, 50] as const,
  refundedAmountPresetsUsd: [20, 50, 100] as const,
} as const;
