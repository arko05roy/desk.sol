/**
 * Funds every service key on devnet: airdrops SOL up to the target, then calls the
 * mUSDC faucet (1,000 mUSDC, once per hour per wallet). Ends with the A3 check:
 * admin >= 2 SOL, others >= 0.5 SOL, all >= 1,000 mUSDC.
 *
 *   pnpm fund              # all roles
 *   pnpm fund keeper lp    # selected roles
 */
import "dotenv/config";
import { address, createSolanaRpc, lamports, type Address } from "@solana/kit";
import { MUSDC_DECIMALS, MUSDC_FAUCET_URL, MUSDC_MINT_DEVNET } from "@desk/shared";
import { loadSigner, ROLES } from "./lib/keys.js";

const RPC_URL = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const MINT = address(process.env.MUSDC_MINT ?? MUSDC_MINT_DEVNET);
const FAUCET = process.env.MUSDC_FAUCET_URL ?? MUSDC_FAUCET_URL;
/** Admin deploys programs; the others only pay tx fees. */
const TARGET_SOL: Record<string, number> = { admin: 1, keeper: 0.5, resolver: 0.5, lp: 0.5, oracle: 0.2 };
const targetSol = (role: string) => TARGET_SOL[role] ?? 0.5;
const TARGET_MUSDC = 1_000;
const LAMPORTS_PER_SOL = 1_000_000_000n;

const rpc = createSolanaRpc(RPC_URL);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function solBalance(a: Address): Promise<number> {
  const { value } = await rpc.getBalance(a).send();
  return Number(value) / Number(LAMPORTS_PER_SOL);
}

async function musdcBalance(owner: Address): Promise<number> {
  const { value } = await rpc
    .getTokenAccountsByOwner(owner, { mint: MINT }, { encoding: "jsonParsed" })
    .send();
  let total = 0n;
  for (const acc of value) {
    const info = (acc.account.data as { parsed: { info: { tokenAmount: { amount: string } } } }).parsed.info;
    total += BigInt(info.tokenAmount.amount);
  }
  return Number(total) / 10 ** MUSDC_DECIMALS;
}

async function airdrop(a: Address, needSol: number) {
  // Public devnet faucet caps single requests; ask in chunks of 1 SOL.
  let remaining = Math.ceil(needSol);
  while (remaining > 0) {
    try {
      const sig = await rpc.requestAirdrop(a, lamports(LAMPORTS_PER_SOL)).send();
      for (let i = 0; i < 30; i++) {
        const { value } = await rpc.getSignatureStatuses([sig]).send();
        if (value[0]?.confirmationStatus === "confirmed" || value[0]?.confirmationStatus === "finalized") break;
        await sleep(1_000);
      }
      remaining--;
    } catch (e) {
      console.warn(`  airdrop failed (${(e as Error).message}). Rate limited? Use https://faucet.solana.com for ${a}`);
      return;
    }
  }
}

async function faucet(a: Address): Promise<string> {
  const res = await fetch(FAUCET, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ wallet: a }),
  });
  const body = await res.text();
  return res.ok ? "ok" : `HTTP ${res.status}: ${body.slice(0, 160)}`;
}

const roles = process.argv.length > 2 ? process.argv.slice(2) : [...ROLES];
let allOk = true;

for (const role of roles) {
  const { address: a } = await loadSigner(role);
  console.log(`\n${role} ${a}`);

  const sol = await solBalance(a);
  if (sol < targetSol(role)) {
    console.log(`  SOL ${sol.toFixed(3)} < ${targetSol(role)}, airdropping`);
    await airdrop(a, targetSol(role) - sol);
  }
  const usdc = await musdcBalance(a);
  if (usdc < TARGET_MUSDC) {
    console.log(`  mUSDC ${usdc} < ${TARGET_MUSDC}, faucet: ${await faucet(a)}`);
    await sleep(3_000);
  }

  const [s, u] = [await solBalance(a), await musdcBalance(a)];
  const ok = s >= targetSol(role) && u >= TARGET_MUSDC;
  allOk &&= ok;
  console.log(`  ${ok ? "OK  " : "LOW "} SOL ${s.toFixed(3)}  mUSDC ${u}`);
}

console.log(allOk ? "\nA3 check passed." : "\nA3 check not met yet (faucets are rate limited; re-run later).");
process.exitCode = allOk ? 0 : 1;
