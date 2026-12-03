/**
 * B3 (PRD §7): price impact and fee for protection premiums $5–$50 at seed sizes $500–$5,000.
 *
 * Method: create ONE real market on devnet with a small seed and the production shape
 * (GAP market priced at the configured initial probability, lasting the T-48h lead plus window).
 * The pm-AMM curve is homogeneous in L, and L_0, reserves and the vault all scale linearly
 * with the first deposit, so the account is scaled to each seed size and quoted with the
 * program-exact `quoteSwap` at several times before expiry (liquidity decays as sqrt(T-t)).
 * Writes docs/pm-liquidity.md.
 *
 *   pnpm tsx scripts/pm-liquidity.ts [--market <pubkey>]   # reuse an existing fresh market
 */
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { BN } from "@anchor-lang/core";
import type { MarketAccount } from "@pm-amm/sdk";
import { MUSDC_MINT_DEVNET, PMAMM_PROGRAM_ID } from "@desk/shared";
import { PmAmmVenue, marketState, quoteSwap } from "@desk/venues";
import { loadKeypair } from "./lib/web3.js";

const RPC_URL = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const BASE_SEED = 10; // mUSDC actually deposited on devnet
const INITIAL_PRICE_BPS = 2_000; // GAP market prior: ~20% chance of a hard gap
const LIFETIME_S = 72 * 3_600; // created T-48h, window closes ~T+16h, plus buffer
const SEEDS = [500, 1_000, 2_500, 5_000];
const PREMIUMS = [5, 10, 25, 50];
/** Seconds before expiry at which a user would buy: at trading open, mid-window, late. */
const HORIZONS: [string, number][] = [
  ["window open (T-24h, ~40h left)", 40 * 3_600],
  ["near event (~16h left)", 16 * 3_600],
  ["late (1h left)", 3_600],
];

const venue = new PmAmmVenue({
  rpcUrl: RPC_URL,
  programId: process.env.PMAMM_PROGRAM_ID ?? PMAMM_PROGRAM_ID,
  collateralMint: process.env.MUSDC_MINT ?? MUSDC_MINT_DEVNET,
  authority: loadKeypair("admin"),
});

const argIdx = process.argv.indexOf("--market");
let marketPk: PublicKey;
if (argIdx > 0 && process.argv[argIdx + 1]) {
  marketPk = new PublicKey(process.argv[argIdx + 1]!);
} else {
  const c = await venue.createMarket({
    name: "desk liquidity probe",
    endTs: Math.floor(Date.now() / 1000) + LIFETIME_S,
    initialPriceBps: INITIAL_PRICE_BPS,
    seedUsdc: BigInt(BASE_SEED) * 1_000_000n,
  });
  marketPk = c.market;
  console.log(`probe market ${marketPk.toBase58()} tx ${c.signature}`);
}
const base = await venue.fetchMarket(marketPk);
if (Number(base.totalYesDistributed) !== 0 || Number(base.totalNoDistributed) !== 0) {
  console.warn("warning: probe market has traded; results reflect its current state");
}

/** Scales an untraded market's liquidity by an integer factor. Times are left untouched. */
function scaled(m: MarketAccount, factor: number): MarketAccount {
  const f = new BN(factor);
  return { ...m, lZero: m.lZero.mul(f), reserveYes: m.reserveYes.mul(f), reserveNo: m.reserveNo.mul(f) };
}

const endTs = base.endTs.toNumber();
const startPrice = marketState(base, endTs - HORIZONS[0]![1]).price;
const lines: string[] = [];
const out = (s = "") => lines.push(s);

out("# pm-AMM protection liquidity (B3)");
out();
out(`Generated ${new Date().toISOString()} by \`scripts/pm-liquidity.ts\` from devnet market \`${marketPk.toBase58()}\`.`);
out();
out(`Setup: Predict pm-AMM, GAP market seeded at YES = ${(INITIAL_PRICE_BPS / 100).toFixed(0)}%, created ${LIFETIME_S / 3600}h before expiry (the T-48h creation lead plus window and buffer). The base market was seeded with ${BASE_SEED} mUSDC and scaled linearly to each seed size, which is exact for this curve because L, reserves and vault are all linear in the first deposit. Quotes use the program-exact \`quoteSwap\` (fee included, accrued to the quote time).`);
out();
out("Columns: **YES out** is the payout in $ if the gap happens. **Avg price** is premium / YES. **Impact** is avg price versus the pool's marginal price before the trade. **Fee** is the 2% USDC-leg fee (half to desk.sol as creator).");

for (const [label, left] of HORIZONS) {
  const now = endTs - left;
  out();
  out(`## Buying ${label}`);
  out();
  out(`Marginal YES price before trade: ${(marketState(base, now).price * 100).toFixed(2)}%`);
  out();
  out(`| Seed \\ Premium | ${PREMIUMS.map((p) => `$${p}`).join(" | ")} |`);
  out(`|---|${PREMIUMS.map(() => "---").join("|")}|`);
  for (const seed of SEEDS) {
    const m = scaled(base, seed / BASE_SEED);
    const p0 = marketState(m, now).price;
    const cells = PREMIUMS.map((prem) => {
      const q = quoteSwap(m, "usdcToYes", prem * 1_000_000, now);
      const yes = q.out / 1e6;
      const avg = prem / yes;
      const impact = (avg / p0 - 1) * 100;
      return `${yes.toFixed(2)} YES · avg ${(avg * 100).toFixed(1)}¢ · +${impact.toFixed(1)}% · fee $${(q.fee / 1e6).toFixed(2)}`;
    });
    out(`| $${seed.toLocaleString("en-US")} | ${cells.join(" | ")} |`);
  }
}

// Recommendation: smallest seed keeping impact under 10% for a $50 premium at window open.
const now0 = endTs - HORIZONS[0]![1];
const impactAt = (seed: number, prem: number, now: number) => {
  const m = scaled(base, seed / BASE_SEED);
  const q = quoteSwap(m, "usdcToYes", prem * 1_000_000, now);
  return (prem / (q.out / 1e6) / marketState(m, now).price - 1) * 100;
};
const rec = SEEDS.find((s) => impactAt(s, 50, now0) < 10);
out();
out("## Answer to brand.md §16.3 (how much to seed per protection market)");
out();
out(`- Starting YES price ${(startPrice * 100).toFixed(1)}% at window open.`);
out(
  rec
    ? `- The smallest tested seed that keeps a $50 premium under 10% price impact at window open is **$${rec.toLocaleString("en-US")}**.`
    : `- No tested seed keeps a $50 premium under 10% impact at window open; seed more than $${SEEDS.at(-1)!.toLocaleString("en-US")} or cap premiums lower.`,
);
out("- Impact rises as expiry nears because pm-AMM liquidity decays as sqrt(T-t). The quote engine must cap premium by current pool depth, not by the seed size, and re-quote every 15 s (PRD §5.3).");
out("- Each open trade buys on the same pool, so impact compounds across users within a moment. Per-moment open interest caps (PRD §2.5) should be set from these numbers.");

const outPath = join(import.meta.dirname, "..", "docs", "pm-liquidity.md");
mkdirSync(join(import.meta.dirname, "..", "docs"), { recursive: true });
writeFileSync(outPath, lines.join("\n") + "\n");
console.log(lines.join("\n"));
console.log(`\nwrote ${outPath}`);
process.exit(0); // web3.js websockets keep the loop alive
