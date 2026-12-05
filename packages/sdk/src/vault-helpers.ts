/**
 * desk_vault valuation, mirroring `programs/desk_vault/src/nav.rs` and the sim's position
 * math to the base unit, so previews match what the program does.
 */
const E8 = 100_000_000n;
const BPS = 10_000n;

const floorDiv = (a: bigint, b: bigint) => {
  const q = a / b;
  return a % b !== 0n && a < 0n !== b < 0n ? q - 1n : q;
};

export function vaultTokenValue(tokens: bigint, markE8: bigint): bigint {
  return (tokens * markE8) / E8;
}

export function vaultTokensForValue(usd: bigint, markE8: bigint): bigint {
  return markE8 === 0n ? 0n : (usd * E8) / markE8;
}

/** What closing the vault's DOWN short at `mark` would pay (sim `payout`). */
export function vaultShortValue(
  s: { margin: bigint; notional: bigint; entryPriceE8: bigint; maxProfit: bigint },
  takerFeeBps: number,
  markE8: bigint,
): bigint {
  if (s.entryPriceE8 === 0n) return 0n;
  const pnl = floorDiv(s.notional * (s.entryPriceE8 - markE8), s.entryPriceE8);
  const fee = (s.notional * BigInt(takerFeeBps) + BPS - 1n) / BPS;
  const raw = s.margin + pnl - fee;
  const ceil = s.margin + s.maxProfit;
  return raw < 0n ? 0n : raw > ceil ? ceil : raw;
}

export function vaultNav(tokens: bigint, buffer: bigint, short: bigint, markE8: bigint): bigint {
  return vaultTokenValue(tokens, markE8) + buffer + short;
}

export function vaultSharesFor(value: bigint, nav: bigint, total: bigint): bigint {
  return total === 0n || nav === 0n ? value : (value * total) / nav;
}

export function vaultValueOf(shares: bigint, nav: bigint, total: bigint): bigint {
  return total === 0n ? 0n : (shares * nav) / total;
}

/** Withdrawal split: (tokens, usdc), tokens first, buffer shortfall paid in more tokens. */
export function vaultSplit(value: bigint, claim: bigint, tokensHeld: bigint, buffer: bigint, markE8: bigint): [bigint, bigint] {
  const byValue = vaultTokensForValue(value, markE8);
  let t = [claim, tokensHeld, byValue].reduce((a, b) => (a < b ? a : b));
  let usdc = value - vaultTokenValue(t, markE8);
  if (usdc > buffer) {
    let extra = vaultTokensForValue(usdc - buffer, markE8) + 1n;
    if (extra > tokensHeld - t) extra = tokensHeld - t;
    t += extra;
    usdc -= vaultTokenValue(extra, markE8);
    if (usdc < 0n) usdc = 0n;
  }
  return [t, usdc];
}

/**
 * I5 drift, bps: the short's size in tokens (notional / entry) vs the tokens the vault holds.
 * A short of fixed token size stays delta-neutral as the price moves, so price alone is not
 * drift; only deposits and withdrawals are.
 */
export function vaultHedgeDriftBps(tokens: bigint, short: { notional: bigint; entryPriceE8: bigint } | null): bigint {
  const qty = short && short.entryPriceE8 > 0n ? (short.notional * E8) / short.entryPriceE8 : 0n;
  if (tokens === 0n) return qty > 0n ? BPS : 0n;
  return ((qty > tokens ? qty - tokens : tokens - qty) * BPS) / tokens;
}

/** Price move from the short's entry, bps. Past VAULT_DEFAULTS.marginResetBps the keeper re-opens it (fresh margin). */
export function vaultShortMoveBps(markE8: bigint, short: { entryPriceE8: bigint } | null): bigint {
  if (!short || short.entryPriceE8 === 0n) return 0n;
  const d = markE8 > short.entryPriceE8 ? markE8 - short.entryPriceE8 : short.entryPriceE8 - markE8;
  return (d * BPS) / short.entryPriceE8;
}
