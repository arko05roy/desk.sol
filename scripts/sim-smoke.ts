/**
 * C3 check (PRD §7): through SimPerpVenue on devnet, open a 10x UP position, move the
 * override price by +5% and by -5%, close, and check the payout to the base unit.
 *
 *   pnpm tsx scripts/sim-smoke.ts [SYMBOL]     # default NVDA
 *
 * Roles: admin sets/clears the override; keeper plays the user. The override is always
 * cleared at the end so the market returns to the relayed Phoenix price.
 */
import "dotenv/config";
import { Connection, PublicKey } from "@solana/web3.js";
import { MUSDC_MINT_DEVNET } from "@desk/shared";
import { SimClient, SimPerpVenue, simMath } from "@desk/venues";
import { fmt, loadKeypair, sendV0, tokenBalance } from "./lib/web3.js";

const SYMBOL = process.argv[2] ?? "NVDA";
const MARGIN = 10_000_000n; // $10
const LEVERAGE = 10;

const conn = new Connection(process.env.RPC_URL ?? "https://api.devnet.solana.com", "confirmed");
const mint = new PublicKey(process.env.MUSDC_MINT ?? MUSDC_MINT_DEVNET);
const [admin, user] = [loadKeypair("admin"), loadKeypair("keeper")];
const sim = new SimClient(conn, new PublicKey(process.env.DESK_PERP_SIM_PROGRAM_ID ?? ""), admin);
const venue = new SimPerpVenue(sim, mint);

let failed = 0;
const check = (name: string, ok: boolean, detail: string) => {
  if (!ok) failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}: ${detail}`);
};
const setOverride = async (priceE8: bigint) =>
  sendV0(conn, [await sim.setPriceOverride(admin.publicKey, SYMBOL, priceE8)], [admin]);

const market = await sim.fetchMarket(SYMBOL);
if (!market) throw new Error(`no sim market ${SYMBOL}`);
const entry = await venue.markPriceE8(SYMBOL); // live relayed Phoenix price
const fee = (n: bigint) => simMath.bpsOfCeil(n, BigInt(market.takerFeeBps));
console.log(`${SYMBOL}: relayed $${Number(entry) / 1e8}, ${market.maxLeverageBps / 1e4}x max, mm ${market.mmBps} bps, fee ${market.takerFeeBps} bps\n`);

async function round(label: string, movePct: number) {
  console.log(`${label}`);
  await setOverride(entry); // freeze so the relay can't move it mid-test
  const before = await tokenBalance(conn, mint, user.publicKey);
  const open = await venue.buildOpenIsolated({
    authority: user.publicKey,
    symbol: SYMBOL,
    side: "UP",
    marginUsdc: MARGIN,
    leverage: LEVERAGE,
    delegate: admin.publicKey,
  });
  console.log(`  opened ${open.positionRef} tx ${await sendV0(conn, open.ixs, [user])}`);
  const pos = await venue.position(open.positionRef);
  const n = simMath.notional(MARGIN, BigInt(LEVERAGE * 10_000));
  check("entry = frozen price", pos.entry === Number(entry) / 1e8, `$${pos.entry}`);
  check("debited margin + open fee", before - (await tokenBalance(conn, mint, user.publicKey)) === MARGIN + fee(n), `${fmt(MARGIN + fee(n))}`);

  const exit = (entry * BigInt(Math.round((100 + movePct) * 100))) / 10_000n;
  await setOverride(exit);
  const live = await venue.position(open.positionRef);
  const expectedPnl = simMath.pnl("UP", n, entry, exit);
  check("unrealized PnL", live.unrealizedPnl === expectedPnl, `${fmt(live.unrealizedPnl)} at $${Number(exit) / 1e8}`);

  const mid = await tokenBalance(conn, mint, user.publicKey);
  // Close as the delegate (admin stands in for the router PDA): funds must still go to the owner.
  console.log(`  closed by delegate, tx ${await sendV0(conn, await venue.buildClose({ authority: admin.publicKey, positionRef: open.positionRef }), [admin])}`);
  const after = await tokenBalance(conn, mint, user.publicKey);
  const expectedPayout = simMath.payout(MARGIN, expectedPnl, fee(n), (n * BigInt(market!.maxProfitBps)) / 10_000n);
  check("payout to owner", after - mid === expectedPayout, `${fmt(after - mid)} (expected ${fmt(expectedPayout)})`);
  check("net = pnl − fees", after - before === expectedPnl - 2n * fee(n), `${fmt(after - before)}`);
  check("position closed", (await sim.fetchPosition(new PublicKey(open.positionRef))) === null, "account gone, rent refunded");
}

try {
  await round("+5%", 5);
  await round("−5%", -5);
} finally {
  await setOverride(0n);
  const back = await sim.fetchMarket(SYMBOL);
  console.log(`\noverride cleared: ${back?.overridePriceE8 === 0n ? "yes, back on relay" : "NO"}`);
}
console.log(failed ? `\nC3 check FAILED (${failed})` : "\nC3 check passed.");
process.exit(failed ? 1 : 0);
