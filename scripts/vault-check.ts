/**
 * S2 gate (PRD-stocks §7) on devnet, one symbol (NVDA by default), admin as the holder:
 *   buy $20 of NVDAx → Earn (deposit) → vault-keeper tick: buffer seeded + short opened,
 *   I5 (short within 2% of tokens × mark) → withdraw all → tokens + USDC back, I6 (the
 *   holder's value ≈ cost) → keeper tick: short closed.
 *
 *   pnpm tsx scripts/vault-check.ts [SYMBOL]
 */
import "dotenv/config";
import { AccountRole, address, type Address, type Instruction } from "@solana/kit";
import {
  associatedTokenAddress,
  sim,
  spot,
  spotPdas,
  token2022Ata,
  TOKEN_2022_PROGRAM_ADDRESS,
  vault,
  vaultNav,
  vaultShortValue,
  vaultTokenValue,
  vaultValueOf,
  vaultHedgeDriftBps,
} from "@desk/sdk";
import { MUSDC_MINT_DEVNET, SPOT_DEFAULTS, VAULT_DEFAULTS } from "@desk/shared";
import { PhoenixClient, toPriceE8 } from "@desk/venues";
import { allVaults, vaultKeeper } from "@desk/workers";
import { loadSigner } from "./lib/keys.js";
import { rpc, send } from "./lib/kit.js";

const SYM = (process.argv[2] ?? "NVDA").toUpperCase();
const spotProgram = address(process.env.DESK_SPOT_PROGRAM_ID || SPOT_DEFAULTS.programId);
const programAddress = address(process.env.DESK_VAULT_PROGRAM_ID || VAULT_DEFAULTS.programId);
const simProgram = address(process.env.DESK_PERP_SIM_PROGRAM_ID || sim.DESK_PERP_SIM_PROGRAM_ADDRESS);
const usdcMint = address(process.env.MUSDC_MINT ?? MUSDC_MINT_DEVNET);
const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const [admin, oracle, keeper] = await Promise.all([loadSigner("admin"), loadSigner("oracle"), loadSigner("keeper")]);
const phx = new PhoenixClient();
const mem = new Map<string, string>();
const ctx = { simProgram, mint: usdcMint, keeper, oracle, now: () => new Date(), redis: { get: async (k: string) => mem.get(k) ?? null, set: async (k: string, v: string) => (mem.set(k, v), "OK" as const) } };

const bal = async (a: Address) => BigInt((await rpc.getTokenAccountBalance(a).send().catch(() => ({ value: { amount: "0" } }))).value.amount);
const fail: string[] = [];
const check = (ok: boolean, what: string) => (console.log(`${ok ? "  ✓" : "  ✗"} ${what}`), ok || fail.push(what));

async function post(market: Address): Promise<{ ix: Instruction; mark: bigint }> {
  const st = (await phx.latestStats()).find((x) => x.symbol === SYM)!;
  const [config] = await sim.findConfigPda({ programAddress: simProgram });
  const mark = toPriceE8(st.mark_price);
  const ix = sim.getPostPricesInstruction(
    { oracleAuthority: oracle, config, prices: [{ priceE8: mark, publishTs: BigInt(Math.floor(Number(st.timestamp_ms) / 1000)), sourceSlot: 0n }] },
    { programAddress: simProgram },
  );
  return { ix: { ...ix, accounts: [...ix.accounts, { address: market, role: AccountRole.WRITABLE }] }, mark };
}

const v0 = (await allVaults()).find((v) => v.symbolStr === SYM)!;
const { spotSymbol, mint, reserve } = await spotPdas(spotProgram, SYM);
const userUsdc = await associatedTokenAddress(admin.address, usdcMint);
const userToken = await token2022Ata(admin.address, mint);

// 1. Buy $20.
let p = await post(v0.simMarket);
const buy = await spot.getBuyInstructionAsync(
  { user: admin, spotSymbol, simMarket: v0.simMarket, mint, reserve, usdcMint, userUsdc, userToken, usdcTokenProgram: TOKEN, token2022Program: TOKEN_2022_PROGRAM_ADDRESS, usdcIn: 20_000_000n, minTokensOut: 1n },
  { programAddress: spotProgram },
);
console.log(`buy ${await send([p.ix, buy], admin)}`);
const held = await bal(userToken);
console.log(`holding ${Number(held) / 1e6} ${SYM}x`);

// 2. Earn: deposit all.
const ops = (extra: { shortPosition?: Address }) => ({
  user: admin,
  vault: v0.address,
  simMarket: v0.simMarket,
  mint,
  tokens: v0.tokens,
  buffer: v0.buffer,
  usdcMint,
  userToken,
  userUsdc,
  token2022Program: TOKEN_2022_PROGRAM_ADDRESS,
  usdcTokenProgram: TOKEN,
  ...extra,
});
let v = (await allVaults()).find((x) => x.symbolStr === SYM)!;
p = await post(v0.simMarket);
const dep = await vault.getDepositInstructionAsync({ ...ops({ shortPosition: v.hasShort ? v.shortPosition : undefined }), amount: held, minShares: 1n }, { programAddress });
console.log(`deposit ${await send([p.ix, dep], admin)}`);
const [depPda] = await vault.findDepositorPda({ vault: v0.address, user: admin.address }, { programAddress });
const d1 = (await vault.fetchDepositor(rpc, depPda)).data;
check(d1.tokenClaim >= held, `deposited ${Number(held) / 1e6} tokens, ${Number(d1.shares) / 1e6} shares, cost $${Number(d1.costUsd) / 1e6}`);

// 3. Keeper: seed + hedge.
await vaultKeeper(ctx);
v = (await allVaults()).find((x) => x.symbolStr === SYM)!;
const short = v.hasShort ? (await sim.fetchSimPosition(rpc, v.shortPosition)).data : null;
const tokens = await bal(v.tokens);
const value = vaultTokenValue(tokens, p.mark);
check(!!short, `short open: ${short ? `$${Number(short.notional) / 1e6} notional, entry ${Number(short.entryPriceE8) / 1e8}` : "none"}`);
if (short) {
  const drift = Number(vaultHedgeDriftBps(tokens, short));
  check(drift <= VAULT_DEFAULTS.rebalanceDriftBps, `I5: short size vs ${Number(tokens) / 1e6} tokens held ($${Number(value) / 1e6}): drift ${drift / 100}%`);
}
const buffer = await bal(v.buffer);
console.log(`  buffer $${Number(buffer) / 1e6}, total shares ${Number(v.totalShares) / 1e6}`);

// 4. Withdraw everything.
p = await post(v0.simMarket);
const t0 = await bal(userToken);
const u0 = await bal(userUsdc);
const wd = await vault.getWithdrawInstructionAsync({ ...ops({ shortPosition: v.hasShort ? v.shortPosition : undefined }), shares: d1.shares, minValue: 1n }, { programAddress });
console.log(`withdraw ${await send([p.ix, wd], admin)}`);
const gotT = (await bal(userToken)) - t0;
const gotU = (await bal(userUsdc)) - u0;
const back = vaultTokenValue(gotT, p.mark) + gotU;
const diff = Number(back - d1.costUsd) / Number(d1.costUsd);
check(Math.abs(diff) < 0.01, `back ${Number(gotT) / 1e6} tokens + $${Number(gotU) / 1e6} = $${Number(back) / 1e6} vs cost $${Number(d1.costUsd) / 1e6} (${(diff * 100).toFixed(3)}%)`);

// I6: remaining shares × NAV = assets (the keeper's seed shares are the rest).
v = (await allVaults()).find((x) => x.symbolStr === SYM)!;
const s2 = v.hasShort ? (await sim.fetchMaybeSimPosition(rpc, v.shortPosition)) : null;
const sv = s2?.exists ? vaultShortValue(s2.data, 5, p.mark) : 0n;
const nav = vaultNav(await bal(v.tokens), (await bal(v.buffer)) + v.seededOut, sv, p.mark);
const [kd] = await vault.findDepositorPda({ vault: v.address, user: keeper.address }, { programAddress });
const kdep = await vault.fetchMaybeDepositor(rpc, kd);
const claims = kdep.exists ? vaultValueOf(kdep.data.shares, nav, v.totalShares) : 0n;
check(!kdep.exists || kdep.data.shares === v.totalShares, `I6: keeper (desk seed) holds all ${Number(v.totalShares) / 1e6} remaining shares, worth $${Number(claims) / 1e6} = NAV $${Number(nav) / 1e6}`);

// 5. Keeper closes the now-unneeded short.
await vaultKeeper(ctx);
v = (await allVaults()).find((x) => x.symbolStr === SYM)!;
check(!v.hasShort || (await bal(v.tokens)) > 0n, `short closed after the withdrawal (has_short=${v.hasShort})`);
console.log(`vault: funding ${Number(v.fundingTotal) / 1e6}, fees ${Number(v.feesTotal) / 1e6}, short P&L ${Number(v.shortPnlTotal) / 1e6}`);
console.log(fail.length ? `S2 GATE: FAIL (${fail.join("; ")})` : "S2 GATE: PASS");
process.exit(fail.length ? 1 : 0);
