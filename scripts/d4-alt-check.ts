/**
 * D4 check (PRD §6.4, §7): a per-moment address lookup table, and the size of a real
 * `open_event_trade` transaction with and without it. Then the trade runs for real on devnet.
 *
 *   pnpm tsx scripts/d4-alt-check.ts          # market + ALT + measure + open + user close
 *   pnpm tsx scripts/d4-alt-check.ts settle   # after the pm market ends: resolve NO, claim
 *
 * Needs the price relay running (services/workers: pnpm price-relay) so NVDA is fresh.
 * Roles: resolver creates and resolves the protection market, admin owns the ALT,
 * lp is the trader, keeper pays for the permissionless claim.
 */
import "dotenv/config";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  address,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  type Address,
  type Base58EncodedBytes,
} from "@solana/kit";
import { PublicKey } from "@solana/web3.js";
import {
  buildCreateMomentLookupTable,
  buildOpenEventTrade,
  momentAccounts,
  momentLookupTableAddresses,
  router,
  tradeAccounts,
  type MomentAccounts,
} from "@desk/sdk";
import { MUSDC_MINT_DEVNET, PMAMM_PROGRAM_ID, TX_SIZE_LIMIT } from "@desk/shared";
import { PmAmmVenue } from "@desk/venues";
import { loadSigner } from "./lib/keys.js";
import { message, RPC_URL, rpc, send, sendMessage as sendMsg } from "./lib/kit.js";
import { loadKeypair } from "./lib/web3.js";

const STATE = new URL("./.d4-state.json", import.meta.url);
const MOMENT_ID = "NVDA-2026Q4-EARN";
const SYMBOL = "NVDA";
const USDC = 1_000_000n;

const programs = {
  router: address(process.env.DESK_ROUTER_PROGRAM_ID ?? ""),
  sim: address(process.env.DESK_PERP_SIM_PROGRAM_ID ?? ""),
};
const mint = address(process.env.MUSDC_MINT ?? MUSDC_MINT_DEVNET);
const [admin, lp, keeper, resolver] = await Promise.all([
  loadSigner("admin"),
  loadSigner("lp"),
  loadSigner("keeper"),
  loadSigner("resolver"),
]);
const pm = new PmAmmVenue({
  rpcUrl: RPC_URL,
  programId: PMAMM_PROGRAM_ID,
  collateralMint: MUSDC_MINT_DEVNET,
  authority: loadKeypair("resolver"),
});

interface State {
  pmMarket: string;
  pmEndTs: number;
  lookupTable: string;
}

/** Wire size: compact-u16 signature count + 64 bytes per signature + message. */
function wireSize(msg: Parameters<typeof compileTransaction>[0]): number {
  const tx = compileTransaction(msg);
  const n = Object.keys(tx.signatures).length;
  return (n < 128 ? 1 : 2) + 64 * n + tx.messageBytes.length;
}

async function moment(pmMarket: Address): Promise<MomentAccounts> {
  return momentAccounts({ programs, mint, symbol: SYMBOL, pmMarket, marketCreator: resolver.address });
}

async function waitSlotAfter(slot: bigint) {
  while ((await rpc.getSlot({ commitment: "confirmed" }).send()) <= slot + 1n) await new Promise((r) => setTimeout(r, 400));
}

const results: string[] = [];
const check = (name: string, ok: boolean, detail: string) => {
  results.push(`${ok ? "PASS" : "FAIL"}  ${name}: ${detail}`);
  console.log(results.at(-1));
};

async function open() {
  // 1. Protection market (GAP_DOWN for an UP trade), 20 minutes, YES at 15c, $200 seed.
  // D4_PM_MARKET / D4_ALT reuse a market and table from an earlier run.
  const now = Math.floor(Date.now() / 1000);
  let pmMarket: Address;
  let pmEndTs: number;
  if (process.env.D4_PM_MARKET) {
    pmMarket = address(process.env.D4_PM_MARKET);
    pmEndTs = (await pm.fetchMarket(new PublicKey(pmMarket))).endTs.toNumber();
    console.log(`pm market ${pmMarket} (reused, ends in ${pmEndTs - now}s)`);
  } else {
    pmEndTs = now + 20 * 60;
    const created = await pm.createMarket({ name: "NVDA gap down 5% (D4 check)", endTs: pmEndTs, initialPriceBps: 1_500, seedUsdc: 200n * USDC });
    pmMarket = address(created.market.toBase58());
    console.log(`pm market ${pmMarket} (${created.signature})`);
  }
  const m = await moment(pmMarket);

  // 2. The moment's lookup table.
  const addresses = momentLookupTableAddresses(m);
  let alt: { lookupTable: Address };
  if (process.env.D4_ALT) {
    alt = { lookupTable: address(process.env.D4_ALT) };
    console.log(`ALT ${alt.lookupTable} (reused)`);
  } else {
    const recentSlot = await rpc.getSlot({ commitment: "finalized" }).send();
    const created = await buildCreateMomentLookupTable({ authority: admin, payer: admin, recentSlot, addresses });
    console.log(`ALT ${created.lookupTable} (${addresses.length} addresses) ${await send(created.instructions, admin)}`);
    alt = created;
    await waitSlotAfter(await rpc.getSlot({ commitment: "confirmed" }).send());
  }
  console.log("ALT ready");

  // 3. The open, sized both ways.
  const nonce = BigInt(Date.now());
  const premium = 4n * USDC;
  const q = await pm.quoteBuyYes(new PublicKey(pmMarket), premium, 200);
  const built = await buildOpenEventTrade({
    moment: m,
    user: lp,
    momentId: MOMENT_ID,
    nonce,
    side: "UP",
    margin: 12n * USDC,
    leverageBps: 50_000,
    premium,
    minYesOut: q.minYesOut,
    maxLoss: 17n * USDC,
    windowClose: BigInt(pmEndTs - 5 * 60),
  });
  const plain = await message(built.instructions, lp);
  const withAlt = compressTransactionMessageUsingAddressLookupTables(plain, { [alt.lookupTable]: addresses });
  const sizePlain = wireSize(plain);
  const sizeAlt = wireSize(withAlt);
  console.log(`open tx: ${sizePlain} B without ALT, ${sizeAlt} B with ALT (limit ${TX_SIZE_LIMIT})`);
  check("open tx fits with the moment ALT", sizeAlt <= TX_SIZE_LIMIT, `${sizeAlt} B`);
  console.log(`  (without the ALT it is ${sizePlain} B: ${sizePlain <= TX_SIZE_LIMIT ? "fits too, ALT saves " + (sizePlain - sizeAlt) + " B" : "too large"})`);

  // 4. Send it for real.
  const sig = await sendMsg(withAlt);
  const info = await rpc
    .getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0, encoding: "json" })
    .send();
  console.log(`open_event_trade ${sig} (${info?.meta?.computeUnitsConsumed} CU)`);
  const tr = (await router.fetchEventTrade(rpc, built.trade)).data;
  check("trade opened on devnet", tr.state === router.TradeState.Open, `debit ${tr.debit}, YES ${tr.yesAmount}`);
  check("debit within max loss", tr.debit <= tr.maxLoss, `${tr.debit} ≤ ${tr.maxLoss}`);

  // 5. The user closes the perp leg early (allowed any time).
  await userClose(m, built.trade, built.position);

  const st: State = { pmMarket, pmEndTs, lookupTable: alt.lookupTable };
  writeFileSync(STATE, JSON.stringify(st, null, 2));
  console.log(`\nstate saved. Run \`settle\` after ${new Date(pmEndTs * 1000).toISOString()}.`);
}

async function userClose(m: MomentAccounts, trade: Address, position: Address) {
  const close = await router.getCloseEventTradeInstructionAsync(
    {
      caller: lp,
      trade,
      user: lp.address,
      userUsdc: (await tradeAccounts(m, lp.address, MOMENT_ID, 0n)).userUsdc,
      mint,
      simProgram: programs.sim,
      simConfig: m.simConfig,
      simMarket: m.simMarket,
      simPosition: position,
      simVault: m.simVault,
    },
    { programAddress: programs.router },
  );
  console.log(`close_event_trade ${await send([close], lp)}`);
  const tr = (await router.fetchEventTrade(rpc, trade)).data;
  check("perp leg closed by the user", tr.state === router.TradeState.PerpClosed, `perp payout ${tr.perpPayout}`);
}

/** Every trade of `user` on one pm market (EventTrade: discriminator, then user at offset 8). */
async function tradesOf(user: Address, pmMarket: Address) {
  const accounts = await rpc
    .getProgramAccounts(programs.router, {
      encoding: "base64",
      filters: [{ memcmp: { offset: 8n, bytes: user as unknown as Base58EncodedBytes, encoding: "base58" } }],
    })
    .send();
  const dec = router.getEventTradeDecoder();
  return accounts
    .map((a) => ({ address: a.pubkey, data: dec.decode(Buffer.from((a.account.data as unknown as [string, string])[0], "base64")) }))
    .filter((t) => t.data.pmMarket === pmMarket);
}

async function settle() {
  if (!existsSync(STATE)) throw new Error("no state: run without args first");
  const st = JSON.parse(readFileSync(STATE, "utf8")) as State;
  const wait = st.pmEndTs - Math.floor(Date.now() / 1000);
  if (wait > 0) throw new Error(`pm market ends in ${wait}s`);
  const pmMarket = address(st.pmMarket);
  const m = await moment(pmMarket);
  const trades = await tradesOf(lp.address, pmMarket);
  console.log(`${trades.length} trade(s) of ${lp.address} on ${pmMarket}`);
  for (const t of trades) {
    if (t.data.state === router.TradeState.Open) await userClose(m, t.address, t.data.perpPosition);
  }
  const mk = await pm.fetchMarket(new PublicKey(pmMarket));
  if (!mk.resolved) console.log(`resolve NO ${await pm.resolve(new PublicKey(pmMarket), "no")}`);
  for (const t of trades) await claimFor(m, st, t.address, t.data.nonce);
}

async function claimFor(m: MomentAccounts, st: State, trade: Address, nonce: bigint) {
  const pmMarket = m.pmMarket;
  const ta = await tradeAccounts(m, lp.address, MOMENT_ID, nonce);
  if (ta.trade !== trade) throw new Error(`trade address mismatch for nonce ${nonce}`);
  const claim = await router.getClaimProtectionInstructionAsync(
    {
      caller: keeper,
      trade: ta.trade,
      user: lp.address,
      userUsdc: ta.userUsdc,
      mint,
      pmProgram: m.programs.pm,
      pmMarket,
      yesMint: m.yesMint,
      noMint: m.noMint,
      pmVault: m.pmVault,
      escrowUsdc: ta.escrowUsdc,
      escrowYes: ta.escrowYes,
      escrowNo: ta.escrowNo,
    },
    { programAddress: programs.router },
  );
  const msg = compressTransactionMessageUsingAddressLookupTables(await message([claim], keeper), {
    [address(st.lookupTable)]: momentLookupTableAddresses(m),
  });
  console.log(`claim_protection ${await sendMsg(msg)}`);
  const tr = (await router.fetchEventTrade(rpc, ta.trade)).data;
  const loss = tr.debit - tr.perpPayout - tr.protectionPayout;
  check("trade settled", tr.state === router.TradeState.Settled, `returned ${tr.perpPayout + tr.protectionPayout} of ${tr.debit}`);
  check("loss within max loss", loss <= tr.maxLoss, `${loss} ≤ ${tr.maxLoss}`);
}

process.on("exit", (code) => console.log(`exit ${code}`));
await (process.argv[2] === "settle" ? settle() : open());
const failed = results.some((r) => r.startsWith("FAIL"));
console.log(failed ? "\nCHECK FAILED" : "\nCHECK PASSED");
process.exit(failed ? 1 : 0);
