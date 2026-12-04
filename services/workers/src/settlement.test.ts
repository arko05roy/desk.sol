import { describe, expect, it } from "vitest";
import { router } from "@desk/sdk";
import { checkInvariant, outcome } from "./settlement.js";

const E8 = 100_000_000n;
describe("resolution rule", () => {
  it("gap up / down at, above and below the threshold", () => {
    expect(outcome("GAP_UP", 500, 100n * E8, 105n * E8)).toEqual({ moveBps: 500, yes: true }); // exactly at
    expect(outcome("GAP_UP", 500, 100n * E8, 105n * E8 - 1n).yes).toBe(false); // a hair under
    expect(outcome("GAP_UP", 500, 100n * E8, 120n * E8).yes).toBe(true);
    expect(outcome("GAP_UP", 500, 100n * E8, 80n * E8).yes).toBe(false); // wrong way
    expect(outcome("GAP_DOWN", 500, 100n * E8, 95n * E8)).toEqual({ moveBps: -500, yes: true });
    expect(outcome("GAP_DOWN", 500, 100n * E8, 95n * E8 + 1n).yes).toBe(false);
    expect(outcome("GAP_DOWN", 500, 100n * E8, 130n * E8).yes).toBe(false);
    expect(outcome("GAP_UP", 500, 100n * E8, 100n * E8)).toEqual({ moveBps: 0, yes: false }); // flat
    expect(outcome("GAP_DOWN", 500, 100n * E8, 100n * E8).yes).toBe(false);
  });
  it("exactly one side can be YES", () => {
    for (const close of [50n, 94n, 95n, 99n, 100n, 101n, 105n, 106n, 200n]) {
      const up = outcome("GAP_UP", 500, 100n * E8, close * E8).yes;
      const down = outcome("GAP_DOWN", 500, 100n * E8, close * E8).yes;
      expect(up && down).toBe(false);
    }
  });
});

const trade = (over: Partial<router.EventTrade>) =>
  ({
    address: "T" + Math.random(),
    momentId: "X-2026Q4-EARN",
    symbol: "X",
    data: { state: router.TradeState.Settled, debit: 50n, maxLoss: 50n, perpPayout: 0n, protectionPayout: 0n, perpPayoutKnown: true, ...over },
  }) as never;

describe("max-loss invariant", () => {
  it("passes losses up to max loss, flags anything over", () => {
    const r = checkInvariant(
      [
        trade({}), // total loss = max loss
        trade({ perpPayout: 60n }),
        trade({ debit: 51n }), // 1 over
        trade({ state: router.TradeState.Open, debit: 999n }), // not settled: ignored
        trade({ perpPayoutKnown: false, debit: 49n }),
      ],
      new Date(),
    );
    expect(r.settled).toBe(4);
    expect(r.passed).toBe(3);
    expect(r.breaches).toHaveLength(1);
    expect(r.breaches[0]!.loss).toBe("51");
  });
});

import { keeperLag, KEEPER_LAG_ALERT_S } from "./ops.js";
describe("keeper lag", () => {
  it("flags only open perps past window close + the alert delay", () => {
    const now = 1_000_000;
    const t = (state: router.TradeState, windowClose: number) => trade({ state, windowClose: BigInt(windowClose) });
    const lag = keeperLag(
      [
        t(router.TradeState.Open, now - KEEPER_LAG_ALERT_S - 1), // late
        t(router.TradeState.Open, now - KEEPER_LAG_ALERT_S + 10), // still in grace
        t(router.TradeState.ProtectionClaimed, now - 3600), // perp still open: late
        t(router.TradeState.PerpClosed, now - 3600), // closed: fine
        t(router.TradeState.Settled, now - 3600),
      ],
      now,
    );
    expect(lag).toHaveLength(2);
  });
});
