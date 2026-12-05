/**
 * S5 (PRD-stocks §7): 90-day backtest of the holder vault, one APY per symbol, with the
 * assumptions written next to the numbers. Reads only public Phoenix data:
 *   GET /v1/funding/{symbol}/rates   realized hourly funding (percent of notional per hour)
 *   GET /v1/candles_v2/{symbol}      1h mark candles (touches are judged on mark high/low)
 *
 * Per symbol, on deposits D (the vault's tokens, short 1:1 so price moves cancel):
 *   funding  = Σ_hours rate × D                          (+ = longs paid shorts: the vault earns)
 *   refunds  = Σ_windows Σ_sides R × (p − touched)       (the vault is the touch-market LP: it
 *              keeps the refund cost p·R, priced by our own touchPrior, and pays R when the
 *              price reached the level inside the window)
 *   hedge    = resets × 2 × takerFee × D                 (a token-sized short stays hedged as price
 *              moves; it is only re-opened, for fresh margin, after a marginResetBps move against it)
 *   APY      = (funding + refunds − hedge) / D × 365 / days
 *
 *   pnpm tsx scripts/s5-backtest.ts      → docs/s5-apy.md, docs/s5-apy.json
 */
import { mkdirSync, writeFileSync } from "node:fs";
import {
  DEFAULT_HOURLY_SIGMA_BPS,
  DEFAULT_REFUND_DISTANCE_BPS,
  HOURLY_SIGMA_BPS,
  REFUND_DISTANCE_BPS,
  VAULT_DEFAULTS,
} from "@desk/shared";
import { touchPrior } from "@desk/quote";
import { assetClassOf, isListed, mirrorParams, PhoenixClient } from "@desk/venues";

const BASE = "https://perp-api.phoenix.trade";
const DAYS = Number(process.env.S5_DAYS ?? 90);
const D = Number(process.env.S5_DEPOSITS_USD ?? VAULT_DEFAULTS.maxTokensUsd);
const WINDOW_H = Number(process.env.S5_WINDOW_H ?? 4);
/** Refunded trades per window per side, and the refund each one buys (USD). */
const TRADES = Number(process.env.S5_TRADES_PER_SIDE ?? 1);
const REFUND_USD = Number(process.env.S5_REFUND_USD ?? 10);
const MM_BUFFER_BPS = 100;
const RESET = VAULT_DEFAULTS.marginResetBps / 10_000;

const nowMs = Date.now();
const fromMs = nowMs - DAYS * 86_400_000;

async function get<T>(path: string): Promise<T> {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(BASE + path);
    if (r.ok) return (await r.json()) as T;
    if (r.status === 404) throw new Error(`404 ${path}`);
    await new Promise((s) => setTimeout(s, 1000 * (i + 1)));
  }
  throw new Error(`failed ${path}`);
}

interface Bar {
  time: number;
  markHigh?: number | null;
  markLow?: number | null;
  markClose?: number | null;
  high: number;
  low: number;
  close: number;
}

interface Row {
  symbol: string;
  assetClass: string;
  days: number;
  fundingApy: number;
  refundApy: number;
  hedgeApy: number;
  apy: number;
  windows: number;
  touchRate: number;
  avgPrior: number;
  rebalances: number;
  distanceBps: number;
  sigmaBps: number;
  realizedSigmaBps: number;
}

async function one(symbol: string, assetClass: string, mmBps: number, takerFeeBps: number): Promise<Row> {
  const f = await get<{ rates: { timestamp: number | string; fundingRatePercentage: string }[] }>(
    `/v1/funding/${symbol}/rates?startTime=${fromMs}&endTime=${nowMs}&limit=10000`,
  );
  const funding = f.rates.reduce((s, r) => s + Number(r.fundingRatePercentage) / 100, 0) * D;

  const bars: Bar[] = [];
  let cursor: string | null = null;
  do {
    const q: string = cursor ? `cursor=${encodeURIComponent(cursor)}` : `timeframe=1h&from=${fromMs}&to=${nowMs}&limit=10000`;
    const c = await get<{ bars: Bar[]; page?: { hasMore: boolean; nextCursor: string | null } }>(`/v1/candles_v2/${symbol}?${q}`);
    bars.push(...c.bars);
    cursor = c.page?.hasMore ? c.page.nextCursor : null;
  } while (cursor);
  const hi = (b: Bar) => b.markHigh ?? b.high;
  const lo = (b: Bar) => b.markLow ?? b.low;
  const cl = (b: Bar) => b.markClose ?? b.close;

  // Refund windows: every WINDOW_H hours, opened at the previous close.
  const distanceBps = Math.max(REFUND_DISTANCE_BPS[symbol] ?? DEFAULT_REFUND_DISTANCE_BPS, mmBps + MM_BUFFER_BPS);
  const sigma = HOURLY_SIGMA_BPS[symbol] ?? DEFAULT_HOURLY_SIGMA_BPS;
  let refunds = 0;
  let windows = 0;
  let touches = 0;
  let priorSum = 0;
  for (let i = 1; i + WINDOW_H <= bars.length; i += WINDOW_H) {
    const open = cl(bars[i - 1]!);
    if (!(open > 0)) continue;
    const span = bars.slice(i, i + WINDOW_H);
    for (const dir of ["down", "up"] as const) {
      const level = dir === "down" ? open * (1 - distanceBps / 10_000) : open * (1 + distanceBps / 10_000);
      const touched = span.some((b) => (dir === "down" ? lo(b) <= level : hi(b) >= level)) ? 1 : 0;
      const p = touchPrior({ distanceBps, sigmaHourlyBps: sigma, remainingS: WINDOW_H * 3600, dir }) / 10_000;
      refunds += TRADES * REFUND_USD * (p - touched);
      touches += touched;
      priorSum += p;
    }
    windows++;
  }

  // Hedge: one open, then a reset (close + reopen, fresh margin) after a RESET move up.
  let rebalances = 0;
  let ref = bars.length ? cl(bars[0]!) : 0;
  for (const b of bars) {
    if (ref > 0 && hi(b) / ref - 1 > RESET) {
      rebalances++;
      ref = cl(b);
    }
  }
  // Realized hourly volatility (log returns), to compare with the sigma refunds are priced at.
  const rets = bars.slice(1).map((b, i) => Math.log(cl(b) / cl(bars[i]!))).filter(Number.isFinite);
  const mean = rets.reduce((x, y) => x + y, 0) / Math.max(rets.length, 1);
  const realizedSigmaBps = Math.round(Math.sqrt(rets.reduce((x, y) => x + (y - mean) ** 2, 0) / Math.max(rets.length - 1, 1)) * 10_000);
  const hedge = (1 + rebalances * 2) * (takerFeeBps / 10_000) * D;
  const days = bars.length ? (bars.at(-1)!.time - bars[0]!.time) / 86_400_000 : DAYS;
  const yr = (x: number) => (x / D) * (365 / Math.max(days, 1));
  return {
    symbol,
    assetClass,
    days: Math.round(days),
    fundingApy: yr(funding),
    refundApy: yr(refunds),
    hedgeApy: -yr(hedge),
    apy: yr(funding + refunds - hedge),
    windows,
    touchRate: windows ? touches / (2 * windows) : 0,
    avgPrior: windows ? priorSum / (2 * windows) : 0,
    rebalances,
    distanceBps,
    sigmaBps: sigma,
    realizedSigmaBps,
  };
}

const markets = (await new PhoenixClient().markets()).filter(isListed);
const rows: Row[] = [];
const failed: string[] = [];
for (const m of markets) {
  const p = mirrorParams(m);
  try {
    rows.push(await one(m.symbol, assetClassOf(m) ?? "other", p.mmBps, p.takerFeeBps));
    process.stdout.write(".");
  } catch (e) {
    failed.push(`${m.symbol}: ${(e as Error).message}`);
  }
}
console.log();
rows.sort((a, b) => b.apy - a.apy);

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const md = [
  `# S5: holder-vault APY backtest (${DAYS} days to ${new Date(nowMs).toISOString().slice(0, 10)})`,
  "",
  "Generated by `scripts/s5-backtest.ts` from public Phoenix data. Past data, a model, devnet: not a promise of returns.",
  "",
  "## Assumptions",
  `- Deposits per symbol: $${D.toLocaleString()} (the per-symbol cap), hedged 1:1 with a short, so price moves cancel.`,
  "- Funding: Phoenix's realized hourly funding (`/v1/funding/{symbol}/rates`) on the short's notional. Positive funding means longs paid shorts.",
  `- Refunds: one ${WINDOW_H}-hour window after another. Each window, ${TRADES} refunded trade per side buys a $${REFUND_USD} refund at our own touchPrior price (no pm-AMM fee or slippage counted for the vault). The vault keeps the cost and pays the refund when the mark touched the level (hourly mark high/low).`,
  "- Level distance: the symbol's refund distance (session-open value; closed-session narrowing ignored), at least mm + 1%.",
  `- Hedge: the short is sized in tokens, so it stays hedged as price moves. Cost = one open, plus a close + reopen at the Phoenix taker fee after each ${VAULT_DEFAULTS.marginResetBps / 100}% move up (fresh margin before a 2× short liquidates). Deposit/withdraw flows not modelled.`,
  "- Not counted: the creator-fee share (VAULT_CREATOR_SHARE), buffer idle yield, sim spread, gas, and refund demand changing with volatility.",
  "",
  "## Results",
  "",
  "Touch rate is how often the level was actually reached per window and side; \"priced\" is what touchPrior charged for. Sigma is the hourly volatility refunds are priced at vs the realized one: where realized is far higher, refunds are underpriced and the refund column goes negative.",
  "",
  "| Symbol | Class | APY | Funding | Refunds | Hedge fees | Touch rate (priced) | Sigma priced / realized | Resets |",
  "|---|---|---:|---:|---:|---:|---:|---:|---:|",
  ...rows.map(
    (r) =>
      `| ${r.symbol} | ${r.assetClass} | **${pct(r.apy)}** | ${pct(r.fundingApy)} | ${pct(r.refundApy)} | ${pct(r.hedgeApy)} | ${pct(r.touchRate)} (${pct(r.avgPrior)}) | ${r.sigmaBps} / ${r.realizedSigmaBps} bps | ${r.rebalances} |`,
  ),
  "",
  failed.length ? `Skipped (no data): ${failed.join("; ")}` : "",
].join("\n");
mkdirSync("docs", { recursive: true });
writeFileSync("docs/s5-apy.md", md);
writeFileSync(
  "packages/shared/src/s5-apy.ts",
  `/** Generated by scripts/s5-backtest.ts (${DAYS} days to ${new Date(nowMs).toISOString().slice(0, 10)}). Do not edit. Per-symbol backtest APY, fraction. */\nexport const S5_APY_ASOF = "${new Date(nowMs).toISOString().slice(0, 10)}";\nexport const S5_APY_DAYS = ${DAYS};\nexport const S5_APY: Record<string, number> = ${JSON.stringify(Object.fromEntries(rows.map((r) => [r.symbol, Math.round(r.apy * 10_000) / 10_000])), null, 2)};\n`,
);
writeFileSync("docs/s5-apy.json", JSON.stringify({ generatedAt: new Date(nowMs).toISOString(), days: DAYS, depositsUsd: D, windowH: WINDOW_H, tradesPerSide: TRADES, refundUsd: REFUND_USD, rows, failed }, null, 2));
const med = rows.map((r) => r.apy).sort((a, b) => a - b)[Math.floor(rows.length / 2)] ?? 0;
console.log(`${rows.length} symbols, median APY ${pct(med)}; top: ${rows.slice(0, 5).map((r) => `${r.symbol} ${pct(r.apy)}`).join(", ")}; failed ${failed.length}`);
