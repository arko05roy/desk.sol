/**
 * Devnet bootstrap for desk_vault (PRD-stocks S2). Idempotent: creates or updates Config
 * (keeper = the worker key) and one vault per desk_spot symbol. Buffers are seeded later by
 * the vault-keeper worker, on demand, from the keeper's mUSDC (it gets shares for it).
 *
 *   pnpm tsx scripts/vault-bootstrap.ts [--dry-run]
 */
import "dotenv/config";
import { address, getProgramDerivedAddress } from "@solana/kit";
import { spot, vault } from "@desk/sdk";
import { MUSDC_MINT_DEVNET, SPOT_DEFAULTS, VAULT_DEFAULTS } from "@desk/shared";
import { loadSigner } from "./lib/keys.js";
import { rpc, send } from "./lib/kit.js";

const DRY = process.argv.includes("--dry-run");
const programAddress = address(process.env.DESK_VAULT_PROGRAM_ID || VAULT_DEFAULTS.programId);
const spotProgram = address(process.env.DESK_SPOT_PROGRAM_ID || SPOT_DEFAULTS.programId);
const usdcMint = address(process.env.MUSDC_MINT ?? MUSDC_MINT_DEVNET);
const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN22 = address("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const USD = 1_000_000n;
const [admin, keeper] = await Promise.all([loadSigner("admin"), loadSigner("keeper")]);

const want: vault.ConfigParamsArgs = {
  keeper: keeper.address,
  shortLevBps: Number(process.env.VAULT_SHORT_LEV_BPS ?? VAULT_DEFAULTS.shortLevBps),
  maxTokensUsd: BigInt(process.env.VAULT_MAX_USD ?? VAULT_DEFAULTS.maxTokensUsd) * USD,
  maxPriceAgeS: VAULT_DEFAULTS.maxPriceAgeS,
  maxFundingBps: VAULT_DEFAULTS.maxFundingBps,
  paused: false,
};
const [configPda] = await vault.findConfigPda({ programAddress });
const cur = await vault.fetchMaybeConfig(rpc, configPda);
if (!cur.exists) {
  const ix = await vault.getInitConfigInstructionAsync({ admin, usdcMint, args: want }, { programAddress });
  console.log(DRY ? "would init_config" : `init_config ${await send([ix], admin)}`);
} else if ((Object.keys(want) as (keyof typeof want)[]).some((k) => cur.data[k] !== want[k])) {
  const ix = await vault.getSetParamsInstructionAsync({ admin, args: want }, { programAddress });
  console.log(DRY ? "would set_params" : `set_params ${await send([ix], admin)}`);
} else console.log(`config up to date: ${configPda}`);

const syms = await rpc
  .getProgramAccounts(spotProgram, {
    encoding: "base64",
    filters: [{ memcmp: { offset: 0n, bytes: Buffer.from(spot.SPOT_SYMBOL_DISCRIMINATOR).toString("base64") as never, encoding: "base64" } }],
  })
  .send();
const dec = spot.getSpotSymbolDecoder();
let created = 0;
for (const a of syms) {
  const s = dec.decode(Buffer.from(a.account.data[0], "base64"));
  const name = new TextDecoder().decode(Uint8Array.from(s.symbol)).replace(/\0+$/, "");
  const pda = async (seed: string) => (await getProgramDerivedAddress({ programAddress, seeds: [seed, Uint8Array.from(s.symbol)] }))[0];
  const v = await pda("vault");
  if ((await rpc.getAccountInfo(v, { encoding: "base64" }).send()).value) continue;
  const ix = await vault.getInitVaultInstructionAsync(
    { admin, usdcMint, spotSymbol: a.pubkey, vault: v, tokens: await pda("tokens"), buffer: await pda("buffer"), mint: s.mint, token2022Program: TOKEN22, usdcTokenProgram: TOKEN },
    { programAddress },
  );
  if (DRY) console.log(`would init_vault ${name}`);
  else {
    console.log(`init_vault ${name} ${await send([ix], admin)}`);
    created++;
  }
}
console.log(`vaults created: ${created} of ${syms.length} symbols`);

// S3: grow pre-S3 vault accounts (292 bytes) to the current layout.
const old = await rpc
  .getProgramAccounts(programAddress, { encoding: "base64", dataSlice: { offset: 0, length: 0 }, filters: [{ dataSize: 292n }] })
  .send();
let migrated = 0;
for (let i = 0; i < old.length; i += 8) {
  const ixs = await Promise.all(old.slice(i, i + 8).map((a) => vault.getMigrateVaultInstructionAsync({ admin, vault: a.pubkey }, { programAddress })));
  if (DRY) console.log(`would migrate ${ixs.length}`);
  else {
    await send(ixs, admin);
    migrated += ixs.length;
  }
}
console.log(`vaults migrated: ${migrated} of ${old.length}`);
