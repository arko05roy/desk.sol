import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import { config as loadDotenv } from "dotenv";
import { MUSDC_MINT_DEVNET } from "@desk/shared";
import { SimClient } from "@desk/venues";

/** Repo root; local dev reads its .env, so workers behave the same from any cwd. */
export const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..", "..");
loadDotenv({ path: join(REPO_ROOT, ".env"), quiet: true });

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

export const env = {
  rpcUrl: () => process.env.RPC_URL ?? "https://api.devnet.solana.com",
  simProgramId: () => new PublicKey(required("DESK_PERP_SIM_PROGRAM_ID")),
  mint: () => new PublicKey(process.env.MUSDC_MINT ?? MUSDC_MINT_DEVNET),
  keysDir: () => resolve(REPO_ROOT, process.env.KEYS_DIR ?? "keys"),
};

/** Local dev loads role keys from KEYS_DIR; staging/prod inject KEY_<ROLE> (JSON byte array). */
export function loadRole(role: string): Keypair {
  const inline = process.env[`KEY_${role.toUpperCase()}`];
  const raw = inline ?? readFileSync(join(env.keysDir(), `${role}.json`), "utf8");
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw) as number[]));
}

export function connect(): Connection {
  return new Connection(env.rpcUrl(), "confirmed");
}

export function simClient(conn: Connection, signer?: Keypair): SimClient {
  return new SimClient(conn, env.simProgramId(), signer);
}

/** Builds, signs, sends and confirms one v0 tx. First signer pays. */
export async function sendTx(
  conn: Connection,
  ixs: TransactionInstruction[],
  signers: Keypair[],
  opts: { cuLimit?: number; cuPriceMicroLamports?: number } = {},
): Promise<string> {
  const payer = signers[0];
  if (!payer) throw new Error("sendTx: no signer");
  const pre: TransactionInstruction[] = [];
  if (opts.cuLimit) pre.push(ComputeBudgetProgram.setComputeUnitLimit({ units: opts.cuLimit }));
  if (opts.cuPriceMicroLamports) pre.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: opts.cuPriceMicroLamports }));
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: blockhash, instructions: [...pre, ...ixs] }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  tx.sign(signers);
  const sig = await conn.sendTransaction(tx, { maxRetries: 5 });
  const res = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(res.value.err)}`);
  return sig;
}

export function chunk<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Minimal structured logger (JSON lines). */
export function log(worker: string, msg: string, data: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ ts: new Date().toISOString(), worker, msg, ...data }));
}
