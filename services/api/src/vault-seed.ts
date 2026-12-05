/**
 * S3 (PRD-stocks §3.3): the holder vault seeds its symbol's touch markets.
 *
 * `vaultSeedIx` returns the `desk_vault.pm_lp(deposit_liquidity)` instruction that seeds a new
 * touch market from the vault's buffer, or null when the vault can't (no keeper key, or the
 * seed is above VAULT_SEED_MAX_BPS of the buffer). Null means the caller falls back to the
 * market creator's own USDC, so refunds still work on symbols nobody holds.
 *
 * The vault's LP is the system-owned PDA ["lp", vault]: it pays the LP position's rent, so it
 * is kept topped up with SOL, and it needs a USDC account. `prepareLp` does both, idempotently.
 */
import {
  type ReadonlyUint8Array,
  address,
  AccountRole,
  createSignerFromKeyPair,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
} from "@solana/kit";
import { associatedTokenAddress, buildCreateMomentLookupTable, vault } from "@desk/sdk";
import { PMAMM_PROGRAM_ID, VAULT_DEFAULTS } from "@desk/shared";
import type { Deps } from "./deps.js";
import { sendSigned } from "./send.js";

const programAddress = address(process.env.DESK_VAULT_PROGRAM_ID || VAULT_DEFAULTS.programId);
const PM = address(PMAMM_PROGRAM_ID);
const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const SYSTEM = address("11111111111111111111111111111111");
const MPL = address("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const RENT = address("SysvarRent111111111111111111111111111111111");
const ATA_PROGRAM = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const DEPOSIT = [245, 99, 59, 25, 151, 71, 233, 249];
/** PRD §3.2 caps: a seed is at most this share of the buffer. */
export const VAULT_SEED_MAX_BPS = Number(process.env.VAULT_SEED_MAX_BPS ?? 2_000);
/** The LP PDA keeps at least this much SOL for LP-position rent. */
const LP_MIN_LAMPORTS = 20_000_000n;
const enc = getAddressEncoder();

export async function vaultAddresses(symbol: string) {
  const sym = new Uint8Array(16);
  sym.set(new TextEncoder().encode(symbol));
  const pda = async (seeds: (string | Uint8Array | ReadonlyUint8Array)[], program = programAddress) => (await getProgramDerivedAddress({ programAddress: program, seeds })).at(0) as Address;
  const v = await pda(["vault", sym]);
  return { vault: v, buffer: await pda(["buffer", sym]), lp: await pda(["lp", enc.encode(v)]), config: await pda(["config"]) };
}

export async function seedRecordAddress(vaultAddr: Address, market: Address): Promise<Address> {
  return (await getProgramDerivedAddress({ programAddress, seeds: ["seed", enc.encode(vaultAddr), enc.encode(market)] as never }))[0];
}

/** Every vault-seed transaction's constant accounts, in one table created once. */
async function staticTable(deps: Deps): Promise<Record<Address, Address[]>> {
  const { config } = await vaultAddresses("NVDA");
  const addresses = [MPL, SYSTEM, TOKEN, RENT, config, address(deps.config.mint)];
  const key = `alt:vault-seed:${addresses.join(",").length}:${addresses.at(-1)}`;
  let table = (await deps.redis.get(key)) as Address | null;
  if (!table) {
    const signer = await createSignerFromKeyPair(deps.config.creator!.keyPair);
    const recentSlot = await deps.chain.rpc.getSlot({ commitment: "finalized" }).send();
    const built = await buildCreateMomentLookupTable({ authority: signer, payer: signer, recentSlot, addresses });
    await sendSigned(deps.chain, built.instructions, signer);
    const slot = await deps.chain.rpc.getSlot({ commitment: "confirmed" }).send();
    for (let i = 0; i < 20 && (await deps.chain.rpc.getSlot({ commitment: "confirmed" }).send()) <= slot; i++) await new Promise((r) => setTimeout(r, 300));
    table = built.lookupTable;
    await deps.redis.set(key, table);
  }
  return { [table]: addresses };
}

export interface VaultSeed {
  ix: Instruction;
  keeper: Awaited<ReturnType<typeof createSignerFromKeyPair>>;
  tables: Record<Address, Address[]>;
  vault: Address;
}

/** The vault's seed instruction for `market`, or null to fall back to the creator. */
export async function vaultSeedIx(deps: Deps, symbol: string, market: Address, seed: bigint): Promise<VaultSeed | null> {
  if (!deps.config.keeper || process.env.VAULT_SEEDS_REFUNDS === "0") return null;
  const a = await vaultAddresses(symbol);
  const buf = await deps.chain.rpc.getTokenAccountBalance(a.buffer).send().catch(() => null);
  const buffer = buf ? BigInt(buf.value.amount) : 0n;
  if (seed * 10_000n > buffer * BigInt(VAULT_SEED_MAX_BPS)) return null;

  const keeper = await createSignerFromKeyPair(deps.config.keeper.keyPair);
  const mint = address(deps.config.mint);
  const lpUsdc = await associatedTokenAddress(a.lp, mint);
  await prepareLp(deps, keeper, a.lp, lpUsdc, mint);

  const pda = async (seeds: (string | Uint8Array | ReadonlyUint8Array)[]) => (await getProgramDerivedAddress({ programAddress: PM, seeds }))[0];
  const pmVault = await pda(["vault", enc.encode(market)]);
  const lpPos = await pda(["lp", enc.encode(market), enc.encode(a.lp)]);
  const data = new Uint8Array(16);
  data.set(DEPOSIT);
  new DataView(data.buffer).setBigUint64(8, seed, true);
  const base = await vault.getPmLpInstructionAsync(
    { keeper, vault: a.vault, lp: a.lp, market, buffer: a.buffer, lpUsdc, usdcMint: mint, tokenProgram: TOKEN, data },
    { programAddress },
  );
  const W = AccountRole.WRITABLE;
  const R = AccountRole.READONLY;
  const ix: Instruction = {
    ...base,
    accounts: [
      ...base.accounts!,
      { address: a.lp, role: W },
      { address: market, role: W },
      { address: mint, role: R },
      { address: pmVault, role: W },
      { address: lpUsdc, role: W },
      { address: lpPos, role: W },
      { address: SYSTEM, role: R },
      { address: TOKEN, role: R },
    ],
  };
  return { ix, keeper, tables: await staticTable(deps), vault: a.vault };
}

async function prepareLp(deps: Deps, keeper: VaultSeed["keeper"], lp: Address, lpUsdc: Address, mint: Address): Promise<void> {
  const [sol, ata] = await Promise.all([
    deps.chain.rpc.getBalance(lp).send(),
    deps.chain.rpc.getAccountInfo(lpUsdc, { encoding: "base64" }).send(),
  ]);
  const ixs: Instruction[] = [];
  if (sol.value < LP_MIN_LAMPORTS) {
    // System program Transfer: u32 index 2 + u64 lamports.
    const data = new Uint8Array(12);
    const dv = new DataView(data.buffer);
    dv.setUint32(0, 2, true);
    dv.setBigUint64(4, 2n * LP_MIN_LAMPORTS - sol.value, true);
    ixs.push({
      programAddress: SYSTEM,
      accounts: [
        { address: keeper.address, role: AccountRole.WRITABLE_SIGNER, signer: keeper },
        { address: lp, role: AccountRole.WRITABLE },
      ],
      data,
    } as Instruction);
  }
  if (!ata.value) {
    // Associated Token Account program CreateIdempotent (1).
    ixs.push({
      programAddress: ATA_PROGRAM,
      accounts: [
        { address: keeper.address, role: AccountRole.WRITABLE_SIGNER, signer: keeper },
        { address: lpUsdc, role: AccountRole.WRITABLE },
        { address: lp, role: AccountRole.READONLY },
        { address: mint, role: AccountRole.READONLY },
        { address: SYSTEM, role: AccountRole.READONLY },
        { address: TOKEN, role: AccountRole.READONLY },
      ],
      data: new Uint8Array([1]),
    } as Instruction);
  }
  if (ixs.length) await sendSigned(deps.chain, ixs, keeper);
}
