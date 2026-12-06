/**
 * v2 transaction builders (PRD v2 §5.2, §5.4): Hourly positions and refunded trades.
 */
import {
  getAddressEncoder,
  getI64Encoder,
  getProgramDerivedAddress,
  getU64Encoder,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction } from "@solana-program/compute-budget";
import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS, findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import * as router from "./generated/router/index.js";
import {
  buildOpenEventTrade,
  COMPUTE_BUDGET_PROGRAM_ADDRESS,
  momentAccounts,
  PMAMM_PROGRAM_ADDRESS,
  PMAMM_PROTOCOL_DAO,
  SYSTEM_PROGRAM_ADDRESS,
  type MomentAccounts,
  type OpenTradeParams,
  type Programs,
} from "./trade.js";

/** `take_hour` measured ≈ 272k CU in LiteSVM; the pm-AMM swap is most of it. */
export const TAKE_HOUR_CU_LIMIT = 600_000;

const enc = getAddressEncoder();
const utf8 = (s: string) => new TextEncoder().encode(s);
const u64 = (n: bigint) => getU64Encoder().encode(n) as Uint8Array;
const i64 = (n: bigint) => getI64Encoder().encode(n) as Uint8Array;

function symbolBytes(symbol: string): Uint8Array {
  const b = utf8(symbol);
  if (b.length === 0 || b.length > 16) throw new RangeError(`symbol "${symbol}" must be 1-16 bytes`);
  const out = new Uint8Array(16);
  out.set(b);
  return out;
}

async function pda(programAddress: Address, seeds: Uint8Array[]): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress, seeds }))[0];
}

const ata = async (owner: Address, mint: Address) =>
  (await findAssociatedTokenPda({ owner, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];

export const hourConfigAddress = (routerProgram: Address) => pda(routerProgram, [utf8("hour_config")]);

/** `["hour", symbol, hour_start]`. */
export const hourBookAddress = (routerProgram: Address, symbol: string, hourStart: bigint) =>
  pda(routerProgram, [utf8("hour"), symbolBytes(symbol), i64(hourStart)]);

/** `["hpos", user, hour_book, nonce]`. */
export const hourPositionAddress = (routerProgram: Address, user: Address, hourBook: Address, nonce: bigint) =>
  pda(routerProgram, [utf8("hpos"), enc.encode(user) as Uint8Array, enc.encode(hourBook) as Uint8Array, u64(nonce)]);

/** `["refund", trade]`. */
export const refundLinkAddress = (routerProgram: Address, trade: Address) =>
  pda(routerProgram, [utf8("refund"), enc.encode(trade) as Uint8Array]);

/** pm-AMM market + derived accounts (mints, vault) and the fee ATAs, for one hour market. */
export interface PmMarketAccounts {
  market: Address;
  yesMint: Address;
  noMint: Address;
  vault: Address;
  daoUsdc: Address;
  creatorUsdc: Address;
}

export async function pmMarketAccounts(p: { pm?: Address; mint: Address; market: Address; marketCreator: Address }): Promise<PmMarketAccounts> {
  const pm = p.pm ?? PMAMM_PROGRAM_ADDRESS;
  const m = enc.encode(p.market) as Uint8Array;
  return {
    market: p.market,
    yesMint: await pda(pm, [utf8("yes_mint"), m]),
    noMint: await pda(pm, [utf8("no_mint"), m]),
    vault: await pda(pm, [utf8("vault"), m]),
    daoUsdc: await ata(PMAMM_PROTOCOL_DAO, p.mint),
    creatorUsdc: await ata(p.marketCreator, p.mint),
  };
}

/**
 * A symbol's lookup table: the accounts every hour of that symbol shares (PRD v2 §5.4).
 * Hour accounts (book, pm markets, mints, vaults) change hourly and stay out of it.
 */
export async function symbolLookupTableAddresses(p: { programs: Programs; mint: Address; symbol: string; marketCreator: Address }): Promise<Address[]> {
  const pm = p.programs.pm ?? PMAMM_PROGRAM_ADDRESS;
  const r = p.programs.router;
  const sim = p.programs.sim;
  return [
    ...new Set([
      r,
      sim,
      pm,
      p.mint,
      await pda(r, [utf8("config")]),
      await hourConfigAddress(r),
      await pda(sim, [utf8("config")]),
      await pda(sim, [utf8("vault")]),
      await pda(sim, [utf8("market"), symbolBytes(p.symbol)]),
      await ata(PMAMM_PROTOCOL_DAO, p.mint),
      await ata(p.marketCreator, p.mint),
      TOKEN_PROGRAM_ADDRESS,
      ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
      SYSTEM_PROGRAM_ADDRESS,
      COMPUTE_BUDGET_PROGRAM_ADDRESS,
    ]),
  ];
}

export interface TakeHourParams {
  programs: Programs;
  mint: Address;
  hourBook: Address;
  updown: PmMarketAccounts;
  user: TransactionSigner;
  nonce: bigint;
  side: "UP" | "DOWN";
  amount: bigint;
  minOut: bigint;
}

/** A CU limit, then `take_hour`. */
export async function buildTakeHour(p: TakeHourParams): Promise<{ position: Address; instructions: Instruction[] }> {
  const r = p.programs.router;
  const position = await hourPositionAddress(r, p.user.address, p.hourBook, p.nonce);
  const ix = await router.getTakeHourInstructionAsync(
    {
      user: p.user,
      config: await pda(r, [utf8("config")]),
      hourConfig: await hourConfigAddress(r),
      hourBook: p.hourBook,
      position,
      userUsdc: await ata(p.user.address, p.mint),
      mint: p.mint,
      pmProgram: p.programs.pm ?? PMAMM_PROGRAM_ADDRESS,
      pmMarket: p.updown.market,
      yesMint: p.updown.yesMint,
      noMint: p.updown.noMint,
      pmVault: p.updown.vault,
      escrowUsdc: await ata(position, p.mint),
      escrowYes: await ata(position, p.updown.yesMint),
      escrowNo: await ata(position, p.updown.noMint),
      daoUsdc: p.updown.daoUsdc,
      creatorUsdc: p.updown.creatorUsdc,
      nonce: p.nonce,
      side: p.side === "UP" ? router.Side.Up : router.Side.Down,
      amount: p.amount,
      minOut: p.minOut,
    },
    { programAddress: r },
  );
  return { position, instructions: [getSetComputeUnitLimitInstruction({ units: TAKE_HOUR_CU_LIMIT }), ix] };
}

/** Permissionless `claim_hour` (the claimer worker sends it). */
export async function buildClaimHour(p: {
  programs: Programs;
  mint: Address;
  hourBook: Address;
  updown: PmMarketAccounts;
  caller: TransactionSigner;
  user: Address;
  position: Address;
}): Promise<Instruction> {
  const r = p.programs.router;
  return router.getClaimHourInstruction(
    {
      caller: p.caller,
      config: await pda(r, [utf8("config")]),
      hourBook: p.hourBook,
      position: p.position,
      user: p.user,
      userUsdc: await ata(p.user, p.mint),
      mint: p.mint,
      pmProgram: p.programs.pm ?? PMAMM_PROGRAM_ADDRESS,
      pmMarket: p.updown.market,
      yesMint: p.updown.yesMint,
      noMint: p.updown.noMint,
      pmVault: p.updown.vault,
      escrowUsdc: await ata(p.position, p.mint),
      escrowYes: await ata(p.position, p.updown.yesMint),
      escrowNo: await ata(p.position, p.updown.noMint),
    },
    { programAddress: r },
  );
}

export interface OpenRefundedParams extends Omit<OpenTradeParams, "moment"> {
  programs: Programs;
  mint: Address;
  symbol: string;
  marketCreator: Address;
  hourBook: Address;
  /** The hour's touch market for this side (touch-down for UP, touch-up for DOWN). */
  touchMarket: Address;
}

/**
 * A CU limit, `open_event_trade` on the touch market, then `register_refunded_trade` in the
 * same transaction (any failed check reverts the open).
 */
export async function buildOpenRefundedTrade(
  p: OpenRefundedParams,
): Promise<{ trade: Address; position: Address; link: Address; moment: MomentAccounts; instructions: Instruction[] }> {
  const moment = await momentAccounts({ programs: p.programs, mint: p.mint, symbol: p.symbol, pmMarket: p.touchMarket, marketCreator: p.marketCreator });
  const open = await buildOpenEventTrade({ ...p, moment });
  const r = p.programs.router;
  const link = await refundLinkAddress(r, open.trade);
  const reg = router.getRegisterRefundedTradeInstruction(
    {
      user: p.user,
      hourConfig: await hourConfigAddress(r),
      hourBook: p.hourBook,
      trade: open.trade,
      simMarket: moment.simMarket,
      simPosition: open.position,
      link,
    },
    { programAddress: r },
  );
  // buildOpenEventTrade's CU limit stays first; the register check is small.
  return { trade: open.trade, position: open.position, link, moment, instructions: [...open.instructions, reg] };
}


// ─── v4: cover for positions that are already open ──────────────────────────────────────

/** `["cover", position, hour_book]`. */
export const coverAddress = (routerProgram: Address, position: Address, hourBook: Address) =>
  pda(routerProgram, [utf8("cover"), enc.encode(position) as Uint8Array, enc.encode(hourBook) as Uint8Array]);

/** `protect_position`: the swap on a far touch market alone can pass 500k CU on devnet. */
export const PROTECT_CU_LIMIT = 1_400_000;

export interface ProtectPositionParams {
  programs: Programs;
  mint: Address;
  hourBook: Address;
  simMarket: Address;
  /** The user's open sim position (from anywhere, not only desk.sol's Trade tab). */
  simPosition: Address;
  /** The window's touch market for the position's side. */
  touch: PmMarketAccounts;
  user: TransactionSigner;
  premium: bigint;
  minYesOut: bigint;
}

/** A CU limit, then `protect_position`. */
export async function buildProtectPosition(p: ProtectPositionParams): Promise<{ cover: Address; instructions: Instruction[] }> {
  const r = p.programs.router;
  const cover = await coverAddress(r, p.simPosition, p.hourBook);
  const ix = await router.getProtectPositionInstructionAsync(
    {
      user: p.user,
      config: await pda(r, [utf8("config")]),
      hourConfig: await hourConfigAddress(r),
      hourBook: p.hourBook,
      simMarket: p.simMarket,
      simPosition: p.simPosition,
      cover,
      userUsdc: await ata(p.user.address, p.mint),
      mint: p.mint,
      pmProgram: p.programs.pm ?? PMAMM_PROGRAM_ADDRESS,
      pmMarket: p.touch.market,
      yesMint: p.touch.yesMint,
      noMint: p.touch.noMint,
      pmVault: p.touch.vault,
      escrowUsdc: await ata(cover, p.mint),
      escrowYes: await ata(cover, p.touch.yesMint),
      escrowNo: await ata(cover, p.touch.noMint),
      daoUsdc: p.touch.daoUsdc,
      creatorUsdc: p.touch.creatorUsdc,
      premium: p.premium,
      minYesOut: p.minYesOut,
    },
    { programAddress: r },
  );
  return { cover, instructions: [getSetComputeUnitLimitInstruction({ units: PROTECT_CU_LIMIT }), ix] };
}

/** Permissionless `claim_cover` (the claimer worker sends it). */
export async function buildClaimCover(p: {
  programs: Programs;
  mint: Address;
  touch: PmMarketAccounts;
  caller: TransactionSigner;
  user: Address;
  cover: Address;
}): Promise<Instruction> {
  const r = p.programs.router;
  return router.getClaimCoverInstruction(
    {
      caller: p.caller,
      config: await pda(r, [utf8("config")]),
      cover: p.cover,
      user: p.user,
      userUsdc: await ata(p.user, p.mint),
      mint: p.mint,
      pmProgram: p.programs.pm ?? PMAMM_PROGRAM_ADDRESS,
      pmMarket: p.touch.market,
      yesMint: p.touch.yesMint,
      noMint: p.touch.noMint,
      pmVault: p.touch.vault,
      escrowUsdc: await ata(p.cover, p.mint),
      escrowYes: await ata(p.cover, p.touch.yesMint),
      escrowNo: await ata(p.cover, p.touch.noMint),
    },
    { programAddress: r },
  );
}
