import { describe, expect, it } from "vitest";
import { baseToDecimal, MomentId, protectionFor, usdToBase } from "./index.js";

describe("money", () => {
  it("round-trips", () => {
    expect(usdToBase(50)).toBe(50_000_000n);
    expect(usdToBase(0.1)).toBe(100_000n);
    expect(baseToDecimal(12_500_000n)).toBe("12.5");
    expect(baseToDecimal(-1n)).toBe("-0.000001");
  });
  it("rejects bad input", () => {
    expect(() => usdToBase(-1)).toThrow();
    expect(() => usdToBase(Number.NaN)).toThrow();
  });
});

describe("schemas", () => {
  it("moment id", () => {
    expect(MomentId.safeParse("ORCL-2026Q4-EARN").success).toBe(true);
    expect(MomentId.safeParse("orcl-2026").success).toBe(false);
  });
  it("protection direction opposes side", () => {
    expect(protectionFor("UP")).toBe("GAP_DOWN");
    expect(protectionFor("DOWN")).toBe("GAP_UP");
  });
});
