import { describe, expect, it } from "vitest";
import { dailyVol, expectedMove, median, reactions, type Bar } from "./expected-move.js";
import { computeWindow, quarterId, resolveDate } from "./moments.js";
import { classify, parseHeadlineDate, parseRss, shortName, type Headline } from "./news.js";
import { etDate, etToUtc, nextCashOpen, type PhoenixCalendar } from "./sessions.js";

const day = { CASH_SESSION: [{ start: "09:30:00", end: "16:00:00" }] };
const cal: PhoenixCalendar = {
  id: "us_equities_extended",
  weekly_schedule: { Sun: {}, Mon: day, Tue: day, Wed: day, Thu: day, Fri: day, Sat: {} },
  date_overrides: {
    "2026-12-24": { CASH_SESSION: [{ start: "09:30:00", end: "13:00:00" }] },
    "2026-12-25": { INTERNAL: [{ start: "00:00:00", end: "00:00:00" }] },
  },
};

describe("sessions", () => {
  it("converts New York wall clock across DST", () => {
    expect(etToUtc("2026-12-14", "16:05").toISOString()).toBe("2026-12-14T21:05:00.000Z"); // EST
    expect(etToUtc("2026-07-14", "16:05").toISOString()).toBe("2026-07-14T20:05:00.000Z"); // EDT
    expect(etDate(new Date("2026-12-15T03:00:00Z"))).toBe("2026-12-14");
  });

  it("skips weekends and holidays for the next open", () => {
    // Thu Dec 24 after close -> Fri 25 holiday -> Mon 28
    expect(nextCashOpen(cal, etToUtc("2026-12-24", "16:05")).toISOString()).toBe("2026-12-28T14:30:00.000Z");
    // Fri after close -> Mon
    expect(nextCashOpen(cal, etToUtc("2026-12-11", "16:05")).toISOString()).toBe("2026-12-14T14:30:00.000Z");
  });
});

describe("moments", () => {
  it("computes the PRD window for AMC and BMO", () => {
    const amc = computeWindow(cal, "2026-12-14", "AMC");
    expect(amc.eventTs.toISOString()).toBe("2026-12-14T21:05:00.000Z");
    expect(amc.windowOpenTs.toISOString()).toBe("2026-12-13T21:05:00.000Z");
    expect(amc.windowCloseTs.toISOString()).toBe("2026-12-15T15:00:00.000Z"); // next open 09:30 + 30m
    const bmo = computeWindow(cal, "2026-12-08", "BMO");
    expect(bmo.windowCloseTs.toISOString()).toBe("2026-12-08T15:00:00.000Z"); // same-day open + 30m
  });

  it("ids by calendar quarter", () => {
    expect(quarterId("ORCL", "2026-12-14")).toBe("ORCL-2026Q4-EARN");
    expect(quarterId("NVDA", "2027-02-24")).toBe("NVDA-2027Q1-EARN");
  });

  const ann = (title: string, publishedAt: string, date?: string) => ({ title, url: "u", source: "Business Wire", publishedAt, ...(date ? { date } : {}) });

  it("a dated press release confirms and wins over both feeds", () => {
    const r = resolveDate(
      { ticker: "MU", nasdaq: { date: "2026-12-17", timing: "AMC" }, phoenix: { date: "2026-12-23", timing: "AMC" } },
      [ann("Micron to report results on December 17, 2026", "2026-11-19T12:00:00Z", "2026-12-17")],
      "2026-09-23",
    )!;
    expect(r).toMatchObject({ date: "2026-12-17", confirmed: true, confirmation: { method: "press_release_dated" } });
  });

  it("an undated announcement does not confirm when the feeds disagree", () => {
    const r = resolveDate(
      { ticker: "MU", nasdaq: { date: "2026-12-17", timing: "AMC" }, phoenix: { date: "2026-12-23", timing: "AMC" } },
      [ann("Micron Technology Announces Date for Fiscal First Quarter Earnings Conference Call", "2026-11-19T12:00:00Z")],
      "2026-09-23",
    )!;
    expect(r.confirmed).toBe(false);
    expect(r.note).toMatch(/disagree/);
  });

  it("an undated announcement confirms an agreed date within 45 days", () => {
    const c = { ticker: "MU", nasdaq: { date: "2026-12-17", timing: "AMC" as const }, phoenix: { date: "2026-12-17", timing: "AMC" as const } };
    const a = [ann("Micron Technology Announces Date for Fiscal First Quarter Earnings Conference Call", "2026-11-19T12:00:00Z")];
    expect(resolveDate(c, a, "2026-09-23")!.confirmed).toBe(true);
    // ...but not one from before the last report (that was last quarter's announcement)
    expect(resolveDate(c, a, "2026-11-20")!.confirmed).toBe(false);
  });

  it("no announcement means estimated", () => {
    const r = resolveDate({ ticker: "ORCL", nasdaq: { date: "2026-12-14", timing: "AMC" } }, [])!;
    expect(r).toMatchObject({ date: "2026-12-14", timing: "AMC", confirmed: false });
  });
});

describe("news", () => {
  const h = (title: string, publishedAt = "2026-11-09T12:00:00Z"): Headline => ({ title, url: "u", source: "s", publishedAt });

  it("shortens company names", () => {
    expect(shortName("Oracle Corporation")).toBe("Oracle");
    expect(shortName("Marvell Technology, Inc.")).toBe("Marvell");
    expect(shortName("Broadcom")).toBe("Broadcom");
    expect(shortName("Micron")).toBe("Micron");
  });

  it("parses headline dates", () => {
    expect(parseHeadlineDate("Broadcom Inc. to Announce Fourth Quarter and Fiscal Year 2026 Financial Results on Wednesday, December 9, 2026", "2026-11-09T00:00:00Z")).toBe("2026-12-09");
    expect(parseHeadlineDate("X to host call on Jan. 27", "2026-12-20T00:00:00Z")).toBe("2027-01-27");
    expect(parseHeadlineDate("X reports results", "2026-12-20T00:00:00Z")).toBeUndefined();
  });

  it("keeps date announcements only", () => {
    const out = classify("Oracle Corporation", [
      h("Oracle Stock $107.51: Results Date Still Unannounced"),
      h("ORACLE'S ANNUAL MEETING OF STOCKHOLDERS TO BE HELD NOVEMBER 18, 2026"),
      h("Oracle Announces Fiscal Year 2027 Second Quarter Financial Results Date"),
    ]);
    expect(out.map((a) => a.title)).toEqual(["Oracle Announces Fiscal Year 2027 Second Quarter Financial Results Date"]);
    const avgo = classify("Broadcom", [h("Broadcom Inc. to Announce Fourth Quarter and Fiscal Year 2026 Financial Results on Wednesday, December 9, 2026")]);
    expect(avgo[0]?.date).toBe("2026-12-09");
    expect(classify("Snowflake", [h("Snowflake Reports Financial Results for the Third Quarter of Fiscal 2027")])).toEqual([]);
    // real company releases
    const mu = classify("Micron", [
      h("Micron Technology to Report Fiscal First Quarter Results on December 17, 2026", "2026-11-19T12:00:00Z"),
      h("Micron Technology Announces Date for Fiscal First Quarter 2026 Earnings Conference Call", "2026-11-19T12:00:00Z"),
      h("Microsoft announces quarterly earnings release date"),
    ]);
    expect(mu.map((a) => a.date)).toEqual(["2026-12-17", undefined]);
    expect(classify("Microsoft", [h("Microsoft announces quarterly earnings release date")])).toHaveLength(1);
    // media, not the company
    for (const t of [
      "Broadcom (AVGO) Set to Release Quarterly Earnings on Wednesday",
      "Micron Likely To Report Higher Q4 Earnings; These Most Accurate Analysts Revise Forecasts",
      "Netflix Is Set to Release Earnings on Oct. 20 - Will Its Free Cash Flow Hold Up?",
      "Microsoft to report Q1 earnings with Wall Street looking for further Azure growth",
      "Texas Instruments to Report Q3 Results Against $5.93 Billion Revenue Estimate",
    ]) expect(classify(t.split(" ")[0]!, [h(t)]), t).toEqual([]);
  });

  it("parses Google News RSS", () => {
    const xml = `<rss><channel><item><title>Broadcom Inc. to Announce Results on December 9, 2026 - Business Wire</title><link>https://x/y</link><pubDate>Mon, 09 Nov 2026 21:05:00 GMT</pubDate><source url="https://www.businesswire.com">Business Wire</source></item></channel></rss>`;
    expect(parseRss(xml)).toEqual([
      { title: "Broadcom Inc. to Announce Results on December 9, 2026", url: "https://x/y", source: "Business Wire", publishedAt: "2026-11-09T21:05:00.000Z" },
    ]);
  });
});

describe("expected move", () => {
  // 120 sessions of ±1% noise around 100, with gaps on report days.
  const bars: Bar[] = [];
  let px = 100;
  const start = Date.parse("2026-01-02T00:00:00Z");
  for (let i = 0; i < 160; i++) {
    const d = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
    const close = (px *= i % 2 ? 1.01 : 0.99);
    bars.push({ date: d, open: close, close });
  }
  const at = (i: number) => bars[i]!.date;
  // AMC on day 20: next open +10%. BMO on day 60: open −6% vs prev close.
  bars[21] = { ...bars[21]!, open: bars[20]!.close * 1.1 };
  bars[60] = { ...bars[60]!, open: bars[59]!.close * 0.94 };

  it("measures AMC and BMO reactions on the right bars", () => {
    const rx = reactions(bars, [
      { date: at(20), timing: "AMC" },
      { date: at(60), timing: "BMO" },
    ]);
    expect(rx.find((r) => r.date === at(20))?.moveBps).toBe(1000);
    expect(rx.find((r) => r.date === at(60))?.moveBps).toBe(600);
  });

  it("needs four reports", () => {
    expect(expectedMove(bars, [{ date: at(20), timing: "AMC" }])).toBeNull();
    const em = expectedMove(bars, [20, 60, 100, 140].map((i) => ({ date: at(i), timing: "AMC" as const })))!;
    expect(em.reactions).toHaveLength(4);
    expect(em.bps).toBeGreaterThan(0);
    expect(em.medianBps).toBe(median(em.reactions.map((r) => r.moveBps)));
  });

  it("daily vol of alternating ±1% is about 1%", () => {
    expect(dailyVol(bars, new Set())).toBeGreaterThan(0.009);
    expect(dailyVol(bars, new Set())).toBeLessThan(0.012);
  });
});
