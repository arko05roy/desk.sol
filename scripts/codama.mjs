/* global console */
// Generates @solana/kit clients for our Anchor programs into packages/sdk/src/generated.
//   anchor build && node scripts/codama.mjs
import { rootNodeFromAnchor } from "@codama/nodes-from-anchor";
import { renderVisitor } from "@codama/renderers-js";
import { createFromRoot, updateDefinedTypesVisitor } from "codama";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
for (const [program, dir] of [["desk_router", "router"], ["desk_perp_sim", "sim"], ["desk_spot", "spot"], ["desk_vault", "vault"]]) {
  const idl = JSON.parse(readFileSync(path.join(root, "target/idl", `${program}.json`), "utf8"));
  const codama = createFromRoot(rootNodeFromAnchor(idl));
  // Codama names the Config / HourConfig accounts' encoder inputs `ConfigArgs` /
  // `HourConfigArgs`, which clash with the router's instruction arg types of the same names.
  // Rename ours in the client only.
  if (program === "desk_router" || program === "desk_spot" || program === "desk_vault")
    codama.update(updateDefinedTypesVisitor({ configArgs: { name: "configParams" }, hourConfigArgs: { name: "hourConfigParams" } }));
  await codama.accept(renderVisitor(path.join(root, "packages/sdk"), { generatedFolder: `src/generated/${dir}`, syncPackageJson: false, importExtension: "js", kitImportStrategy: "rootOnly", formatCode: true }));
  console.log(`${program} -> packages/sdk/src/generated/${dir}`);
}
