import { describe, expect, it } from "vitest";
import commodities from "./fixtures/cme_commodities.json" with { type: "json" };
import equities from "./fixtures/us_equities_extended.json" with { type: "json" };
import { etToUtc, hourSession, hourStartOf, offHoursBoundBps, type PhoenixCalendar } from "./sessions.js";

// Phoenix calendars as published on 2026-12-05.
const EQ = equities as unknown as PhoenixCalendar;
const CMD = commodities as unknown as PhoenixCalendar;
const h = (iso: string) => Date.parse(iso) / 1000;

describe("etToUtc", () => {
  it("winter and summer offsets", () => {
    expect(etToUtc("2026-12-04", "20:00").toISOString()).toBe("2026-12-05T01:00:00.000Z");
    expect(etToUtc("2026-07-01", "09:30").toISOString()).toBe("2026-07-01T13:30:00.000Z");
  });
  it("uses the offset at the instant on a DST-change Sunday (2027-03-14)", () => {
    expect(etToUtc("2027-03-14", "01:00").toISOString()).toBe("2027-03-14T06:00:00.000Z"); // still EST
    expect(etToUtc("2027-03-14", "20:00").toISOString()).toBe("2027-03-15T00:00:00.000Z"); // EDT
  });
});

describe("equities (us_equities_extended)", () => {
  it("Fri 19:00-20:00 ET is open; the market goes internal at 20:00 (Fri 19:59 vs 20:01)", () => {
    expect(hourSession("equities", EQ, h("2026-12-05T00:00:00Z")).session).toBe("OPEN");
    const after = hourSession("equities", EQ, h("2026-12-05T01:00:00Z"));
    expect(after.session).toBe("CLOSED");
    expect(after.externalAtStart).toBe(false);
  });
  it("Saturday and Sunday daytime are closed", () => {
    expect(hourSession("equities", EQ, h("2026-12-05T17:00:00Z")).session).toBe("CLOSED");
    expect(hourSession("equities", EQ, h("2026-12-06T18:00:00Z")).session).toBe("CLOSED");
  });
  it("Sunday 20:00 ET reopen (2026-12-07T01:00Z, Phoenix nextMarketTransitionUtc) marks both hours touching it", () => {
    const before = hourSession("equities", EQ, h("2026-12-07T00:00:00Z"));
    expect(before.session).toBe("REOPEN");
    expect(before.reopens).toEqual([h("2026-12-07T01:00:00Z")]);
    expect(hourSession("equities", EQ, h("2026-12-07T01:00:00Z")).session).toBe("REOPEN");
    expect(hourSession("equities", EQ, h("2026-12-07T02:00:00Z")).session).toBe("OPEN");
  });
  it("weekday overnight, pre-market, cash and post-market join into one external stretch", () => {
    for (const iso of ["2026-12-08T06:00:00Z", "2026-12-08T09:00:00Z", "2026-12-08T14:00:00Z", "2026-12-08T21:00:00Z"]) {
      expect(hourSession("equities", EQ, h(iso)).session).toBe("OPEN");
    }
  });
  it("US holiday (Christmas 2026-12-25) is closed all day; the 24th closes at 20:00 ET", () => {
    expect(hourSession("equities", EQ, h("2026-12-25T15:00:00Z")).session).toBe("CLOSED");
    expect(hourSession("equities", EQ, h("2026-12-23T15:00:00Z")).session).toBe("OPEN");
    expect(hourSession("equities", EQ, h("2026-12-25T01:00:00Z")).session).toBe("CLOSED");
  });
});

describe("commodities (cme_commodities)", () => {
  it("Sunday 18:00 ET reopen (2026-12-06T23:00Z, Phoenix nextMarketTransitionUtc)", () => {
    expect(hourSession("commodities", CMD, h("2026-12-06T22:00:00Z")).session).toBe("REOPEN");
    expect(hourSession("commodities", CMD, h("2026-12-06T23:00:00Z")).session).toBe("REOPEN");
    expect(hourSession("commodities", CMD, h("2026-12-07T00:00:00Z")).session).toBe("OPEN");
  });
  it("daily 17:00-18:00 ET break: the break hour reopens at its end", () => {
    expect(hourSession("commodities", CMD, h("2026-12-08T21:00:00Z")).session).toBe("OPEN");
    const brk = hourSession("commodities", CMD, h("2026-12-08T22:00:00Z"));
    expect(brk.externalAtStart).toBe(false);
    expect(brk.session).toBe("REOPEN");
  });
  it("Friday 17:00 ET close, Saturday closed", () => {
    expect(hourSession("commodities", CMD, h("2026-12-04T21:00:00Z")).session).toBe("OPEN");
    expect(hourSession("commodities", CMD, h("2026-12-04T22:00:00Z")).session).toBe("CLOSED");
    expect(hourSession("commodities", CMD, h("2026-12-05T15:00:00Z")).session).toBe("CLOSED");
  });
});

describe("fx (no Phoenix calendar)", () => {
  it("Sun 17:00 → Fri 17:00 ET", () => {
    expect(hourSession("fx", null, h("2026-12-04T21:00:00Z")).session).toBe("OPEN");
    expect(hourSession("fx", null, h("2026-12-04T22:00:00Z")).session).toBe("CLOSED");
    expect(hourSession("fx", null, h("2026-12-05T12:00:00Z")).session).toBe("CLOSED");
    expect(hourSession("fx", null, h("2026-12-06T22:00:00Z")).session).toBe("REOPEN");
    expect(hourSession("fx", null, h("2026-12-09T03:00:00Z")).session).toBe("OPEN");
  });
  it("equities and commodities refuse to guess without a calendar", () => {
    expect(() => hourSession("equities", null, h("2026-12-09T03:00:00Z"))).toThrow();
  });
});

describe("helpers", () => {
  it("off-hours bound = 1 / max leverage (Phoenix market specs)", () => {
    expect(offHoursBoundBps(200_000)).toBe(500); // NVDA 20x: 5%
    expect(offHoursBoundBps(150_000)).toBe(666); // MU 15x: 6.67%
    expect(offHoursBoundBps(100_000)).toBe(1_000); // SKHY 10x
    expect(offHoursBoundBps(250_000)).toBe(400); // GOLD 25x
    expect(offHoursBoundBps(1_000_000)).toBe(100); // USDJPY 100x
  });
  it("hourStartOf floors to the UTC hour", () => {
    expect(hourStartOf(new Date("2026-12-05T13:59:59.999Z"))).toBe(h("2026-12-05T13:00:00Z"));
  });
});
