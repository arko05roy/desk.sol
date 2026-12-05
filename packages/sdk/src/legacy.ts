/**
 * web3.js `TransactionInstruction` → kit `Instruction`, structurally (no web3.js import), so
 * pm-AMM SDK instructions can go into kit transactions. Signers are attached by address.
 */
import { AccountRole, address, type Instruction, type TransactionSigner } from "@solana/kit";

export interface LegacyInstruction {
  programId: { toBase58(): string };
  keys: { pubkey: { toBase58(): string }; isSigner: boolean; isWritable: boolean }[];
  data: Uint8Array;
}

export function fromLegacyInstruction(ix: LegacyInstruction, signers: TransactionSigner[] = []): Instruction {
  const bySigner = new Map(signers.map((s) => [s.address as string, s]));
  return {
    programAddress: address(ix.programId.toBase58()),
    accounts: ix.keys.map((k) => {
      const a = address(k.pubkey.toBase58());
      const signer = k.isSigner ? bySigner.get(a) : undefined;
      if (k.isSigner && !signer) throw new Error(`fromLegacyInstruction: no signer for ${a}`);
      const role = k.isSigner ? (k.isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER) : k.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY;
      return signer ? { address: a, role, signer } : { address: a, role };
    }),
    data: new Uint8Array(ix.data),
  };
}
