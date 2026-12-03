/**
 * B2 check (PRD §7): on devnet, create a pm-AMM market, buy YES, wait for the end,
 * resolve YES, claim, and reconcile balances to the 2% fee.
 *
 *   pnpm tsx scripts/pm-smoke.ts                      # 10-minute market (PRD default)
 *   SMOKE_DURATION_S=330 pnpm tsx scripts/pm-smoke.ts  # faster; program minimum is 300 s
 *
 * Roles: admin creates, seeds and resolves the market (it is also the fee-sharing creator).
 * The lp key plays the user.
 */
import "dotenv/config";
import { Connection, PublicKey } from "@solana/web3.js";
import { MUSDC_MINT_DEVNET, PMAMM_FEE_BPS, PMAMM_PROGRAM_ID } from "@desk/shared";
import { PmAmmVenue } from "@desk/venues";
import { fmt, loadKeypair, sendV0, sleep, tokenBalance } from "./lib/web3.js";

const RPC_URL = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const MINT = new PublicKey(process.env.MUSDC_MINT ?? MUSDC_MINT_DEVNET);
const DURATION_S = Number(process.env.SMOKE_DURATION_S ?? 600);
const SEED = 50_000_000n; // 50 mUSDC
const PREMIUM = 10_000_000n; // 10 mUSDC

const admin = loadKeypair("admin");
const user = loadKeypair("lp");
const conn = new Connection(RPC_URL, "confirmed");
const venue = new PmAmmVenue({
  rpcUrl: RPC_URL,
  programId: process.env.PMAMM_PROGRAM_ID ?? PMAMM_PROGRAM_ID,
  collateralMint: MINT.toBase58(),
  authority: admin,
});
const bal = (owner: PublicKey, mint = MINT) => tokenBalance(conn, mint, owner);
const checks: [string, boolean, string][] = [];
const check = (name: string, ok: boolean, detail: string) => {
  checks.push([name, ok, detail]);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}: ${detail}`);
};

console.log(`admin ${admin.publicKey.toBase58()}\nuser  ${user.publicKey.toBase58()}\n`);

// 1. Create + seed.
const endTs = Math.floor(Date.now() / 1000) + DURATION_S;
const created = await venue.createMarket({
  name: `desk smoke ${new Date().toISOString().slice(0, 16)}`,
  endTs,
  initialPriceBps: 2_000,
  seedUsdc: SEED,
});
console.log(`1. created market ${created.market.toBase58()} (id ${created.marketId}) tx ${created.signature}`);
const m = await venue.fetchMarket(created.market);

// 2. Quote + buy YES as the user.
const q = await venue.quoteBuyYes(created.market, PREMIUM);
console.log(`2. quote: ${fmt(PREMIUM)} mUSDC -> ${fmt(q.yesOut)} YES (fee ${fmt(q.feeUsdc)}, min ${fmt(q.minYesOut)})`);
const [userUsdc0, adminUsdc0] = [await bal(user.publicKey), await bal(admin.publicKey)];
const buyIxs = await venue.buildBuyYes({ user: user.publicKey, market: created.market, usdcIn: PREMIUM, minYesOut: q.minYesOut });
const buySig = await sendV0(conn, buyIxs, [user]);
const [userUsdc1, adminUsdc1, userYes] = [await bal(user.publicKey), await bal(admin.publicKey), await bal(user.publicKey, m.yesMint)];
const buyTx = await conn.getTransaction(buySig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
console.log(`   bought, tx ${buySig} (${buyTx?.meta?.computeUnitsConsumed ?? "?"} CU incl. ATA creates)`);

const expectedFee = (PREMIUM * BigInt(PMAMM_FEE_BPS)) / 10_000n;
check("user debited exactly the premium", userUsdc0 - userUsdc1 === PREMIUM, `${fmt(userUsdc0 - userUsdc1)} mUSDC`);
check("fee is 2% of premium", q.feeUsdc === expectedFee, `${fmt(q.feeUsdc)} (expected ${fmt(expectedFee)})`);
check("creator got 50% of fee", adminUsdc1 - adminUsdc0 === expectedFee / 2n, `${fmt(adminUsdc1 - adminUsdc0)} mUSDC`);
check("YES received >= minYesOut", userYes >= q.minYesOut, `${fmt(userYes)} YES`);
check("YES within 0.5% of quote", Number(userYes > q.yesOut ? userYes - q.yesOut : q.yesOut - userYes) / Number(q.yesOut) < 0.005, `quote ${fmt(q.yesOut)}`);

// 3. Wait for end, resolve YES.
const waitS = endTs - Math.floor(Date.now() / 1000) + 5;
console.log(`3. waiting ${waitS}s for market end...`);
await sleep(waitS * 1000);
let resolveSig = "";
for (let i = 0; i < 6 && !resolveSig; i++) {
  try {
    resolveSig = await venue.resolve(created.market, "yes");
  } catch (e) {
    console.log(`   resolve attempt ${i + 1} failed: ${(e as Error).message.slice(0, 120)}`);
    await sleep(5_000);
  }
}
const resolved = await venue.fetchMarket(created.market);
check("market resolved YES", resolved.resolved && resolved.winningSide === 1, `tx ${resolveSig}`);

// 4. Claim.
const claimSig = await sendV0(conn, await venue.buildClaim({ user: user.publicKey, market: created.market }), [user]);
const [userUsdc2, userYes2] = [await bal(user.publicKey), await bal(user.publicKey, m.yesMint)];
console.log(`4. claimed, tx ${claimSig}`);
check("claim paid 1 mUSDC per YES", userUsdc2 - userUsdc1 === userYes, `${fmt(userUsdc2 - userUsdc1)} mUSDC for ${fmt(userYes)} YES`);
check("YES burned", userYes2 === 0n, `${fmt(userYes2)} left`);

// Reconcile.
const net = userUsdc2 - userUsdc0;
console.log(`\nuser net: ${fmt(net)} mUSDC (paid ${fmt(PREMIUM)}, received ${fmt(userUsdc2 - userUsdc1)})`);
const failed = checks.filter(([, ok]) => !ok).length;
console.log(failed ? `\nB2 check FAILED (${failed}/${checks.length})` : `\nB2 check passed (${checks.length}/${checks.length}).`);
process.exit(failed ? 1 : 0); // web3.js websockets keep the loop alive
