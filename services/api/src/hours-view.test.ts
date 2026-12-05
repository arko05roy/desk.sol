import { describe, expect, it } from "vitest";
import { chainMomentId, hourStatus, hourTradability, hourWindow, refundDistanceFor, sessionLabel } from "./hours-view.js";

const end = new Date("2026-12-05T18:00:00Z");
const row = { state: "OPEN", endTs: end, updownMarket: "M", skipReason: null };
const at = (iso: string) => new Date(iso);

describe("hour status", () => {
  it("from state and the clock", () => {
    expect(hourStatus(row, at("2026-12-05T17:30:00Z"))).toBe("OPEN");
    expect(hourStatus(row, at("2026-12-05T17:56:30Z"))).toBe("CLOSING"); // past T−210 s
    expect(hourStatus({ ...row, state: "LP_RECLAIMED" }, at("2026-12-05T18:05:00Z"))).toBe("RESOLVED");
    expect(hourStatus({ ...row, state: "SKIPPED" }, at("2026-12-05T17:05:00Z"))).toBe("SKIPPED");
  });
});

describe("tradability", () => {
  it("hourly closes at T−210 s, refunded at T−600 s", () => {
    expect(hourTradability(row, "hourly", true, at("2026-12-05T17:56:00Z")).tradable).toBe(true);
    expect(hourTradability(row, "hourly", true, at("2026-12-05T17:56:30Z"))).toEqual({
      tradable: false,
      reason: "Trading for this hour has closed. Next hour opens at 18:00 UTC.",
    });
    expect(hourTradability(row, "refunded", true, at("2026-12-05T17:49:59Z")).tradable).toBe(true);
    expect(hourTradability(row, "refunded", true, at("2026-12-05T17:50:00Z")).reason).toContain("Refunded trades for this hour have closed");
  });
  it("stale prices, skipped and opening hours", () => {
    expect(hourTradability(row, "hourly", false, at("2026-12-05T17:10:00Z")).reason).toBe("Prices are paused. Try again shortly.");
    expect(hourTradability({ ...row, state: "SKIPPED" }, "hourly", true, at("2026-12-05T17:10:00Z")).reason).toContain("No market this hour");
    expect(hourTradability({ ...row, state: "CREATING" }, "hourly", true, at("2026-12-05T17:00:05Z")).reason).toContain("Opening this hour");
  });
});

describe("labels and ids", () => {
  it("session labels", () => {
    expect(sessionLabel("OPEN", "equities", 500)).toBeNull();
    expect(sessionLabel("CLOSED", "equities", 500)).toBe("US market closed · Phoenix price, ±5.00%");
    expect(sessionLabel("REOPEN", "commodities", 400)).toBe("Futures market reopens this hour");
  });
  it("chain moment id fits 16 bytes for long symbols", () => {
    const id = chainMomentId("WTIOIL", at("2026-12-05T17:00:00Z"));
    expect(id).toMatch(/^WTIOIL-[0-9a-z]+$/);
    expect(new TextEncoder().encode(id).length).toBeLessThanOrEqual(16);
    expect(chainMomentId("WTIOIL", at("2026-12-05T18:00:00Z"))).not.toBe(id);
  });
  it("window parsing", () => {
    const now = at("2026-12-05T17:00:00Z");
    expect(hourWindow({}, now)).toEqual({ from: at("2026-12-05T16:00:00Z"), to: at("2026-12-05T20:00:00Z") });
    expect(hourWindow({ from: "garbage" }, now)).toBeNull();
    expect(hourWindow({ from: "2026-12-01T00:00:00Z", to: "2026-12-20T00:00:00Z" }, now)).toBeNull();
  });
});

describe("refund distance (PRD V8)", () => {
  it("keeps the symbol distance when it clears mm + buffer", () => {
    expect(refundDistanceFor("NVDA", "OPEN", 500, 250)).toBe(400);
  });
  it("widens past maintenance margin on 10x and 5x markets", () => {
    expect(refundDistanceFor("AMD", "OPEN", 1000, 500)).toBe(600);
    expect(refundDistanceFor("CSCO", "CLOSED", 2000, 1000)).toBe(1100);
  });
  it("never narrows off-hours inside mm + buffer (100x FX)", () => {
    expect(refundDistanceFor("EURUSD", "CLOSED", 100, 50)).toBe(150);
  });
});
