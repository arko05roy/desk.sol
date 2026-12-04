import { describe, expect, it } from "vitest";
import { BPS, chooseLeverageBps, computeQuote, QuoteError, type QuoteInputs } from "./engine.js";
import { toQuote } from "./to-quote.js";

/** pm-AMM-like quote: 2% fee off the top, YES at a fixed price (bps). */
const flatYes = (priceBps: bigint) => (usdcIn: bigint) => {
  const feeUsdc = (usdcIn * 200n) / BPS;
  return { yesOut: ((usdcIn - feeUsdc) * BPS) / priceBps, feeUsdc };
};

const base: QuoteInputs = {
  maxLoss: 50_000_000n,
  side: "UP",
  expectedMoveBps: 800,
  markPrice: 180_00000000n,
  maxLeverageBps: 200_000,
  mmBps: 250,
  takerFeeBps: 5,
  quoteYes: flatYes(1_500n),
};

// mulberry32: deterministic, so a failure reproduces.
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const int = (r: () => number, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));

describe("computeQuote", () => {
  it("quotes a $50 UP trade", () => {
    const q = computeQuote(base);
    expect(q.premium).toBe(10_000_000n);
    expect(q.pmFee).toBe(200_000n);
    expect(q.margin + q.premium + q.feesEst).toBeLessThanOrEqual(q.maxLoss);
    // L = 1/(1.5×8% + 2.5%) = 6.896x
    expect(q.leverageBps).toBe(68_965n);
    expect(q.liqDistanceBps).toBeGreaterThanOrEqual(1_200n); // floored; exact check is in the properties
    expect(q.liqPrice).toBeLessThan(base.markPrice);
    expect(q.upsideEst).toBeGreaterThan(0n);
  });

  it("puts the DOWN liquidation price above the mark", () => {
    const q = computeQuote({ ...base, side: "DOWN" });
    expect(q.liqPrice).toBeGreaterThan(base.markPrice);
  });

  it("caps leverage at the market max", () => {
    expect(computeQuote({ ...base, expectedMoveBps: 10, maxLeverageBps: 100_000 }).leverageBps).toBe(100_000n);
  });

  it("refuses moves that need less than 1x", () => {
    expect(() => chooseLeverageBps(7_000n, 15_000n, 250n, 200_000n)).toThrow(QuoteError);
  });

  it("refuses a pool that returns no YES", () => {
    expect(() => computeQuote({ ...base, quoteYes: () => ({ yesOut: 0n, feeUsdc: 0n }) })).toThrow(
      /no protection/,
    );
  });

  it("refuses a max loss too small to cover the network buffer", () => {
    expect(() => computeQuote({ ...base, maxLoss: 50_000n })).toThrow(QuoteError);
  });

  it("maps to the shared Quote schema", () => {
    const q = toQuote(computeQuote(base), {
      id: "8c6b1c2a-6b5e-4b4a-9d6c-0f3c1a2b3c4d",
      momentId: "ORCL-2026Q4-EARN",
      now: new Date("2026-12-04T00:00:00Z"),
    });
    expect(q.expiresAt).toBe("2026-12-04T00:00:15.000Z");
    expect(q.leverage).toBeCloseTo(6.8965);
    expect(q.markPrice).toBe(180);
  });
});

describe("properties (20k random inputs)", () => {
  const r = rng(0xdec5);
  const cases: QuoteInputs[] = [];
  for (let i = 0; i < 20_000; i++) {
    cases.push({
      maxLoss: BigInt(int(r, 1, 250_000)) * 1_000n, // $0.001 … $250
      side: r() < 0.5 ? "UP" : "DOWN",
      expectedMoveBps: int(r, 0, 4_000),
      markPrice: BigInt(int(r, 1, 2_000_000)) * 100_000n,
      maxLeverageBps: int(r, 10_000, 500_000),
      mmBps: int(r, 0, 2_000),
      takerFeeBps: int(r, 0, 100),
      quoteYes: flatYes(BigInt(int(r, 50, 9_950))),
      config: { kBps: int(r, 10_000, 30_000), premiumShareBps: int(r, 1_500, 2_500) },
    });
  }

  it("never exceeds max loss, and the liquidation distance beats k × move", () => {
    let quoted = 0;
    for (const c of cases) {
      let q;
      try {
        q = computeQuote(c);
      } catch (e) {
        expect(e).toBeInstanceOf(QuoteError);
        continue;
      }
      quoted++;
      expect(q.margin + q.premium + q.feesEst).toBeLessThanOrEqual(q.maxLoss);
      expect(q.margin).toBeGreaterThan(0n);
      expect(q.leverageBps).toBeGreaterThanOrEqual(BPS);
      expect(q.leverageBps).toBeLessThanOrEqual(BigInt(c.maxLeverageBps));
      // exact rational check: (M − maint)/N > k·move
      const maint = (q.notional * BigInt(c.mmBps)) / BPS;
      const k = BigInt(c.config!.kBps!);
      expect((q.margin - maint) * BPS * BPS).toBeGreaterThan(k * BigInt(c.expectedMoveBps) * q.notional);
    }
    expect(quoted).toBeGreaterThan(10_000);
  });

  it("uses the budget: one more base unit of margin would break the cap", () => {
    for (const c of cases.slice(0, 2_000)) {
      let q;
      try {
        q = computeQuote(c);
      } catch {
        continue;
      }
      const m = q.margin + 1n;
      const n = (m * q.leverageBps) / BPS;
      const f = (n * BigInt(c.takerFeeBps) + BPS - 1n) / BPS;
      expect(m + 2n * f + q.premium + q.networkFee).toBeGreaterThan(q.maxLoss);
    }
  });
});
