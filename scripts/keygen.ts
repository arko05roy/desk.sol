/** Creates devnet keypairs for each service role in KEYS_DIR. Safe to re-run. */
import "dotenv/config";
import { ensureKey, keyPath, loadSigner, ROLES } from "./lib/keys.js";

for (const role of ROLES) {
  const created = ensureKey(role);
  const signer = await loadSigner(role);
  console.log(`${role.padEnd(9)} ${signer.address}  ${created ? "created" : "exists "}  ${keyPath(role)}`);
}
