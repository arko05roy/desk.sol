import { MUSDC_DECIMALS, USDC_UNIT } from "./constants.js";

/** Convert a USD amount to 6-dp base units. Rounds down; refuses non-finite input. */
export function usdToBase(usd: number): bigint {
  if (!Number.isFinite(usd) || usd < 0) throw new RangeError(`bad usd amount: ${usd}`);
  const [whole = "0", frac = ""] = usd.toFixed(MUSDC_DECIMALS + 2).split(".");
  return BigInt(whole) * USDC_UNIT + BigInt(frac.slice(0, MUSDC_DECIMALS).padEnd(MUSDC_DECIMALS, "0"));
}

/** Format base units as a plain decimal string, e.g. 12_500_000n -> "12.5". */
export function baseToDecimal(base: bigint): string {
  const neg = base < 0n;
  const abs = neg ? -base : base;
  const whole = abs / USDC_UNIT;
  const frac = (abs % USDC_UNIT).toString().padStart(MUSDC_DECIMALS, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}
