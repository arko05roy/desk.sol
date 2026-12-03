/**
 * TypeScript mirror of programs/desk_perp_sim/src/math.rs, so off-chain marks, previews
 * and the invariant checker agree with the program to the base unit. Same units: 6-dp
 * collateral, 8-dp prices, leverage in bps of 1x.
 */
export const BPS = 10_000n;

export type Dir = "UP" | "DOWN";

export const notional = (margin: bigint, leverageBps: bigint) => (margin * leverageBps) / BPS;

export const bpsOfCeil = (amount: bigint, bps: bigint) => (amount * bps + BPS - 1n) / BPS;

/** Floor division (toward −∞), like Rust's i128::div_euclid for positive divisors. */
function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return a % b !== 0n && (a < 0n) !== (b < 0n) ? q - 1n : q;
}

export function pnl(dir: Dir, notionalAmt: bigint, entry: bigint, mark: bigint): bigint {
  if (entry <= 0n) throw new RangeError("entry must be > 0");
  const diff = dir === "UP" ? mark - entry : entry - mark;
  return floorDiv(notionalAmt * diff, entry);
}

export function isLiquidatable(margin: bigint, notionalAmt: bigint, mmBps: bigint, p: bigint): boolean {
  return margin + p <= (notionalAmt * mmBps) / BPS;
}

export function payout(margin: bigint, p: bigint, closeFee: bigint, maxProfit: bigint): bigint {
  const raw = margin + p - closeFee;
  const ceil = margin + maxProfit;
  return raw < 0n ? 0n : raw > ceil ? ceil : raw;
}

export function liqPrice(dir: Dir, margin: bigint, notionalAmt: bigint, mmBps: bigint, entry: bigint): bigint {
  const maint = (notionalAmt * mmBps) / BPS;
  const delta = (entry * (margin - maint)) / notionalAmt;
  const p = dir === "UP" ? entry - delta : entry + delta;
  return p < 0n ? 0n : p;
}
