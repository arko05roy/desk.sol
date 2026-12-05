/**
 * S3: touch markets seeded by a holder vault (PRD-stocks §3.3). Same steps as the LP key's
 * (lp.ts), made through `desk_vault.pm_lp` as the vault's LP PDA, so everything returned is
 * swept into the vault's buffer; `close_seed` then books the result on chain as refund costs
 * earned (≥ 0) or refunds paid (< 0).
 */
import { AccountRole, address, getAddressEncoder, getProgramDerivedAddress, type Address, type Instruction, type KeyPairSigner } from "@solana/kit";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { vault } from "@desk/sdk";
import { PMAMM_PROGRAM_ID, VAULT_DEFAULTS } from "@desk/shared";
import type { PmAmmVenue } from "@desk/venues";
import { log } from "../lib/chain.js";
import { fromWeb3, rpc, send } from "../lib/kit.js";

const programAddress = address(process.env.DESK_VAULT_PROGRAM_ID || VAULT_DEFAULTS.programId);
const PM = address(PMAMM_PROGRAM_ID);
const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const enc = getAddressEncoder();
const W = AccountRole.WRITABLE;
const R = AccountRole.READONLY;
const DISC = {
  withdraw: [149, 158, 33, 185, 47, 243, 253, 31],
  redeem: [157, 102, 125, 192, 31, 48, 165, 114],
  claimWinnings: [161, 215, 24, 59, 14, 236, 242, 221],
  claimResiduals: [245, 137, 197, 230, 204, 93, 183, 28],
} as const;

export interface VaultLpCtx {
  pm: PmAmmVenue;
  keeper?: KeyPairSigner;
}

interface Seeded {
  vault: Address;
  buffer: Address;
  lp: Address;
  record: Address;
  market: Address;
}

/** The vault that seeded `market`, if one did (its SeedRecord exists). */
export async function vaultSeeded(symbol: string, marketB58: string): Promise<Seeded | null> {
  const sym = new Uint8Array(16);
  sym.set(new TextEncoder().encode(symbol));
  const pda = async (seeds: Parameters<typeof getProgramDerivedAddress>[0]["seeds"]) => (await getProgramDerivedAddress({ programAddress, seeds }))[0];
  const market = address(marketB58);
  const v = await pda(["vault", sym]);
  const record = await pda(["seed", enc.encode(v), enc.encode(market)]);
  const acc = await rpc().getAccountInfo(record, { encoding: "base64" }).send();
  if (!acc.value) return null;
  return { vault: v, buffer: await pda(["buffer", sym]), lp: await pda(["lp", enc.encode(v)]), record, market };
}

const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
const u128 = (n: bigint) => {
  const b = new Uint8Array(16);
  const dv = new DataView(b.buffer);
  dv.setBigUint64(0, n & ((1n << 64n) - 1n), true);
  dv.setBigUint64(8, n >> 64n, true);
  return b;
};
const cat = (...parts: (readonly number[] | Uint8Array)[]) => Uint8Array.from(parts.flatMap((p) => [...p]));

async function balance(a: PublicKey, conn: PmAmmVenue["connection"]): Promise<bigint> {
  try {
    return BigInt((await conn.getTokenAccountBalance(a, "confirmed")).value.amount);
  } catch {
    return 0n;
  }
}

async function state(ctx: VaultLpCtx, s: Seeded) {
  const market = new PublicKey(s.market);
  const lp = new PublicKey(s.lp);
  const m = await ctx.pm.fetchMarket(market);
  const pos = await ctx.pm.client.fetchLpPosition(market, lp);
  const conn = ctx.pm.connection;
  const lpYes = getAssociatedTokenAddressSync(m.yesMint, lp, true);
  const lpNo = getAssociatedTokenAddressSync(m.noMint, lp, true);
  const pmPda = async (seeds: Parameters<typeof getProgramDerivedAddress>[0]["seeds"]) => (await getProgramDerivedAddress({ programAddress: PM, seeds }))[0];
  return {
    m,
    lpYes,
    lpNo,
    lpUsdc: getAssociatedTokenAddressSync(m.collateralMint, lp, true),
    lpPos: await pmPda(["lp", enc.encode(s.market), enc.encode(s.lp)]),
    pmVault: await pmPda(["vault", enc.encode(s.market)]),
    shares: pos ? BigInt(pos.shares.toString()) : 0n,
    excess: pos ? BigInt(pos.excessYes?.toString() ?? "0") + BigInt(pos.excessNo?.toString() ?? "0") : 0n,
    yes: await balance(lpYes, conn),
    no: await balance(lpNo, conn),
  };
}
type St = Awaited<ReturnType<typeof state>>;

async function pmLp(ctx: VaultLpCtx, s: Seeded, st: St, data: Uint8Array, rest: Instruction["accounts"], pre: Instruction[] = []): Promise<string> {
  const keeper = ctx.keeper!;
  const base = await vault.getPmLpInstructionAsync(
    {
      keeper,
      vault: s.vault,
      lp: s.lp,
      market: s.market,
      buffer: s.buffer,
      lpUsdc: address(st.lpUsdc.toBase58()),
      usdcMint: address(st.m.collateralMint.toBase58()),
      tokenProgram: TOKEN,
      data,
    },
    { programAddress },
  );
  const ix: Instruction = { ...base, accounts: [...base.accounts!, ...(rest ?? [])] };
  return send([...pre, ix], keeper);
}

const a = (p: PublicKey) => address(p.toBase58());

/** Before the end: withdraw the LP, redeem matched pairs. */
export async function vaultWithdraw(ctx: VaultLpCtx, s: Seeded): Promise<void> {
  let st = await state(ctx, s);
  const mint = a(st.m.collateralMint);
  if (st.shares > 0n) {
    const keeperPk = new PublicKey(ctx.keeper!.address);
    const atas = [st.m.yesMint, st.m.noMint].map((mt) =>
      fromWeb3(createAssociatedTokenAccountIdempotentInstruction(keeperPk, getAssociatedTokenAddressSync(mt, new PublicKey(s.lp), true), new PublicKey(s.lp), mt), [ctx.keeper!]),
    );
    const tx = await pmLp(
      ctx,
      s,
      st,
      cat(DISC.withdraw, u128(st.shares)),
      [
        { address: s.lp, role: W },
        { address: s.market, role: W },
        { address: mint, role: R },
        { address: a(st.m.yesMint), role: W },
        { address: a(st.m.noMint), role: W },
        { address: st.lpPos, role: W },
        { address: a(st.lpYes), role: W },
        { address: a(st.lpNo), role: W },
        { address: TOKEN, role: R },
      ],
      atas,
    );
    log("vault-lp", "withdrawn", { market: s.market, shares: st.shares.toString(), tx });
    st = await state(ctx, s);
  }
  const pairs = st.yes < st.no ? st.yes : st.no;
  if (pairs > 0n) {
    const tx = await pmLp(ctx, s, st, cat(DISC.redeem, u64(pairs)), redeemAccounts(s, st, R));
    log("vault-lp", "redeemed", { market: s.market, pairs: pairs.toString(), tx });
  }
}

function redeemAccounts(s: Seeded, st: St, marketRole: AccountRole): Instruction["accounts"] {
  return [
    { address: s.lp, role: W },
    { address: s.market, role: marketRole },
    { address: a(st.m.collateralMint), role: R },
    { address: a(st.m.yesMint), role: W },
    { address: a(st.m.noMint), role: W },
    { address: st.pmVault, role: W },
    { address: a(st.lpYes), role: W },
    { address: a(st.lpNo), role: W },
    { address: a(st.lpUsdc), role: W },
    { address: TOKEN, role: R },
  ];
}

/** After resolution: claim residuals and winnings, then book and close the seed. True when done. */
export async function vaultReclaim(ctx: VaultLpCtx, s: Seeded): Promise<boolean> {
  let st = await state(ctx, s);
  if (!st.m.resolved) return false;
  if (st.shares > 0n) {
    await vaultWithdraw(ctx, s);
    st = await state(ctx, s);
  }
  if (st.excess > 0n) {
    await pmLp(ctx, s, st, Uint8Array.from(DISC.claimResiduals), [
      { address: s.lp, role: R },
      { address: s.market, role: W },
      { address: a(st.m.yesMint), role: W },
      { address: a(st.m.noMint), role: W },
      { address: st.lpPos, role: W },
      { address: a(st.lpYes), role: W },
      { address: a(st.lpNo), role: W },
      { address: TOKEN, role: R },
    ]);
    st = await state(ctx, s);
  }
  // winning_side: 1 YES, 2 NO.
  const win = st.m.winningSide === 1 ? st.yes : st.m.winningSide === 2 ? st.no : 0n;
  if (win > 0n) await pmLp(ctx, s, st, cat(DISC.claimWinnings, u64(win)), redeemAccounts(s, st, R));

  const keeper = ctx.keeper!;
  const ix = await vault.getCloseSeedInstructionAsync({ keeper, vault: s.vault, record: s.record, market: s.market }, { programAddress });
  const tx = await send([ix], keeper);
  const v = await vault.fetchVault(rpc(), s.vault);
  log("vault-lp", "seed closed", {
    market: s.market,
    tx,
    refundsPaidTotal: v.data.refundsPaidTotal.toString(),
    refundFeesTotal: v.data.refundFeesTotal.toString(),
  });
  return true;
}
