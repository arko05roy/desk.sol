/**
 * Devnet bootstrap for desk_router (PRD D3). Idempotent: creates Config if missing,
 * otherwise brings it in line with the values below. Uses the Codama client from @desk/sdk.
 *
 *   pnpm tsx scripts/router-bootstrap.ts
 *
 * Roles: admin owns Config; keeper closes trades at window end; resolver is the pm-AMM
 * market creator (pm-AMM only lets a market's creator resolve it).
 */
import "dotenv/config";
import {
  address,
  appendTransactionMessageInstruction,
  assertIsTransactionWithBlockhashLifetime,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
  getSignatureFromTransaction,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { router } from "@desk/sdk";
import { CAPS, MUSDC_MINT_DEVNET, PMAMM_PROGRAM_ID, WINDOW_DEFAULTS } from "@desk/shared";
import { loadSigner } from "./lib/keys.js";

const RPC_URL = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const rpc = createSolanaRpc(RPC_URL);
const rpcSubscriptions = createSolanaRpcSubscriptions(RPC_URL.replace(/^http/, "ws"));
const sendAndConfirm = sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions });

const programAddress = address(process.env.DESK_ROUTER_PROGRAM_ID || router.DESK_ROUTER_PROGRAM_ADDRESS);
const simProgram = address(process.env.DESK_PERP_SIM_PROGRAM_ID ?? "");
const mint = address(process.env.MUSDC_MINT ?? MUSDC_MINT_DEVNET);
const [admin, keeper, resolver] = await Promise.all([loadSigner("admin"), loadSigner("keeper"), loadSigner("resolver")]);

const want: router.ConfigParamsArgs = {
  keeper: keeper.address,
  marketCreator: resolver.address,
  simProgram,
  pmProgram: address(PMAMM_PROGRAM_ID),
  maxLossCap: BigInt(CAPS.maxLossPerTradeUsd) * 1_000_000n,
  forceCloseGraceS: WINDOW_DEFAULTS.forceCloseGraceS,
  paused: false,
};

async function send(ix: Instruction, payer: KeyPairSigner): Promise<string> {
  const { value: blockhash } = await rpc.getLatestBlockhash().send();
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstruction(ix, m),
  );
  const tx = await signTransactionMessageWithSigners(msg);
  assertIsTransactionWithBlockhashLifetime(tx);
  await sendAndConfirm(tx, { commitment: "confirmed" });
  return getSignatureFromTransaction(tx);
}

const [configPda] = await router.findConfigPda({ programAddress });
const existing = await router.fetchMaybeConfig(rpc, configPda);
if (!existing.exists) {
  const ix = await router.getInitConfigInstructionAsync({ admin, mint, args: want }, { programAddress });
  console.log(`init_config ${await send(ix, admin)}`);
} else {
  const c = existing.data;
  const same =
    c.keeper === want.keeper &&
    c.marketCreator === want.marketCreator &&
    c.simProgram === want.simProgram &&
    c.pmProgram === want.pmProgram &&
    c.maxLossCap === want.maxLossCap &&
    c.forceCloseGraceS === want.forceCloseGraceS &&
    c.paused === want.paused;
  if (same) console.log(`config up to date: ${configPda}`);
  else {
    const ix = await router.getUpdateConfigInstructionAsync({ admin, args: want }, { programAddress });
    console.log(`update_config ${await send(ix, admin)}`);
  }
}

const c = await router.fetchConfig(rpc, configPda);
const ok =
  c.data.admin === admin.address &&
  c.data.mint === mint &&
  c.data.keeper === keeper.address &&
  c.data.marketCreator === resolver.address &&
  c.data.simProgram === simProgram &&
  c.data.maxLossCap === want.maxLossCap;
console.log(`config ${configPda}`);
console.log(`  admin ${c.data.admin}\n  keeper ${c.data.keeper}\n  marketCreator ${c.data.marketCreator}`);
console.log(`  sim ${c.data.simProgram}\n  pm ${c.data.pmProgram}\n  mint ${c.data.mint}`);
console.log(`  maxLossCap ${c.data.maxLossCap}  grace ${c.data.forceCloseGraceS}s  paused ${c.data.paused}`);
console.log(ok ? "CHECK PASSED" : "CHECK FAILED");
process.exit(ok ? 0 : 1);
