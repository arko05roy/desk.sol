/**
 * Devnet bootstrap for desk_spot (PRD-stocks S1). Idempotent:
 *  1. creates or updates Config (oracle key sets the session flag);
 *  2. init_symbol for every active relay-priced sim market (the Trade tab's 59), named
 *     "<Phoenix name> (desk test)", ticker "<SYMBOL>x";
 *  3. tops each reserve up to SPOT_DEFAULTS.reserveSeedUsd above its liability, as far
 *     as the admin's mUSDC goes.
 *
 *   pnpm tsx scripts/spot-bootstrap.ts [--dry-run]
 */
import "dotenv/config";
import { address, getAddressEncoder, getProgramDerivedAddress, type Address } from "@solana/kit";
import { sim, spot } from "@desk/sdk";
import { MUSDC_MINT_DEVNET, SPOT_DEFAULTS } from "@desk/shared";
import { PhoenixClient } from "@desk/venues";
import { loadSigner } from "./lib/keys.js";
import { rpc, send } from "./lib/kit.js";

const DRY = process.argv.includes("--dry-run");
const programAddress = address(process.env.DESK_SPOT_PROGRAM_ID || SPOT_DEFAULTS.programId);
const simProgram = address(
  process.env.DESK_PERP_SIM_PROGRAM_ID || sim.DESK_PERP_SIM_PROGRAM_ADDRESS,
);
const usdcMint = address(process.env.MUSDC_MINT ?? MUSDC_MINT_DEVNET);
const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN22 = address("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const USD = 1_000_000n;
const enc = getAddressEncoder();

const [admin, oracle] = await Promise.all([loadSigner("admin"), loadSigner("oracle")]);

const symBytes = (s: string) => {
  const b = new Uint8Array(16);
  b.set(new TextEncoder().encode(s));
  return b;
};
const symStr = (b: ArrayLike<number>) =>
  new TextDecoder().decode(Uint8Array.from(b)).replace(/\0+$/, "");

// ---- 1. config
const want: spot.ConfigParamsArgs = {
  oracleAuthority: oracle.address,
  spreadSessionBps: Number(process.env.SPOT_SPREAD_BPS ?? SPOT_DEFAULTS.spreadSessionBps),
  spreadOffhoursBps: SPOT_DEFAULTS.spreadOffhoursBps,
  maxWalletUsd: BigInt(process.env.SPOT_MAX_USD ?? SPOT_DEFAULTS.maxWalletUsd) * USD,
  maxPriceAgeS: SPOT_DEFAULTS.maxPriceAgeS,
  paused: false,
};
const [configPda] = await spot.findConfigPda({ programAddress });
const cur = await spot.fetchMaybeConfig(rpc, configPda);
if (!cur.exists) {
  const ix = await spot.getInitConfigInstructionAsync(
    { admin, usdcMint, args: want },
    { programAddress },
  );
  console.log(DRY ? "would init_config" : `init_config ${await send([ix], admin)}`);
} else {
  const c = cur.data;
  const same = (Object.keys(want) as (keyof typeof want)[]).every((k) => c[k] === want[k]);
  if (same) console.log(`config up to date: ${configPda}`);
  else {
    const ix = await spot.getSetParamsInstructionAsync({ admin, args: want }, { programAddress });
    console.log(DRY ? "would set_params" : `set_params ${await send([ix], admin)}`);
  }
}

// ---- 2. symbols
const names = new Map(
  (await new PhoenixClient().markets()).map((m) => [m.symbol, m.metadata.name]),
);
const simMarkets = (
  await rpc
    .getProgramAccounts(simProgram, {
      encoding: "base64",
      filters: [
        {
          memcmp: {
            offset: 0n,
            bytes: Buffer.from(sim.SIM_MARKET_DISCRIMINATOR).toString("base64") as never,
            encoding: "base64",
          },
        },
      ],
    })
    .send()
).map((a) => ({
  address: a.pubkey,
  data: sim.getSimMarketDecoder().decode(Buffer.from(a.account.data[0], "base64")),
}));
const listed = simMarkets.filter(
  (m) => m.data.active && m.data.priceSource === sim.PriceSource.Relay,
);
console.log(`${listed.length} active relay sim markets`);

const pda = async (seed: string, b: Uint8Array) =>
  (await getProgramDerivedAddress({ programAddress, seeds: [seed, b] }))[0];

let created = 0;
for (const m of listed) {
  const s = symStr(m.data.symbol);
  const b = symBytes(s);
  const spotSymbol = await pda("symbol", b);
  if ((await spot.fetchMaybeSpotSymbol(rpc, spotSymbol)).exists) continue;
  const name = `${(names.get(s) ?? s).slice(0, 48)} (desk test)`;
  const ix = await spot.getInitSymbolInstructionAsync(
    {
      admin,
      usdcMint,
      simMarket: m.address,
      spotSymbol,
      mint: await pda("mint", b),
      reserve: await pda("reserve", b),
      usdcTokenProgram: TOKEN,
      token2022Program: TOKEN22,
      symbol: b,
      name,
      uri: "",
      maxOutstandingUsd: BigInt(SPOT_DEFAULTS.maxOutstandingUsd) * USD,
    },
    { programAddress },
  );
  if (DRY) console.log(`would init_symbol ${s}x "${name}"`);
  else {
    console.log(`init_symbol ${s}x "${name}" ${await send([ix], admin)}`);
    created++;
  }
}
console.log(`symbols created: ${created}`);

// ---- 3. reserves
const adminUsdc = (
  await getProgramDerivedAddress({
    programAddress: address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"),
    seeds: [enc.encode(admin.address), enc.encode(TOKEN), enc.encode(usdcMint)],
  })
)[0];
const balOf = async (a: Address) => {
  try {
    return BigInt((await rpc.getTokenAccountBalance(a).send()).value.amount);
  } catch {
    return 0n;
  }
};
let have = await balOf(adminUsdc);
const seed = BigInt(SPOT_DEFAULTS.reserveSeedUsd) * USD;
let funded = 0;
for (const m of listed) {
  const s = symStr(m.data.symbol);
  const b = symBytes(s);
  const spotSymbol = await pda("symbol", b);
  const st = await spot.fetchMaybeSpotSymbol(rpc, spotSymbol);
  if (!st.exists) continue;
  const px = m.data.relayPriceE8;
  const liability = (st.data.outstanding * px + 99_999_999n) / 100_000_000n;
  const reserve = await balOf(st.data.reserve);
  const target = liability + seed;
  if (reserve >= target) continue;
  const need = target - reserve;
  if (need > have) {
    console.log(
      `reserve ${s}: needs ${need} but admin has ${have} mUSDC; skipping (run pnpm fund admin)`,
    );
    continue;
  }
  const ix = spot.getFundReserveInstruction(
    {
      signer: admin,
      config: configPda,
      spotSymbol,
      simMarket: m.address,
      reserve: st.data.reserve,
      other: adminUsdc,
      usdcMint,
      usdcTokenProgram: TOKEN,
      amount: need,
    },
    { programAddress },
  );
  if (DRY) console.log(`would fund ${s} reserve +${need}`);
  else {
    await send([ix], admin);
    funded++;
  }
  have -= need;
}
console.log(`reserves funded: ${funded}; admin mUSDC left ${Number(have) / 1e6}`);
