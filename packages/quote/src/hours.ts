/**
 * v2 quotes (PRD v2 §3.1.3, §3.2.2, §3.2.3, §3.2.6). Pure: no I/O, no clock, no RNG. Same
 * units as v1: 6-dp USDC base units, 8-dp prices, leverage in bps of 1x.
 *
 *   quoteHourly    amount → outcome tokens on the hour's Up/Down market. Debit = amount.
 *   touchLevels    the hour's refund levels from its open price.
 *   quoteRefunded  amount → leverage, margin and refund so the sim's liquidation price sits at
 *                  or beyond the refund level (checked with the router's own math, I2).
 *   touchPrior     opening price of a touch market (reflection-principle estimate).
 */
import { BPS, QuoteError } from "./engine.js";

export type HourSide = "UP" | "DOWN";

/** pm-AMM buy quote for `usdcIn` base units; `feeUsdc` (2%) is inside `usdcIn`. */
export type BuyQuote = (usdcIn: bigint) => { out: bigint; feeUsdc: bigint };

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const feeOn = (notional: bigint, feeBps: bigint) => ceilDiv(notional * feeBps, BPS);

// ─── sim math mirror (programs/desk_perp_sim/src/math.rs; cross-checked in tests) ───────

function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b !== 0n && a < 0n !== b < 0n ? q - 1n : q;
}
function simPnl(side: HourSide, notional: bigint, entry: bigint, mark: bigint): bigint {
  return floorDiv(notional * (side === "UP" ? mark - entry : entry - mark), entry);
}
function simLiquidatable(margin: bigint, notional: bigint, mmBps: bigint, pnl: bigint): boolean {
  return margin + pnl <= (notional * mmBps) / BPS;
}
export function simLiqPrice(side: HourSide, margin: bigint, notional: bigint, mmBps: bigint, entry: bigint): bigint {
  const delta = (entry * (margin - (notional * mmBps) / BPS)) / notional;
  const p = side === "UP" ? entry - delta : entry + delta;
  return p < 0n ? 0n : p;
}

/**
 * The router's refund-level check (`liquidation_clears_level`, hour.rs): one price unit
 * beyond the level, the position must not be liquidatable.
 */
export function liquidationClearsLevel(side: HourSide, margin: bigint, notional: bigint, mmBps: bigint, entry: bigint, level: bigint): boolean {
  if (side === "UP" ? entry <= level : entry >= level || level === 0n) return false;
  const probe = side === "UP" ? level + 1n : level - 1n;
  return !simLiquidatable(margin, notional, mmBps, simPnl(side, notional, entry, probe));
}

// ─── Hourly ──────────────────────────────────────────────────────────────────────────────

export interface HourlyQuote {
  side: HourSide;
  amount: bigint;
  /** Outcome tokens out; each pays 1 base unit if right, so "if you're right" = tokens. */
  tokensOut: bigint;
  /** 2% pm-AMM fee, inside `amount`. */
  pmFee: bigint;
  /** Average price per token, bps of $1 (amount / tokens). */
  priceBps: bigint;
  minOut: bigint;
  /** Debit = amount exactly; what you can lose = amount. */
  debit: bigint;
}

export function quoteHourly(p: { side: HourSide; amount: bigint; maxAmount: bigint; buy: BuyQuote; slippageBps?: number }): HourlyQuote {
  if (p.amount <= 0n) throw new QuoteError("BAD_INPUT", "amount must be > 0");
  if (p.amount > p.maxAmount) throw new QuoteError("BAD_INPUT", `amount above the ${p.maxAmount} cap`);
  const { out, feeUsdc } = p.buy(p.amount);
  if (out <= 0n) throw new QuoteError("PROTECTION_TOO_THIN", "amount buys nothing");
  const slip = BigInt(p.slippageBps ?? 100);
  return {
    side: p.side,
    amount: p.amount,
    tokensOut: out,
    pmFee: feeUsdc,
    priceBps: ceilDiv(p.amount * BPS, out),
    minOut: (out * (BPS - slip)) / BPS,
    debit: p.amount,
  };
}

// ─── refund levels ───────────────────────────────────────────────────────────────────────

/** Distance actually used: the symbol's distance, capped at 0.8 × the session bound when closed. */
export function refundDistanceBps(symbolBps: number, closed: boolean, boundBps: number): number {
  return closed ? Math.min(symbolBps, Math.floor(boundBps * 0.8)) : symbolBps;
}

/** down = open × (1 − d) rounded down, up = open × (1 + d) rounded up (both away from the open). */
export function touchLevels(openE8: bigint, distanceBps: number): { downE8: bigint; upE8: bigint } {
  const d = BigInt(distanceBps);
  if (d <= 0n || d >= BPS) throw new QuoteError("BAD_INPUT", "distance must be in (0, 10_000) bps");
  return { downE8: (openE8 * (BPS - d)) / BPS, upE8: ceilDiv(openE8 * (BPS + d), BPS) };
}

// ─── refunded trade ──────────────────────────────────────────────────────────────────────

export interface RefundedInputs {
  side: HourSide;
  /** Total debit budget (= max loss), base units. */
  amount: bigint;
  /** Entry mark (the fresh post in the same tx), 8 dp. */
  entryE8: bigint;
  /** down_level for UP, up_level for DOWN. */
  levelE8: bigint;
  mmBps: number;
  maxLeverageBps: number;
  takerFeeBps: number;
  /** Buy YES on the touch market. */
  buyYes: BuyQuote;
  refundShareBps?: number;
  epsBps?: number;
  networkFee?: bigint;
}

export interface RefundedQuote {
  side: HourSide;
  amount: bigint;
  leverageBps: bigint;
  margin: bigint;
  notional: bigint;
  /** The sim's liquidation price for this position (at or beyond the level). */
  liqPriceE8: bigint;
  levelE8: bigint;
  entryE8: bigint;
  /** YES tokens bought = USDC paid if the level is touched ("refund if liquidated"). */
  refund: bigint;
  /** USDC spent on the refund (2% pm fee inside). */
  refundCost: bigint;
  pmFee: bigint;
  openFee: bigint;
  closeFee: bigint;
  networkFee: bigint;
  /** What leaves the wallet at open: margin + open fee + refund cost (≤ amount). */
  debit: bigint;
}

/** Leverage so that 1/L − mm ≥ x, i.e. L = floor(1 / (x + mm)), capped. */
function leverageFor(xBps: bigint, mmBps: bigint, maxLev: bigint): bigint {
  const lev = (BPS * BPS) / (xBps + mmBps);
  return lev > maxLev ? maxLev : lev;
}

export function quoteRefunded(inp: RefundedInputs): RefundedQuote {
  const share = BigInt(inp.refundShareBps ?? 6_000);
  const eps = BigInt(inp.epsBps ?? 10);
  const net = inp.networkFee ?? 50_000n;
  const mm = BigInt(inp.mmBps);
  const fee = BigInt(inp.takerFeeBps);
  const { side, amount, entryE8: E, levelE8: lvl } = inp;
  if (amount <= 0n || E <= 0n || lvl <= 0n) throw new QuoteError("BAD_INPUT", "amount, entry and level must be > 0");
  if (share <= 0n || share >= BPS) throw new QuoteError("BAD_INPUT", "refundShareBps must be in (0, 10_000)");
  if (inp.mmBps <= 0 || inp.mmBps >= 10_000 || inp.maxLeverageBps < 10_000) throw new QuoteError("BAD_INPUT", "bad market parameters");

  // 1. Distance to the level, rounded up (a wider x means lower leverage: the safe side).
  const gap = side === "UP" ? E - lvl : lvl - E;
  if (gap <= 0n) throw new QuoteError("MOVE_TOO_LARGE", "price is already past this hour's refund level");
  const x = ceilDiv(gap * BPS, E);
  if (x <= mm + eps) throw new QuoteError("MOVE_TOO_LARGE", "too close to this hour's refund level");

  // 3–5. Largest refund cost P with margin(P) + P + open + close + network ≤ amount, where
  // the refund R = yes(P) and margin = R / share (so R = share × margin).
  function size(levBps: bigint): RefundedQuote {
    const budget = amount - net;
    if (budget <= 0n) throw new QuoteError("MAX_LOSS_TOO_SMALL", "amount below the network fee");
    const at = (P: bigint) => {
      const { out: R, feeUsdc } = inp.buyYes(P);
      const margin = (R * BPS) / share;
      const notional = (margin * levBps) / BPS;
      const openFee = feeOn(notional, fee);
      const closeFee = feeOn(notional, fee);
      return { P, R, feeUsdc, margin, notional, openFee, closeFee, total: margin + P + openFee + closeFee };
    };
    let lo = 0n;
    let hi = budget;
    while (lo < hi) {
      const mid = (lo + hi + 1n) / 2n;
      if (at(mid).total <= budget) lo = mid;
      else hi = mid - 1n;
    }
    const s = at(lo);
    if (s.R <= 0n || s.margin <= 0n || s.notional <= 0n) throw new QuoteError("MAX_LOSS_TOO_SMALL", "amount too small for a refunded trade");
    return {
      side,
      amount,
      leverageBps: levBps,
      margin: s.margin,
      notional: s.notional,
      liqPriceE8: simLiqPrice(side, s.margin, s.notional, mm, E),
      levelE8: lvl,
      entryE8: E,
      refund: s.R,
      refundCost: s.P,
      pmFee: s.feeUsdc,
      openFee: s.openFee,
      closeFee: s.closeFee,
      networkFee: net,
      debit: s.margin + s.openFee + s.P,
    };
  }

  // 2. Leverage; lowered a step at a time if the sim's rounding puts liquidation inside the level.
  let lev = leverageFor(x, mm, BigInt(inp.maxLeverageBps));
  for (let tries = 0; tries < 64; tries++) {
    if (lev < BPS) throw new QuoteError("MOVE_TOO_LARGE", "the refund level is too far for 1x");
    const q = size(lev);
    if (liquidationClearsLevel(side, q.margin, q.notional, mm, E, lvl)) return q;
    lev -= 1n;
  }
  throw new QuoteError("MOVE_TOO_LARGE", "no leverage clears the refund level");
}

// ─── touch prior ─────────────────────────────────────────────────────────────────────────

/** Standard normal CDF (Abramowitz–Stegun 7.1.26 erf, |error| < 1.5e-7). */
export function normCdf(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/**
 * P(touch a level `distanceBps` away within `remainingS`) for driftless Brownian log-price
 * with σ = `sigmaHourlyBps` per hour: 2·Φ(−a / (σ√t)), a = |ln(1 ∓ d)|. Returned as the
 * market's initial price in bps, floored at 1% and capped at 99% (pm-AMM's range).
 */
export function touchPrior(p: { distanceBps: number; sigmaHourlyBps: number; remainingS: number; dir: "down" | "up" }): number {
  const d = p.distanceBps / 10_000;
  const a = Math.abs(Math.log(p.dir === "down" ? 1 - d : 1 + d));
  const sigma = (p.sigmaHourlyBps / 10_000) * Math.sqrt(Math.max(p.remainingS, 1) / 3600);
  const prob = sigma > 0 ? 2 * normCdf(-a / sigma) : 0;
  return Math.min(9_900, Math.max(100, Math.round(prob * 10_000)));
}
