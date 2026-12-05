import { describe, expect, it } from "vitest";
import { router } from "@desk/sdk";
import { isoWeekStart } from "./routes/moments.js";
import { chainState } from "./routes/trades.js";
import { liveStatus, tradability } from "./tradability.js";

const H = 3_600_000;
const open = new Date("2026-12-08T21:05:00Z");
const event = new Date(open.getTime() + 24 * H);
const close = new Date("2026-12-10T15:00:00Z");
const m = {
  id: "AVGO-2026Q4-EARN", ticker: "AVGO", status: "UPCOMING", dateConfirmed: true, expectedMoveBps: 548,
  windowOpenTs: open, eventTs: event, windowCloseTs: close,
} as never;
const pm = { lookupTable: "x", resolution: null } as never;

describe("tradability", () => {
  it("walks the window", () => {
    expect(liveStatus(m, new Date(open.getTime() - 1))).toBe("UPCOMING");
    expect(liveStatus(m, open)).toBe("OPEN");
    expect(liveStatus(m, event)).toBe("LIVE");
    expect(liveStatus(m, close)).toBe("CLOSED");
  });
  it("says why not", () => {
    const at = new Date(open.getTime() + H);
    expect(tradability(m, pm, true, at)).toEqual({ tradable: true, reason: null });
    expect(tradability(m, pm, true, new Date(open.getTime() - 1)).reason).toMatch(/opens Dec 8, 21:05 UTC/);
    expect(tradability({ ...(m as object), dateConfirmed: false } as never, pm, true, at).reason).toMatch(/confirm/);
    expect(tradability({ ...(m as object), expectedMoveBps: null } as never, pm, true, at).reason).toMatch(/history/);
    expect(tradability(m, undefined, true, at).reason).toMatch(/ready/);
    expect(tradability(m, pm, false, at).reason).toMatch(/paused/);
    expect(tradability(m, pm, true, new Date(close.getTime() - 5 * 60_000)).reason).toMatch(/closed/);
  });
});

describe("helpers", () => {
  it("ISO weeks start on Monday UTC", () => {
    expect(isoWeekStart("2026-W50").toISOString()).toBe("2026-12-07T00:00:00.000Z");
    expect(isoWeekStart("2027-W01").toISOString()).toBe("2027-01-04T00:00:00.000Z");
    expect(() => isoWeekStart("2026-50")).toThrow();
  });
  it("maps chain state", () => {
    expect(chainState(router.TradeState.Open)).toBe("LIVE");
    expect(chainState(router.TradeState.PerpClosed)).toBe("CLOSING");
    expect(chainState(router.TradeState.Settled)).toBe("SETTLED");
  });
});

describe("contract (E6)", async () => {
  const { TradeView } = await import("@desk/shared");
  const { tradeView } = await import("./routes/trades.js");
  const { buildOpenApi } = await import("./openapi.js");
  it("tradeView output parses as TradeView", () => {
    const row = {
      id: "6f1c2a1e-6c1b-4f3e-9a51-0e3c8d1b2a44", userPubkey: "11111111111111111111111111111111", momentId: "AVGO-2026Q4-EARN",
      side: "UP", nonce: 1n, maxLoss: 10_000_000n, margin: 7_000_000n, premium: 2_000_000n, notional: 70_000_000n, leverageBps: 100_000,
      routerTradePda: null, perpPositionRef: null, yesTokens: null, debit: null, state: "SETTLED", openTx: null, closeTx: null, claimTx: null,
      realizedPnl: -1_250_000n, createdAt: new Date(), settledAt: new Date(),
    } as never;
    expect(TradeView.parse(tradeView(row)).realizedPnl).toBe("-1250000");
  });
  it("every $ref in the spec resolves", () => {
    const spec = buildOpenApi();
    const refs = [...JSON.stringify(spec).matchAll(/"#\/components\/schemas\/([A-Za-z]+)"/g)].map((m) => m[1]!);
    expect(refs.length).toBeGreaterThan(20);
    for (const r of refs) expect(spec.components.schemas).toHaveProperty(r);
  });
});

describe("serverless", async () => {
  const { PriceBook } = await import("./prices.js");
  const { authorized } = await import("./routes/cron.js");
  const market = (symbol: string, o: Record<string, unknown> = {}) =>
    ({ symbol, active: true, overridePriceE8: 0n, address: { toBase58: () => "11111111111111111111111111111111" }, ...o }) as never;

  it("prices come from Phoenix on demand, once per TTL, override wins", async () => {
    const now = Date.now();
    let statsCalls = 0;
    const book = new PriceBook(
      { fetchMarkets: async () => [market("AVGO"), market("MU", { overridePriceE8: 9_000_000_000n }), market("OLD")] },
      {
        latestStats: async () => {
          statsCalls++;
          return [
            { symbol: "AVGO", mark_price: 400.5, timestamp_ms: now - 5_000 },
            { symbol: "MU", mark_price: 1, timestamp_ms: now },
            { symbol: "OLD", mark_price: 10, timestamp_ms: now - 50_000 },
          ] as never;
        },
        markPrice: async () => ({ price: 1, slot: 777 }),
      },
    );
    expect(book.get("AVGO")).toBeUndefined();
    await Promise.all([book.ensureFresh(), book.ensureFresh()]);
    await book.ensureFresh();
    expect(statsCalls).toBe(1);
    expect(book.get("AVGO")).toMatchObject({ priceE8: 40_050_000_000n, sourceSlot: 777n, fresh: true, override: false });
    expect(book.get("MU")).toMatchObject({ priceE8: 9_000_000_000n, override: true, fresh: true });
    // 50 s old: the program would take it now, but not after the user signs.
    expect(book.get("OLD")?.fresh).toBe(false);
  });

  it("cron needs the bearer secret", () => {
    const req = (h?: string) => ({ headers: { authorization: h } }) as never;
    expect(authorized(req("Bearer s3cret"), "s3cret")).toBe(true);
    expect(authorized(req("Bearer nope"), "s3cret")).toBe(false);
    expect(authorized(req(), undefined)).toBe(false);
    expect(authorized(req("Bearer "), "")).toBe(false);
  });
});
