import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import type { PhoenixMarket, SimMarketState } from "@desk/venues";
import { DEFAULT_MAX_PROFIT_BPS, planSync } from "./market-sync.js";

const pm = (symbol: string, extra: Partial<PhoenixMarket> = {}): PhoenixMarket => ({
  symbol,
  marketStatus: "active",
  marketPubkey: "x",
  takerFee: 0.00035,
  isolatedOnly: false,
  leverageTiers: [{ maxLeverage: 20, maxSizeBaseLots: 1 }],
  riskFactors: { maintenanceBps: 5_000 },
  metadata: { name: symbol, assetClass: "equities" },
  ...extra,
});

const sim = (symbol: string, extra: Partial<SimMarketState> = {}): SimMarketState => ({
  address: PublicKey.default,
  symbol,
  feedId: Array(32).fill(0),
  maxLeverageBps: 200_000,
  mmBps: 250,
  takerFeeBps: 4,
  maxOpenInterest: 0n,
  openInterest: 0n,
  maxProfitBps: DEFAULT_MAX_PROFIT_BPS,
  overridePriceE8: 0n,
  priceSource: "relay",
  relayPriceE8: 0n,
  relayPublishTs: 0,
  relaySourceSlot: 0n,
  active: true,
  ...extra,
});

describe("planSync", () => {
  it("creates, updates, deactivates and skips", () => {
    const phx = [
      pm("NVDA"),
      pm("AAPL", { leverageTiers: [{ maxLeverage: 10, maxSizeBaseLots: 1 }] }),
      pm("BTC", { metadata: { name: "BTC", assetClass: "crypto" } }),
      pm("ANT"),
    ];
    const plan = planSync(phx, new Set(["NVDA", "AAPL", "BTC"]), [sim("AAPL"), sim("GONE")]);
    expect(plan.create.map((c) => c.symbol)).toEqual(["NVDA"]);
    expect(plan.create[0]!.params).toMatchObject({ maxLeverageBps: 200_000, mmBps: 250, takerFeeBps: 4, priceSource: "relay", active: true });
    expect(plan.update).toEqual([expect.objectContaining({ symbol: "AAPL", changed: ["maxLeverageBps", "mmBps"] })]);
    expect(plan.deactivate.map((d) => d.symbol)).toEqual(["GONE"]);
    expect(plan.skipped).toEqual([{ symbol: "ANT", reason: "no live Phoenix price" }]);
  });

  it("is a no-op when in sync, and keeps admin-set caps", () => {
    const plan = planSync([pm("NVDA")], new Set(["NVDA"]), [sim("NVDA", { maxOpenInterest: 5n, maxProfitBps: 1_000 })]);
    expect(plan.create.length + plan.update.length + plan.deactivate.length).toBe(0);
  });
});
