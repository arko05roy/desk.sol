/**
 * Builders for the event-trade open transaction and its per-moment address lookup table
 * (PRD §6.4, D4). Shared by the market-creator worker (creates the ALT) and the API's
 * `/trades/build` (compiles the user's v0 transaction against it).
 */
import {
  address,
  getAddressEncoder,
  getProgramDerivedAddress,
  getU64Encoder,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import {
  findAddressLookupTablePda,
  getCreateLookupTableInstruction,
  getExtendLookupTableInstruction,
} from "@solana-program/address-lookup-table";
import { getSetComputeUnitLimitInstruction } from "@solana-program/compute-budget";
import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS, findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import * as router from "./generated/router/index.js";

export const PMAMM_PROGRAM_ADDRESS = address("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
/** pm-AMM protocol fee wallet (`PROTOCOL_DAO` in @pm-amm/sdk). */
export const PMAMM_PROTOCOL_DAO = address("4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph");
export const SYSTEM_PROGRAM_ADDRESS = address("11111111111111111111111111111111");
export const COMPUTE_BUDGET_PROGRAM_ADDRESS = address("ComputeBudget111111111111111111111111111111");
/** The pm-AMM swap alone measured > 370k CU on devnet; the whole open stays well under this. */
export const OPEN_CU_LIMIT = 1_400_000;

const enc = getAddressEncoder();
const u64 = (n: bigint) => getU64Encoder().encode(n);
const utf8 = (s: string) => new TextEncoder().encode(s);

function padded(s: string, len: number): Uint8Array {
  const b = utf8(s);
  if (b.length > len) throw new RangeError(`"${s}" is longer than ${len} bytes`);
  const out = new Uint8Array(len);
  out.set(b);
  return out;
}

/** Moment id as the 32-byte zero-padded seed the router stores. */
export const momentIdBytes = (momentId: string) => padded(momentId, 32);

async function pda(programAddress: Address, seeds: Uint8Array[]): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress, seeds }))[0];
}

export interface Programs {
  router: Address;
  sim: Address;
  pm?: Address;
}

/** Every account an open needs that is the same for all users of one moment. */
export interface MomentAccounts {
  programs: Required<Programs>;
  mint: Address;
  routerConfig: Address;
  simConfig: Address;
  simVault: Address;
  simMarket: Address;
  pmMarket: Address;
  yesMint: Address;
  noMint: Address;
  pmVault: Address;
  daoUsdc: Address;
  creatorUsdc: Address;
}

export async function momentAccounts(p: {
  programs: Programs;
  mint: Address;
  symbol: string;
  pmMarket: Address;
  /** pm-AMM market authority (our resolver key); receives half the swap fee. */
  marketCreator: Address;
}): Promise<MomentAccounts> {
  const pm = p.programs.pm ?? PMAMM_PROGRAM_ADDRESS;
  const m = enc.encode(p.pmMarket) as Uint8Array;
  const ata = async (owner: Address) =>
    (await findAssociatedTokenPda({ owner, mint: p.mint, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];
  return {
    programs: { router: p.programs.router, sim: p.programs.sim, pm },
    mint: p.mint,
    routerConfig: await pda(p.programs.router, [utf8("config")]),
    simConfig: await pda(p.programs.sim, [utf8("config")]),
    simVault: await pda(p.programs.sim, [utf8("vault")]),
    simMarket: await pda(p.programs.sim, [utf8("market"), padded(p.symbol, 16)]),
    pmMarket: p.pmMarket,
    yesMint: await pda(pm, [utf8("yes_mint"), m]),
    noMint: await pda(pm, [utf8("no_mint"), m]),
    pmVault: await pda(pm, [utf8("vault"), m]),
    daoUsdc: await ata(PMAMM_PROTOCOL_DAO),
    creatorUsdc: await ata(p.marketCreator),
  };
}

/** What goes in a moment's lookup table: the shared accounts plus every program touched. */
export function momentLookupTableAddresses(m: MomentAccounts): Address[] {
  const all = [
    m.programs.router,
    m.programs.sim,
    m.programs.pm,
    m.mint,
    m.routerConfig,
    m.simConfig,
    m.simVault,
    m.simMarket,
    m.pmMarket,
    m.yesMint,
    m.noMint,
    m.pmVault,
    m.daoUsdc,
    m.creatorUsdc,
    TOKEN_PROGRAM_ADDRESS,
    ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
    SYSTEM_PROGRAM_ADDRESS,
    COMPUTE_BUDGET_PROGRAM_ADDRESS,
  ];
  return [...new Set(all)];
}

/** Create + extend instructions for a moment's ALT. Send them, then wait one slot before use. */
export async function buildCreateMomentLookupTable(p: {
  authority: TransactionSigner;
  payer: TransactionSigner;
  recentSlot: bigint;
  addresses: Address[];
}): Promise<{ lookupTable: Address; instructions: Instruction[] }> {
  const [lookupTable, bump] = await findAddressLookupTablePda({
    authority: p.authority.address,
    recentSlot: p.recentSlot,
  });
  const create = getCreateLookupTableInstruction({
    address: [lookupTable, bump],
    authority: p.authority,
    payer: p.payer,
    recentSlot: p.recentSlot,
    bump,
  });
  const extend = getExtendLookupTableInstruction({
    address: lookupTable,
    authority: p.authority,
    payer: p.payer,
    addresses: p.addresses,
  });
  return { lookupTable, instructions: [create, extend] };
}

/** Per-user accounts of one trade. */
export async function tradeAccounts(m: MomentAccounts, user: Address, momentId: string, nonce: bigint) {
  const u = enc.encode(user) as Uint8Array;
  const trade = await pda(m.programs.router, [utf8("trade"), u, momentIdBytes(momentId), u64(nonce) as Uint8Array]);
  const position = await pda(m.programs.sim, [utf8("position"), u, u64(nonce) as Uint8Array]);
  const ata = async (owner: Address, mint: Address) =>
    (await findAssociatedTokenPda({ owner, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];
  return {
    trade,
    position,
    userUsdc: await ata(user, m.mint),
    escrowUsdc: await ata(trade, m.mint),
    escrowYes: await ata(trade, m.yesMint),
    escrowNo: await ata(trade, m.noMint),
  };
}

export interface OpenTradeParams {
  moment: MomentAccounts;
  user: TransactionSigner;
  momentId: string;
  nonce: bigint;
  side: "UP" | "DOWN";
  margin: bigint;
  leverageBps: number;
  premium: bigint;
  minYesOut: bigint;
  maxLoss: bigint;
  /** Unix seconds. */
  windowClose: bigint;
}

/** The instructions of one event-trade open: a CU limit, then `open_event_trade`. */
export async function buildOpenEventTrade(p: OpenTradeParams): Promise<{ trade: Address; position: Address; instructions: Instruction[] }> {
  const m = p.moment;
  const t = await tradeAccounts(m, p.user.address, p.momentId, p.nonce);
  const open = await router.getOpenEventTradeInstructionAsync(
    {
      user: p.user,
      config: m.routerConfig,
      trade: t.trade,
      userUsdc: t.userUsdc,
      mint: m.mint,
      simProgram: m.programs.sim,
      simConfig: m.simConfig,
      simMarket: m.simMarket,
      simPosition: t.position,
      simVault: m.simVault,
      pmProgram: m.programs.pm,
      pmMarket: m.pmMarket,
      yesMint: m.yesMint,
      noMint: m.noMint,
      pmVault: m.pmVault,
      escrowUsdc: t.escrowUsdc,
      escrowYes: t.escrowYes,
      escrowNo: t.escrowNo,
      daoUsdc: m.daoUsdc,
      creatorUsdc: m.creatorUsdc,
      nonce: p.nonce,
      momentId: momentIdBytes(p.momentId),
      side: p.side === "UP" ? router.Side.Up : router.Side.Down,
      margin: p.margin,
      leverageBps: p.leverageBps,
      premium: p.premium,
      minYesOut: p.minYesOut,
      maxLoss: p.maxLoss,
      windowClose: p.windowClose,
    },
    { programAddress: m.programs.router },
  );
  return {
    trade: t.trade,
    position: t.position,
    instructions: [getSetComputeUnitLimitInstruction({ units: OPEN_CU_LIMIT }), open],
  };
}

/** The owner's associated token account for a mint (SPL Token). */
export async function associatedTokenAddress(owner: Address, mint: Address): Promise<Address> {
  return (await findAssociatedTokenPda({ owner, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];
}
