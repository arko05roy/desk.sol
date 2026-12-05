/**
 * @solana/kit side of the workers: role signers, polling confirmation (kit's websocket
 * confirmation hangs against the Helius devnet RPC), and trade discovery from chain.
 */
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compressTransactionMessageUsingAddressLookupTables,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Base58EncodedBytes,
  type Instruction,
  type KeyPairSigner,
  type Signature,
} from "@solana/kit";
import { getBase58Decoder } from "@solana/kit";
import { router } from "@desk/sdk";
import { env, loadRole } from "./chain.js";

export const rpc = () => createSolanaRpc(env.rpcUrl());

export async function roleSigner(role: string): Promise<KeyPairSigner> {
  return createKeyPairSignerFromBytes(loadRole(role).secretKey);
}

const big = (_: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

/** Sign, send, poll to `confirmed`. Throws with the error JSON on failure. */
export async function send(ixs: Instruction[], payer: KeyPairSigner, alt?: { table: Address; addresses: Address[] }): Promise<Signature> {
  const r = rpc();
  const { value: blockhash } = await r.getLatestBlockhash().send();
  const base = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions(ixs, m),
  );
  const msg = alt ? compressTransactionMessageUsingAddressLookupTables(base, { [alt.table]: alt.addresses }) : base;
  const tx = await signTransactionMessageWithSigners(msg);
  const sig = getSignatureFromTransaction(tx);
  await r.sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", preflightCommitment: "confirmed" }).send();
  for (let i = 0; i < 120; i++) {
    const st = (await r.getSignatureStatuses([sig]).send()).value[0];
    if (st?.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(st.err, big)}`);
    if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return sig;
    await new Promise((res) => setTimeout(res, 500));
  }
  throw new Error(`tx ${sig} not confirmed after 60 s`);
}

export interface ChainTrade {
  address: Address;
  data: router.EventTrade;
  momentId: string;
  symbol: string;
}

export const decodeMomentId = (b: Uint8Array) => Buffer.from(b).toString("utf8").replace(/\0+$/, "");

/** Every EventTrade account of the router (the source of truth; trades opened outside the API included). */
export async function allTrades(routerProgram: Address): Promise<ChainTrade[]> {
  const disc = getBase58Decoder().decode(router.EVENT_TRADE_DISCRIMINATOR) as Base58EncodedBytes;
  const accounts = await rpc()
    .getProgramAccounts(routerProgram, {
      encoding: "base64",
      filters: [{ memcmp: { offset: 0n, bytes: disc, encoding: "base58" } }, { dataSize: BigInt(router.getEventTradeSize()) }],
    })
    .send();
  const dec = router.getEventTradeDecoder();
  const b64 = getBase64Encoder();
  return accounts.map((a) => {
    const data = dec.decode(b64.encode((a.account.data as unknown as [string, string])[0]));
    const momentId = decodeMomentId(data.momentId as Uint8Array);
    return { address: a.pubkey, data, momentId, symbol: momentId.split("-")[0]! };
  });
}

export async function accountExists(a: Address): Promise<boolean> {
  return (await rpc().getAccountInfo(address(a), { encoding: "base64" }).send()).value !== null;
}

/**
 * web3.js instruction → kit instruction, attaching kit signers for the given keys so one
 * kit transaction can mix pm-AMM SDK (web3.js) and Codama (kit) instructions.
 */
export function fromWeb3(
  ix: import("@solana/web3.js").TransactionInstruction,
  signers: KeyPairSigner[] = [],
): Instruction {
  const bySigner = new Map(signers.map((s) => [s.address as string, s]));
  return {
    programAddress: address(ix.programId.toBase58()),
    accounts: ix.keys.map((k) => {
      const a = address(k.pubkey.toBase58());
      const signer = k.isSigner ? bySigner.get(a) : undefined;
      if (k.isSigner && !signer) throw new Error(`fromWeb3: no signer for ${a}`);
      const role = k.isSigner ? (k.isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER) : k.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY;
      return signer ? { address: a, role, signer } : { address: a, role };
    }),
    data: new Uint8Array(ix.data),
  };
}
