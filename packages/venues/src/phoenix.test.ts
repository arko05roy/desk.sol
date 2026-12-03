import { describe, expect, it } from "vitest";
import { isListed, mirrorParams, toPriceE8, type PhoenixMarket } from "./phoenix.js";

const nvda: PhoenixMarket = {
  symbol: "NVDA",
  marketStatus: "active",
  marketPubkey: "AzySnZQCNjkQMtm5ZDd2FjKYTjBoNb5Bv5Dsm3WyRkbj",
  takerFee: 0.00035,
  isolatedOnly: false,
  leverageTiers: [{ maxLeverage: 20, maxSizeBaseLots: 1 }],
  riskFactors: { maintenanceBps: 5_000 },
  metadata: { name: "NVIDIA", assetClass: "equities" },
};

describe("mirrorParams", () => {
  it("maps NVDA (values read from the live API on 2026-12-04)", () => {
    expect(mirrorParams(nvda)).toEqual({ symbol: "NVDA", maxLeverageBps: 200_000, mmBps: 250, takerFeeBps: 4 });
  });
  it("10x market", () => {
    const p = mirrorParams({ ...nvda, leverageTiers: [{ maxLeverage: 10, maxSizeBaseLots: 1 }] });
    expect(p.maxLeverageBps).toBe(100_000);
    expect(p.mmBps).toBe(500);
  });
  it("whole-bps fee is not bumped", () => {
    expect(mirrorParams({ ...nvda, takerFee: 0.0005 }).takerFeeBps).toBe(5);
  });
  it("rejects a market whose maintenance equals initial margin", () => {
    expect(() => mirrorParams({ ...nvda, riskFactors: { maintenanceBps: 10_000 } })).toThrow();
  });
});

describe("isListed", () => {
  it("equities only, active only", () => {
    expect(isListed(nvda)).toBe(true);
    expect(isListed({ ...nvda, metadata: { ...nvda.metadata, assetClass: "crypto" } })).toBe(false);
    expect(isListed({ ...nvda, marketStatus: "paused" })).toBe(false);
  });
});

describe("toPriceE8", () => {
  it("is exact", () => {
    expect(toPriceE8(148.64)).toBe(14_864_000_000n);
    expect(toPriceE8(0.1)).toBe(10_000_000n);
    expect(toPriceE8(346.23)).toBe(34_623_000_000n);
  });
  it("rejects non-positive", () => {
    expect(() => toPriceE8(0)).toThrow();
  });
});
