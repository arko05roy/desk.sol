import { readFileSync } from "node:fs";
import {
  Connection,
  Keypair,
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { keyPath } from "./keys.js";

export const loadKeypair = (role: string) =>
  Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyPath(role), "utf8")) as number[]));

/** Raw token balance of owner's ATA for mint; 0 if the ATA does not exist. */
export async function tokenBalance(conn: Connection, mint: PublicKey, owner: PublicKey): Promise<bigint> {
  const ata = getAssociatedTokenAddressSync(mint, owner, true);
  try {
    const { value } = await conn.getTokenAccountBalance(ata, "confirmed");
    return BigInt(value.amount);
  } catch {
    return 0n;
  }
}

/** Builds a v0 tx from ixs, signs with `signers` (first pays), sends and confirms. */
export async function sendV0(
  conn: Connection,
  ixs: TransactionInstruction[],
  signers: Keypair[],
): Promise<string> {
  const payer = signers[0];
  if (!payer) throw new Error("sendV0: no signer");
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: blockhash,
    instructions: ixs,
  }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  tx.sign(signers);
  const sig = await conn.sendTransaction(tx, { maxRetries: 5 });
  const res = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(res.value.err)}`);
  return sig;
}

export const fmt = (raw: bigint) => (Number(raw) / 1e6).toFixed(6);
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
