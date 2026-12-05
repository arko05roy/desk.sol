/**
 * Server-signed transactions (only `/refunded/prepare`: the market creator's touch market and
 * the symbol lookup table). Sign, send, poll to `confirmed`.
 */
import {
  appendTransactionMessageInstructions,
  compressTransactionMessageUsingAddressLookupTables,
  type Address,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Instruction,
  type KeyPairSigner,
  type Signature,
} from "@solana/kit";
import type { Chain } from "./deps.js";

const big = (_: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

export async function sendSigned(
  chain: Chain,
  ixs: Instruction[],
  payer: KeyPairSigner,
  timeoutMs = 45_000,
  tables?: Record<Address, Address[]>,
): Promise<Signature> {
  const { value: blockhash } = await chain.rpc.getLatestBlockhash().send();
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions(ixs, m),
    (m) => (tables ? compressTransactionMessageUsingAddressLookupTables(m, tables) : m),
  );
  const tx = await signTransactionMessageWithSigners(msg);
  const sig = getSignatureFromTransaction(tx);
  await chain.rpc.sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", preflightCommitment: "confirmed" }).send();
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const st = (await chain.rpc.getSignatureStatuses([sig]).send()).value[0];
    if (st?.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(st.err, big)}`);
    if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return sig;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`tx ${sig} not confirmed in ${timeoutMs / 1000} s`);
}
