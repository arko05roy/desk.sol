import { describe, expect, it } from "vitest";
// The venues mirror of the sim's math (pure file, no deps), to cross-check ours.
import * as venuesMath from "../../venues/src/sim-math.js";
import { QuoteError } from "./engine.js";
import { liquidationClearsLevel, quoteHourly, quoteRefunded, simLiqPrice, touchLevels, touchPrior, refundDistanceBps, type BuyQuote } from "./hours.js";

/** Deterministic LCG so failures reproduce. */
function rng(seed: number) {
  let s = BigInt(seed);
  return () => {
    s = (s * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n);
    return Number(s >> 11n) / 2 ** 53;
  };
}
const pick = (r: () => number, lo: number, hi: number) => Math.floor(lo + r() * (hi - lo + 1));

/** A concave, monotone pm-like buy: 2% fee, then price × (1 + impact). */
function pool(priceBps: number, depthUsd: number): BuyQuote {
  const depth = BigInt(depthUsd) * 1_000_000n;
  return (usdcIn) => {
    const fee = (usdcIn * 200n + 9_999n) / 10_000n;
    const net = usdcIn - fee;
    const out = (net * 10_000n * depth) / (BigInt(priceBps) * (depth + net));
    return { out, feeUsdc: fee };
  };
}

describe("sim math mirror", () => {
  it("liquidation price and level check agree with venues/sim-math on a grid", () => {
    const r = rng(7);
    for (let i = 0; i < 5_000; i++) {
      const side = r() < 0.5 ? "UP" : "DOWN";
      const E = BigInt(pick(r, 1e6, 5e11));
      const margin = BigInt(pick(r, 1, 3e8));
      const notional = (margin * BigInt(pick(r, 10_000, 1_000_000))) / 10_000n || 1n;
      const mm = BigInt(pick(r, 10, 1_000));
      expect(simLiqPrice(side, margin, notional, mm, E)).toBe(venuesMath.liqPrice(side, margin, notional, mm, E));
      const level = side === "UP" ? E - BigInt(pick(r, 1, Number(E / 2n))) : E + BigInt(pick(r, 1, Number(E / 2n)));
      const probe = side === "UP" ? level + 1n : level - 1n;
      const want = !venuesMath.isLiquidatable(margin, notional, mm, venuesMath.pnl(side, notional, E, probe));
      expect(liquidationClearsLevel(side, margin, notional, mm, E, level)).toBe(want);
    }
  });
});

describe("quoteHourly", () => {
  it("debit = amount, tokens and min out sane", () => {
    const q = quoteHourly({ side: "UP", amount: 10_000_000n, maxAmount: 250_000_000n, buy: pool(5_000, 100) });
    expect(q.debit).toBe(10_000_000n);
    expect(q.tokensOut).toBeGreaterThan(q.minOut);
    expect(q.priceBps).toBeGreaterThan(5_000n); // fee + impact push the average above the spot
  });
  it("cap and zero", () => {
    expect(() => quoteHourly({ side: "UP", amount: 251_000_000n, maxAmount: 250_000_000n, buy: pool(5_000, 100) })).toThrow(QuoteError);
    expect(() => quoteHourly({ side: "UP", amount: 0n, maxAmount: 250_000_000n, buy: pool(5_000, 100) })).toThrow(QuoteError);
  });
});

describe("touch levels", () => {
  it("away from the open, rounded outward", () => {
    expect(touchLevels(13_213_000_000n, 400)).toEqual({ downE8: 12_684_480_000n, upE8: 13_741_520_000n });
    expect(touchLevels(101n, 400)).toEqual({ downE8: 96n, upE8: 106n });
  });
  it("closed sessions cap the distance at 0.8 × bound", () => {
    expect(refundDistanceBps(600, false, 500)).toBe(600);
    expect(refundDistanceBps(600, true, 500)).toBe(400);
    expect(refundDistanceBps(250, true, 500)).toBe(250);
  });
});

describe("quoteRefunded properties (20k seeded inputs)", () => {
  it("debit ≤ amount, and liquidation is always at or beyond the level", () => {
    const r = rng(42);
    let ok = 0;
    const refused: Record<string, number> = {};
    for (let i = 0; i < 20_000; i++) {
      const side = r() < 0.5 ? "UP" : "DOWN";
      const open = BigInt(pick(r, 1e7, 5e11)); // $0.10 … $5,000
      const d = pick(r, 20, 1_200);
      const lv = touchLevels(open, d);
      const level = side === "UP" ? lv.downE8 : lv.upE8;
      // Entry anywhere between 0.5d past the open toward the level and 1.5d away from it.
      const shift = (BigInt(pick(r, -5_000, 15_000)) * BigInt(d)) / 10_000n;
      const entry = side === "UP" ? (open * (10_000n + shift)) / 10_000n : (open * (10_000n - shift)) / 10_000n;
      const amount = BigInt(pick(r, 10, 250)) * 1_000_000n + BigInt(pick(r, 0, 999_999));
      const mmBps = pick(r, 25, 500);
      const inp = {
        side: side as "UP" | "DOWN",
        amount,
        entryE8: entry,
        levelE8: level,
        mmBps,
        maxLeverageBps: pick(r, 10_000, 1_000_000),
        takerFeeBps: pick(r, 0, 10),
        buyYes: pool(pick(r, 100, 9_900), pick(r, 20, 2_000)),
        refundShareBps: pick(r, 2_000, 9_000),
      };
      let q;
      try {
        q = quoteRefunded(inp);
      } catch (e) {
        expect(e).toBeInstanceOf(QuoteError);
        const code = (e as QuoteError).code;
        refused[code] = (refused[code] ?? 0) + 1;
        continue;
      }
      ok++;
      const ctx = JSON.stringify({ i, side, entry: String(entry), level: String(level), mmBps, lev: String(q.leverageBps) });
      expect(q.debit, ctx).toBeLessThanOrEqual(amount);
      expect(q.debit + q.closeFee + q.networkFee, ctx).toBeLessThanOrEqual(amount);
      expect(q.leverageBps, ctx).toBeGreaterThanOrEqual(10_000n);
      expect(q.leverageBps, ctx).toBeLessThanOrEqual(BigInt(inp.maxLeverageBps));
      expect(liquidationClearsLevel(side, q.margin, q.notional, BigInt(mmBps), entry, level), ctx).toBe(true);
      if (side === "UP") expect(q.liqPriceE8, ctx).toBeLessThanOrEqual(level);
      else expect(q.liqPriceE8, ctx).toBeGreaterThanOrEqual(level);
      // Refund = share of margin (margin is floor(R / share)).
      expect((q.refund * 10_000n) / BigInt(inp.refundShareBps), ctx).toBe(q.margin);
    }
    // Not vacuous: most inputs quote, and every refusal is a typed QuoteError.
    expect(ok).toBeGreaterThan(10_000);
    expect(Object.keys(refused).every((k) => ["MOVE_TOO_LARGE", "MAX_LOSS_TOO_SMALL"].includes(k))).toBe(true);
  });

  it("refuses when entry is at or past the level, or within mm + ε of it", () => {
    const base = { amount: 50_000_000n, mmBps: 50, maxLeverageBps: 1_000_000, takerFeeBps: 5, buyYes: pool(2_000, 200) };
    expect(() => quoteRefunded({ ...base, side: "UP", entryE8: 100_00000000n, levelE8: 100_00000000n })).toThrow("past this hour's refund level");
    expect(() => quoteRefunded({ ...base, side: "UP", entryE8: 100_00000000n, levelE8: 99_45000000n })).toThrow("too close");
    const q = quoteRefunded({ ...base, side: "UP", entryE8: 100_00000000n, levelE8: 96_00000000n });
    expect(q.leverageBps).toBe(222_222n); // floor(1 / (0.04 + 0.005)) = 22.2222x
  });
});

describe("touchPrior", () => {
  it("bounded, falls with distance, rises with time", () => {
    const at = (d: number, s: number) => touchPrior({ distanceBps: d, sigmaHourlyBps: 110, remainingS: s, dir: "down" });
    expect(at(100, 3_600)).toBeGreaterThan(at(150, 3_600));
    expect(at(100, 3_600)).toBeGreaterThan(at(100, 1_200));
    expect(at(5_000, 60)).toBe(100);
    expect(at(1, 3_600)).toBe(9_900);
    // 400 bps at σ = 110 bps/h over an hour: 2·Φ(−3.71) ≈ 0.02% → floored at 1%.
    expect(at(400, 3_600)).toBe(100);
    // 100 bps: 2·Φ(−0.914) ≈ 36%.
    expect(at(100, 3_600)).toBeGreaterThan(3_400);
    expect(at(100, 3_600)).toBeLessThan(3_800);
  });
});
