/**
 * S1 gate (PRD-stocks §7) on devnet: buy then sell on NVDA, SPY, GOLD, EURUSD, SKHY, each
 * in one transaction led by the oracle's Phoenix price post (as /stocks/build does), with
 * I4 (outstanding × mark ≤ reserve) checked after every fill. The admin key is the buyer.
 *
 *   pnpm tsx scripts/spot-check.ts [$ per buy, default 5]
 */
import "dotenv/config";
import { AccountRole, address, type Address, type Instruction } from "@solana/kit";
import {
  associatedTokenAddress,
  sim,
  spot,
  spotPdas,
  spotValueAtMark,
  token2022Ata,
  TOKEN_2022_PROGRAM_ADDRESS,
} from "@desk/sdk";
import { MUSDC_MINT_DEVNET, SPOT_DEFAULTS } from "@desk/shared";
import { PhoenixClient, toPriceE8 } from "@desk/venues";
import { loadSigner } from "./lib/keys.js";
import { rpc, send } from "./lib/kit.js";

const SYMBOLS = ["NVDA", "SPY", "GOLD", "EURUSD", "SKHY"];
const USD = Number(process.argv[2] ?? 5);
const programAddress = address(process.env.DESK_SPOT_PROGRAM_ID || SPOT_DEFAULTS.programId);
const simProgram = address(
  process.env.DESK_PERP_SIM_PROGRAM_ID || sim.DESK_PERP_SIM_PROGRAM_ADDRESS,
);
const usdcMint = address(process.env.MUSDC_MINT ?? MUSDC_MINT_DEVNET);
const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const [admin, oracle] = await Promise.all([loadSigner("admin"), loadSigner("oracle")]);
const phx = new PhoenixClient();

const bal = async (a: Address) =>
  BigInt(
    (
      await rpc
        .getTokenAccountBalance(a)
        .send()
        .catch(() => ({ value: { amount: "0" } }))
    ).value.amount,
  );

async function post(
  symbol: string,
  market: Address,
): Promise<{ ix: Instruction; priceE8: bigint; ageS: number }> {
  const st = (await phx.latestStats()).find((x) => x.symbol === symbol);
  if (!st) throw new Error(`no Phoenix stats for ${symbol}`);
  const publishTs = Math.floor(Number(st.timestamp_ms) / 1000);
  const [config] = await sim.findConfigPda({ programAddress: simProgram });
  const priceE8 = toPriceE8(st.mark_price);
  const ix = sim.getPostPricesInstruction(
    {
      oracleAuthority: oracle,
      config,
      prices: [{ priceE8, publishTs: BigInt(publishTs), sourceSlot: 0n }],
    },
    { programAddress: simProgram },
  );
  return {
    ix: { ...ix, accounts: [...ix.accounts, { address: market, role: AccountRole.WRITABLE }] },
    priceE8,
    ageS: Math.floor(Date.now() / 1000) - publishTs,
  };
}

let ok = true;
const userUsdc = await associatedTokenAddress(admin.address, usdcMint);
const start = await bal(userUsdc);
for (const s of SYMBOLS) {
  const { spotSymbol, mint, reserve } = await spotPdas(programAddress, s);
  const st = await spot.fetchSpotSymbol(rpc, spotSymbol);
  const market = st.data.simMarket;
  const accounts = {
    user: admin,
    spotSymbol,
    simMarket: market,
    mint,
    reserve,
    usdcMint,
    userUsdc,
    userToken: await token2022Ata(admin.address, mint),
    usdcTokenProgram: TOKEN,
    token2022Program: TOKEN_2022_PROGRAM_ADDRESS,
  };

  const p1 = await post(s, market);
  const buy = await spot.getBuyInstructionAsync(
    { ...accounts, usdcIn: BigInt(USD * 1e6), minTokensOut: 1n },
    { programAddress },
  );
  const sig1 = await send([p1.ix, buy], admin);
  const held = await bal(accounts.userToken);
  const i4a = await check(s, spotSymbol, reserve, p1.priceE8);
  console.log(
    `${s}x buy $${USD} @ ${Number(p1.priceE8) / 1e8} (price age ${p1.ageS}s): ${Number(held) / 1e6} tokens  I4 ${i4a}  ${sig1}`,
  );

  const p2 = await post(s, market);
  const sell = await spot.getSellInstructionAsync(
    { ...accounts, tokens: held, minUsdcOut: 1n },
    { programAddress },
  );
  const sig2 = await send([p2.ix, sell], admin);
  const i4b = await check(s, spotSymbol, reserve, p2.priceE8);
  console.log(
    `${s}x sell all @ ${Number(p2.priceE8) / 1e8}: supply ${(await spot.fetchSpotSymbol(rpc, spotSymbol)).data.outstanding}  I4 ${i4b}  ${sig2}`,
  );
  ok &&= i4a === "green" && i4b === "green";
}
console.log(
  `admin mUSDC ${Number(start) / 1e6} -> ${Number(await bal(userUsdc)) / 1e6} (spread paid)`,
);
console.log(ok ? "S1 GATE: PASS (I4 green on all 5)" : "S1 GATE: FAIL");
process.exit(ok ? 0 : 1);

async function check(
  s: string,
  spotSymbol: Address,
  reserve: Address,
  px: bigint,
): Promise<string> {
  const st = await spot.fetchSpotSymbol(rpc, spotSymbol);
  const liab = spotValueAtMark(st.data.outstanding, px);
  const res = await bal(reserve);
  return liab <= res ? "green" : `RED (${s}: liability ${liab} > reserve ${res})`;
}
