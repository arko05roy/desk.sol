/**
 * One-time devnet bootstrap for desk_perp_sim (idempotent):
 *   1. init_config: mUSDC collateral, oracle key as relayer, overrides allowed (devnet only),
 *      60 s max price age.
 *   2. Top up the oracle key's SOL from admin so it can pay relay fees.
 *   3. Move the LP key's mUSDC into the vault (keeps FUND_KEEP_MUSDC for the LP's own use).
 *
 *   pnpm tsx scripts/sim-bootstrap.ts
 */
import "dotenv/config";
import { Connection, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MAX_PRICE_AGE_S, MUSDC_MINT_DEVNET } from "@desk/shared";
import { SimClient } from "@desk/venues";
import { fmt, loadKeypair, sendV0, tokenBalance } from "./lib/web3.js";

const PYTH_RECEIVER = new PublicKey("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
const ORACLE_MIN_SOL = 0.2;
const KEEP = BigInt(Number(process.env.FUND_KEEP_MUSDC ?? 50)) * 1_000_000n;

const conn = new Connection(process.env.RPC_URL ?? "https://api.devnet.solana.com", "confirmed");
const programId = new PublicKey(process.env.DESK_PERP_SIM_PROGRAM_ID ?? "");
const mint = new PublicKey(process.env.MUSDC_MINT ?? MUSDC_MINT_DEVNET);
const [admin, oracle, lp] = [loadKeypair("admin"), loadKeypair("oracle"), loadKeypair("lp")];
const sim = new SimClient(conn, programId, admin);

// 1. Config
if (await sim.fetchConfig()) {
  console.log(`config exists: ${sim.config.toBase58()}`);
} else {
  const ix = await sim.initConfig({
    admin: admin.publicKey,
    mint,
    oracleAuthority: oracle.publicKey,
    pythReceiver: PYTH_RECEIVER,
    maxPriceAgeS: MAX_PRICE_AGE_S,
    allowOverride: true,
  });
  console.log(`init_config ${await sendV0(conn, [ix], [admin])}`);
}
const cfg = await sim.fetchConfig();
console.log(`  oracle ${cfg?.oracleAuthority.toBase58()}  vault ${cfg?.vault.toBase58()}  allowOverride ${cfg?.allowOverride}`);

// 2. Oracle SOL
const oracleSol = (await conn.getBalance(oracle.publicKey)) / LAMPORTS_PER_SOL;
if (oracleSol < ORACLE_MIN_SOL) {
  const lamports = Math.round((ORACLE_MIN_SOL - oracleSol) * LAMPORTS_PER_SOL) + 5_000_000;
  const ix = SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: oracle.publicKey, lamports });
  console.log(`oracle SOL ${oracleSol.toFixed(3)} -> topped up ${await sendV0(conn, [ix], [admin])}`);
}
console.log(`  oracle SOL ${((await conn.getBalance(oracle.publicKey)) / LAMPORTS_PER_SOL).toFixed(3)}`);

// 3. LP liquidity
const lpBal = await tokenBalance(conn, mint, lp.publicKey);
if (lpBal > KEEP) {
  const amount = lpBal - KEEP;
  const ix = await sim.fundVault(lp.publicKey, getAssociatedTokenAddressSync(mint, lp.publicKey), mint, amount);
  console.log(`fund_vault ${fmt(amount)} mUSDC ${await sendV0(conn, [ix], [lp])}`);
}
const vaultAcc = await conn.getTokenAccountBalance(sim.vault);
console.log(`  vault balance ${vaultAcc.value.uiAmountString} mUSDC`);
process.exit(0);
