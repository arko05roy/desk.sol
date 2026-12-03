import { describe, expect, it } from "vitest";
import * as m from "./sim-math.js";

// Same cases as programs/desk_perp_sim/src/math.rs so both sides stay in lockstep.
const E = 100_00000000n;

describe("sim-math mirrors math.rs", () => {
  it("10x up 5%", () => {
    const n = m.notional(10_000_000n, 100_000n);
    expect(n).toBe(100_000_000n);
    expect(m.pnl("UP", n, E, 105_00000000n)).toBe(5_000_000n);
    expect(m.pnl("UP", n, E, 95_00000000n)).toBe(-5_000_000n);
    expect(m.pnl("DOWN", n, E, 95_00000000n)).toBe(5_000_000n);
  });
  it("floor rounding against the trader", () => {
    expect(m.pnl("UP", 1n, 3n, 2n)).toBe(-1n); // -1/3 floors to -1
    expect(m.pnl("UP", 1n, 3n, 4n)).toBe(0n); // +1/3 floors to 0
  });
  it("liquidation boundary", () => {
    const [mg, n, mm] = [10_000_000n, 100_000_000n, 500n];
    expect(m.liqPrice("UP", mg, n, mm, E)).toBe(95_00000000n);
    expect(m.liqPrice("DOWN", mg, n, mm, E)).toBe(105_00000000n);
    expect(m.isLiquidatable(mg, n, mm, m.pnl("UP", n, E, 95_00000000n))).toBe(true);
  });
  it("payout floor and ceiling", () => {
    expect(m.payout(10n, -100n, 1n, 50n)).toBe(0n);
    expect(m.payout(10n, 1_000n, 0n, 50n)).toBe(60n);
  });
  it("fee rounds up", () => {
    expect(m.bpsOfCeil(100_000_000n, 4n)).toBe(40_000n);
    expect(m.bpsOfCeil(1n, 4n)).toBe(1n);
  });
});
