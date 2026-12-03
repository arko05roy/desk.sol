import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createKeyPairSignerFromBytes, type KeyPairSigner } from "@solana/kit";

/** Service roles that need a devnet keypair (PRD A3). */
export const ROLES = ["admin", "keeper", "resolver", "lp", "oracle"] as const;
export type Role = (typeof ROLES)[number];

export const keysDir = () => resolve(process.env.KEYS_DIR ?? join(import.meta.dirname, "..", "..", "keys"));
export const keyPath = (role: string) => join(keysDir(), `${role}.json`);

/** 64-byte secret (seed ‖ pubkey), the solana-keygen JSON format. */
function newSecret(): Uint8Array {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const seed = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32);
  const pub = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return Uint8Array.from([...seed, ...pub]);
}

/** Creates the key file if missing. Never overwrites an existing key. */
export function ensureKey(role: string): boolean {
  mkdirSync(keysDir(), { recursive: true });
  const p = keyPath(role);
  if (existsSync(p)) return false;
  writeFileSync(p, JSON.stringify(Array.from(newSecret())), { mode: 0o600 });
  return true;
}

export async function loadSigner(role: string): Promise<KeyPairSigner> {
  const bytes = Uint8Array.from(JSON.parse(readFileSync(keyPath(role), "utf8")) as number[]);
  return createKeyPairSignerFromBytes(bytes);
}
