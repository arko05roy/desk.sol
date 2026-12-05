/**
 * C2 check (PRD §7, amended for the Phoenix price relay):
 *   - sim market count == active Phoenix equity/ETF, commodity and FX markets with a live price
 *   - every active sim market has a relayed price under MAX_PRICE_AGE_S old (cluster clock)
 *   - every relayed price is within 1% of Phoenix's current mark
 *
 *   pnpm tsx scripts/sim-check.ts
 */
import "dotenv/config";
import { Connection, PublicKey } from "@solana/web3.js";
import { MAX_PRICE_AGE_S } from "@desk/shared";
import { PhoenixClient, SimClient, isListed } from "@desk/venues";

const conn = new Connection(process.env.RPC_URL ?? "https://api.devnet.solana.com", "confirmed");
const sim = new SimClient(conn, new PublicKey(process.env.DESK_PERP_SIM_PROGRAM_ID ?? ""));
const phx = new PhoenixClient();

const [markets, stats, simMarkets, slot] = await Promise.all([
  phx.markets(),
  phx.latestStats(),
  sim.fetchMarkets(),
  conn.getSlot(),
]);
const chainNow = (await conn.getBlockTime(slot)) ?? Math.floor(Date.now() / 1000);
const mark = new Map(stats.filter((s) => s.mark_price > 0).map((s) => [s.symbol, s.mark_price]));
const expected = markets.filter((m) => isListed(m) && mark.has(m.symbol)).map((m) => m.symbol).sort();
const active = simMarkets.filter((m) => m.active);

let failed = 0;
const check = (name: string, ok: boolean, detail: string) => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}: ${detail}`);
};

const simSymbols = active.map((m) => m.symbol).sort();
const missing = expected.filter((s) => !simSymbols.includes(s));
const extra = simSymbols.filter((s) => !expected.includes(s));
check("market count", missing.length === 0 && extra.length === 0, `${simSymbols.length} sim vs ${expected.length} Phoenix${missing.length ? ` missing ${missing}` : ""}${extra.length ? ` extra ${extra}` : ""}`);

const ages = active.map((m) => ({ s: m.symbol, age: chainNow - m.relayPublishTs, p: Number(m.relayPriceE8) / 1e8 }));
const stale = ages.filter((a) => a.age > MAX_PRICE_AGE_S || a.p === 0);
const worst = ages.reduce((w, a) => (a.age > w.age ? a : w), { s: "-", age: -Infinity, p: 0 });
check("fresh prices", stale.length === 0, `max age ${worst.age}s (${worst.s}), limit ${MAX_PRICE_AGE_S}s${stale.length ? `; stale: ${stale.map((a) => `${a.s}=${a.age}s`).join(", ")}` : ""}`);

const off = ages.filter((a) => {
  const m = mark.get(a.s);
  return !m || Math.abs(a.p / m - 1) > 0.01;
});
check("prices match Phoenix (±1%)", off.length === 0, off.length ? off.map((a) => `${a.s} ${a.p} vs ${mark.get(a.s)}`).join(", ") : `${ages.length} markets`);

const sample = ["NVDA", "SKHY", "SPY", "GOLD", "WTIOIL", "USDJPY", "EURUSD"].map((s) => ages.find((a) => a.s === s)).filter(Boolean);
console.log(`\nsample: ${sample.map((a) => `${a!.s} $${a!.p} (${a!.age}s)`).join("  ")}`);
console.log(failed ? `\nC2 check FAILED (${failed})` : "\nC2 check passed.");
process.exit(failed ? 1 : 0);
