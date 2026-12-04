/**
 * Devnet only (PRD §5.5 item 7): drive a sim market's price for demos and e2e runs, so the
 * loop doesn't wait on real earnings. Uses the sim's admin price override; `clear` hands the
 * market back to the relayed Phoenix price.
 *
 *   tsx src/sim-oracle-driver.ts NVDA set 182.50
 *   tsx src/sim-oracle-driver.ts NVDA gap +8        (percent, from the current price)
 *   tsx src/sim-oracle-driver.ts NVDA clear
 */
import { connect, loadRole, log, sendTx, simClient } from "./lib/chain.js";

export async function driveOracle(symbol: string, cmd: "set" | "gap" | "clear", value?: number): Promise<bigint> {
  if ((process.env.CLUSTER ?? "devnet") !== "devnet") throw new Error("sim-oracle-driver is devnet only");
  const conn = connect();
  const admin = loadRole("admin");
  const sim = simClient(conn, admin);
  const m = await sim.fetchMarket(symbol);
  if (!m) throw new Error(`no sim market ${symbol}`);
  const current = m.overridePriceE8 > 0n ? m.overridePriceE8 : m.relayPriceE8;
  let price = 0n;
  if (cmd === "set") price = BigInt(Math.round(value! * 1e8));
  if (cmd === "gap") price = (current * BigInt(Math.round((100 + value!) * 1e4))) / 1_000_000n;
  const sig = await sendTx(conn, [await sim.setPriceOverride(admin.publicKey, symbol, price)], [admin]);
  log("sim-oracle-driver", cmd, { symbol, from: current.toString(), to: price.toString(), tx: sig });
  return price;
}

if (process.argv[1]?.endsWith("sim-oracle-driver.ts")) {
  const [symbol, cmd, v] = process.argv.slice(2);
  if (!symbol || !["set", "gap", "clear"].includes(cmd ?? "")) {
    console.error("usage: sim-oracle-driver.ts <SYMBOL> set <price> | gap <±pct> | clear");
    process.exit(2);
  }
  await driveOracle(symbol, cmd as "set", v === undefined ? undefined : Number(v));
}
