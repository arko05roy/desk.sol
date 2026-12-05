/**
 * desk_spot helpers (PRD-stocks §3.1): PDAs, the Token-2022 ATA of a test stock, and the
 * fill math, mirroring `programs/desk_spot/src/math.rs` to the base unit.
 */
import { address, getProgramDerivedAddress, type Address } from "@solana/kit";
import { findAssociatedTokenPda } from "@solana-program/token";

export const TOKEN_2022_PROGRAM_ADDRESS = address("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const E8 = 100_000_000n;
const BPS = 10_000n;

export function spotSymbolBytes(symbol: string): Uint8Array {
  const b = new Uint8Array(16);
  b.set(new TextEncoder().encode(symbol));
  return b;
}

/** SpotSymbol, mint and reserve PDAs of one symbol. */
export async function spotPdas(programAddress: Address, symbol: string) {
  const b = spotSymbolBytes(symbol);
  const pda = async (seed: string) =>
    (await getProgramDerivedAddress({ programAddress, seeds: [seed, b] }))[0];
  return {
    spotSymbol: await pda("symbol"),
    mint: await pda("mint"),
    reserve: await pda("reserve"),
  };
}

export async function token2022Ata(owner: Address, mint: Address): Promise<Address> {
  return (
    await findAssociatedTokenPda({ owner, mint, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS })
  )[0];
}

/** Tokens minted for `usdcIn` at mark × (1 + spread), rounded down. */
export function spotTokensForUsdc(usdcIn: bigint, priceE8: bigint, spreadBps: number): bigint {
  return (usdcIn * E8 * BPS) / (priceE8 * (BPS + BigInt(spreadBps)));
}

/** USDC paid for `tokens` at mark × (1 − spread), rounded down. */
export function spotUsdcForTokens(tokens: bigint, priceE8: bigint, spreadBps: number): bigint {
  return (tokens * priceE8 * (BPS - BigInt(spreadBps))) / (E8 * BPS);
}

/** tokens × mark, rounded up (the issuer's liability). */
export function spotValueAtMark(tokens: bigint, priceE8: bigint): bigint {
  return (tokens * priceE8 + E8 - 1n) / E8;
}

/** UTC Saturday or Sunday: the program forces the off-hours spread. */
export function isWeekendUtc(unixS: number): boolean {
  const wd = new Date(unixS * 1000).getUTCDay();
  return wd === 0 || wd === 6;
}
