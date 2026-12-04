/**
 * Quote engine (PRD §5.3). Pure: no I/O, no clock, no RNG. The caller passes in the
 * pm-AMM quote function (`quoteYes`) and the current time.
 *
 * Units match desk_perp_sim (programs/desk_perp_sim/src/math.rs): collateral in 6-dp base
 * units, prices with 8 decimals, leverage in bps of 1x (10_000 = 1x). All rounding goes
 * against the trader, so the shown max loss is never understated.
 *
 * Max-loss budget (PRD §2.3):
 *   margin + premium + feesEst ≤ maxLoss
 *   feesEst = perp taker fee on open + on close (each ceil(notional × fee)) + network buffer
 * The 2% pm-AMM fee is taken out of the premium by the swap itself, so it is part of
 * `premium` (reported separately as `pmFee`) and not charged twice.
 */
export const BPS = 10_000n;

export type Side = "UP" | "DOWN";

export interface QuoteInputs {
  /** Max loss the user picked, base units. */
  maxLoss: bigint;
  side: Side;
  /** Expected move of the underlying over the window, bps of price. */
  expectedMoveBps: number;
  /** Current mark, 8 dp. */
  markPrice: bigint;
  /** Market parameters, as stored in SimMarket. */
  maxLeverageBps: number;
  mmBps: number;
  takerFeeBps: number;
  /** pm-AMM buy-YES quote for `usdcIn` base units. `feeUsdc` is included in `usdcIn`. */
  quoteYes: (usdcIn: bigint) => { yesOut: bigint; feeUsdc: bigint };
  config?: Partial<QuoteConfig>;
}

export interface QuoteConfig {
  /** Liquidation distance must exceed k × expected move. In bps of 1 (15_000 = 1.5). */
  kBps: number;
  /** Share of max loss spent on protection, bps. */
  premiumShareBps: number;
  /** Network-fee buffer, base units. */
  networkFee: bigint;
  /** Favourable move used for "If you're right: up to $X", bps. Defaults to the expected move. */
  upsideMoveBps?: number;
}

export const DEFAULT_QUOTE_CONFIG: QuoteConfig = {
  kBps: 15_000,
  premiumShareBps: 2_000,
  networkFee: 50_000n, // $0.05
};

export interface CoreQuote {
  maxLoss: bigint;
  side: Side;
  margin: bigint;
  premium: bigint;
  /** pm-AMM fee, already inside `premium`. */
  pmFee: bigint;
  openFee: bigint;
  closeFee: bigint;
  networkFee: bigint;
  /** openFee + closeFee + networkFee. */
  feesEst: bigint;
  leverageBps: bigint;
  notional: bigint;
  yesOut: bigint;
  /** Net gain at the favourable move, after premium and all fees. Floored at 0. Estimate. */
  upsideEst: bigint;
  markPrice: bigint;
  /** 8 dp. */
  liqPrice: bigint;
  /** (margin − maintenance) / notional, bps, floored for display. Exactly > k × expected move. */
  liqDistanceBps: bigint;
}

export class QuoteError extends Error {
  constructor(
    readonly code:
      | "BAD_INPUT"
      | "MOVE_TOO_LARGE"
      | "PROTECTION_TOO_THIN"
      | "MAX_LOSS_TOO_SMALL",
    message: string,
  ) {
    super(message);
    this.name = "QuoteError";
  }
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const feeOn = (notional: bigint, feeBps: bigint) => ceilDiv(notional * feeBps, BPS);
const notionalOf = (margin: bigint, levBps: bigint) => (margin * levBps) / BPS;

/** Distance to liquidation as a fraction of entry, in bps (floored). */
export function liqDistanceBps(margin: bigint, notional: bigint, mmBps: bigint): bigint {
  if (notional === 0n) return 0n;
  const maint = (notional * mmBps) / BPS;
  return ((margin - maint) * BPS) / notional;
}

/**
 * Highest leverage (bps) whose liquidation distance is strictly greater than
 * k × move: L = 1 / (k·move + mm), floored, capped at the market max.
 */
export function chooseLeverageBps(
  expectedMoveBps: bigint,
  kBps: bigint,
  mmBps: bigint,
  maxLeverageBps: bigint,
): bigint {
  const needBps = ceilDiv(expectedMoveBps * kBps, BPS); // k × move, bps of price
  // 1/L − mm > need  ⇔  L < 1 / (need + mm). Strict, so subtract one from an exact hit.
  const denom = needBps + mmBps;
  let lev = (BPS * BPS) / denom;
  if ((BPS * BPS) % denom === 0n) lev -= 1n;
  if (lev > maxLeverageBps) lev = maxLeverageBps;
  if (lev < BPS) {
    throw new QuoteError(
      "MOVE_TOO_LARGE",
      `expected move ${expectedMoveBps} bps × k needs leverage below 1x`,
    );
  }
  return lev;
}

function liqPriceOf(side: Side, margin: bigint, notional: bigint, mmBps: bigint, entry: bigint) {
  const maint = (notional * mmBps) / BPS;
  const delta = (entry * (margin - maint)) / notional;
  const p = side === "UP" ? entry - delta : entry + delta;
  return p < 0n ? 0n : p;
}

export function computeQuote(inp: QuoteInputs): CoreQuote {
  const cfg = { ...DEFAULT_QUOTE_CONFIG, ...inp.config };
  const { maxLoss, side, markPrice } = inp;
  for (const [k, v] of Object.entries({
    expectedMoveBps: inp.expectedMoveBps,
    maxLeverageBps: inp.maxLeverageBps,
    mmBps: inp.mmBps,
    takerFeeBps: inp.takerFeeBps,
    kBps: cfg.kBps,
    premiumShareBps: cfg.premiumShareBps,
  })) {
    if (!Number.isInteger(v) || v < 0) throw new QuoteError("BAD_INPUT", `${k} must be a non-negative integer`);
  }
  if (maxLoss <= 0n) throw new QuoteError("BAD_INPUT", "maxLoss must be > 0");
  if (markPrice <= 0n) throw new QuoteError("BAD_INPUT", "markPrice must be > 0");
  if (inp.maxLeverageBps < 10_000) throw new QuoteError("BAD_INPUT", "maxLeverageBps below 1x");
  if (inp.mmBps >= 10_000) throw new QuoteError("BAD_INPUT", "mmBps must be < 10_000");
  if (cfg.premiumShareBps <= 0 || cfg.premiumShareBps >= 10_000)
    throw new QuoteError("BAD_INPUT", "premiumShareBps must be in (0, 10_000)");
  if (cfg.networkFee < 0n) throw new QuoteError("BAD_INPUT", "networkFee must be ≥ 0");

  const mm = BigInt(inp.mmBps);
  const fee = BigInt(inp.takerFeeBps);
  const move = BigInt(inp.expectedMoveBps);

  // 1. Premium and the YES it buys.
  const premium = (maxLoss * BigInt(cfg.premiumShareBps)) / BPS;
  if (premium <= 0n) throw new QuoteError("MAX_LOSS_TOO_SMALL", "premium rounds to zero");
  const { yesOut, feeUsdc: pmFee } = inp.quoteYes(premium);
  if (yesOut <= 0n) throw new QuoteError("PROTECTION_TOO_THIN", "premium buys no protection");

  // 2. Leverage from the move.
  const lev = chooseLeverageBps(move, BigInt(cfg.kBps), mm, BigInt(inp.maxLeverageBps));

  // 3. Margin: the largest M with M + 2·ceil(M·L·fee) + P + net ≤ maxLoss.
  const avail = maxLoss - premium - cfg.networkFee;
  if (avail <= 0n) throw new QuoteError("MAX_LOSS_TOO_SMALL", "nothing left for margin");
  const total = (m: bigint) => {
    const n = notionalOf(m, lev);
    return m + 2n * feeOn(n, fee);
  };
  let margin = (avail * BPS * BPS) / (BPS * BPS + 2n * lev * fee);
  while (margin > 0n && total(margin) > avail) margin -= 1n;
  while (total(margin + 1n) <= avail) margin += 1n;
  if (margin <= 0n) throw new QuoteError("MAX_LOSS_TOO_SMALL", "margin rounds to zero");

  const notional = notionalOf(margin, lev);
  const openFee = feeOn(notional, fee);
  const closeFee = feeOn(notional, fee);
  const feesEst = openFee + closeFee + cfg.networkFee;

  // 4. Upside at the favourable move: notional × move − premium − fees.
  const upMove = BigInt(cfg.upsideMoveBps ?? inp.expectedMoveBps);
  const gross = (notional * upMove) / BPS;
  const net = gross - premium - feesEst;
  const upsideEst = net > 0n ? net : 0n;

  return {
    maxLoss,
    side,
    margin,
    premium,
    pmFee,
    openFee,
    closeFee,
    networkFee: cfg.networkFee,
    feesEst,
    leverageBps: lev,
    notional,
    yesOut,
    upsideEst,
    markPrice,
    liqPrice: liqPriceOf(side, margin, notional, mm, markPrice),
    liqDistanceBps: liqDistanceBps(margin, notional, mm),
  };
}
