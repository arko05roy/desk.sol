import { describe, expect, it } from "vitest";
import { dueHours, hourId, hourRuleText, marketName, sessionFlags, SESSION_BUSY, SESSION_CLOSED, SESSION_REOPEN } from "./plan.js";

const h = (iso: string) => Date.parse(iso) / 1000;

describe("ids and names", () => {
  it("hour id and market name from the UTC start", () => {
    expect(hourId("NVDA", h("2026-12-05T14:00:00Z"))).toBe("NVDA-2026120514");
    expect(marketName("WTIOIL", h("2026-12-05T09:00:00Z"))).toBe("WTIOIL up 2026-12-05 09:00 UTC");
  });
});

describe("dueHours", () => {
  const start = h("2026-12-05T14:00:00Z");
  it("creates the current hour for symbols without one", () => {
    const r = dueHours({ nowS: start + 30, symbols: ["NVDA", "GOLD"], existing: new Set(["GOLD-2026120514"]), maxLateS: 600 });
    expect(r.create).toEqual([{ symbol: "NVDA", startS: start, endS: start + 3600 }]);
    expect(r.skip).toEqual([]);
  });
  it("skips an hour first seen too late", () => {
    const r = dueHours({ nowS: start + 601, symbols: ["NVDA"], existing: new Set(), maxLateS: 600 });
    expect(r.create).toEqual([]);
    expect(r.skip.map((x) => x.symbol)).toEqual(["NVDA"]);
  });
  it("test-mode hours of 10 minutes", () => {
    const r = dueHours({ nowS: start + 700, symbols: ["NVDA"], existing: new Set(), lenS: 600, maxLateS: 120 });
    expect(r.create).toEqual([{ symbol: "NVDA", startS: start + 600, endS: start + 1200 }]);
    expect(hourId("NVDA", start + 600)).toBe("NVDA-202612051410");
    expect(marketName("NVDA", start + 600)).toBe("NVDA up 2026-12-05 14:10 UTC");
  });
});

describe("session flags", () => {
  it("bits", () => {
    expect(sessionFlags({ session: "OPEN", externalAtStart: true, reopens: [], closes: [] })).toBe(0);
    expect(sessionFlags({ session: "CLOSED", externalAtStart: false, reopens: [], closes: [] })).toBe(SESSION_CLOSED);
    expect(sessionFlags({ session: "REOPEN", externalAtStart: false, reopens: [1], closes: [] }, true)).toBe(SESSION_REOPEN | SESSION_BUSY);
  });
});

describe("rule text", () => {
  const base = { symbol: "NVDA", assetClass: "equities" as const, startS: h("2026-12-05T14:00:00Z"), endS: h("2026-12-05T15:00:00Z"), boundBps: 500 };
  it("open session: the plain rule, tie is Down", () => {
    const t = hourRuleText({ ...base, session: "OPEN" });
    expect(t).toContain("Phoenix mark price at 2026-12-05 15:00:00 UTC is above its open price");
    expect(t).toContain("in the transaction that opened this market, at or just after 2026-12-05 14:00:00 UTC");
    expect(t).toContain("A tie is Down.");
    expect(t).not.toContain("closed");
  });
  it("closed session states Phoenix's internal price and its bound", () => {
    expect(hourRuleText({ ...base, session: "CLOSED" })).toContain("While the US stock market is closed, this is Phoenix's order-book price, which Phoenix keeps within ±5.00%");
  });
  it("reopen hour notes the snap", () => {
    expect(hourRuleText({ ...base, assetClass: "commodities", session: "REOPEN", boundBps: 400 })).toContain("The futures market reopens during this hour");
  });
});
