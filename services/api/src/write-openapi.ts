/** Writes docs/openapi.json. `--check` exits 1 if the committed copy is stale. */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildOpenApi } from "./openapi.js";

const out = fileURLToPath(new URL("../../../docs/openapi.json", import.meta.url));
const next = JSON.stringify(buildOpenApi(), null, 2) + "\n";
if (process.argv.includes("--check")) {
  let cur = "";
  try {
    cur = readFileSync(out, "utf8");
  } catch {
    // missing file = stale
  }
  if (cur !== next) {
    console.error("docs/openapi.json is stale: run `pnpm --filter @desk/api openapi`");
    process.exit(1);
  }
  console.log("docs/openapi.json up to date");
} else {
  writeFileSync(out, next);
  console.log(`wrote ${out}`);
}
