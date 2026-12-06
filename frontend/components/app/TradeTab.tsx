"use client";

import {
  HOUR_DEFAULTS,
  type PerpMarket,
  type PerpQuote,
  type PerpTradeView,
  type PositionView,
  type RefundedQuote,
  type RefundedRefusal,
  type RefundWindow,
  type Side,
} from "@desk/shared";
import { DeskApiError, type CoverQuote, type CoverView } from "@desk/sdk";
import { PhoenixPanel } from "./PhoenixPanel";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, errorText, explorerTx } from "@/lib/api";
import { failText } from "@/lib/fail";
import { fmtTokens, pct, price, signedUsd, toUsd, usd, usdBase, usdShort } from "@/lib/format";
import {
  useEarn,
  useNow,
  useLive,
  usePerpMarkets,
  usePerpTrades,
  usePositions,
  useResource,
  useStocks,
} from "@/lib/hooks";
import { fromBase64, sendTransaction } from "@/lib/rpc";
import { useWallet } from "@/lib/wallet";
import { brandColor, Ticker } from "./moment-ui";
import { assetName, clock, localReason, newsTopic } from "./hour-ui";
import { ATTEST, Glass } from "./TradeSheet";
import { historyOf, recordTick, StockChart, type Level } from "./StockChart";
import { CompanyPanel, News, type CompanyData } from "./Company";
import { brandHi, brandTheme } from "@/lib/brand-theme";
import { ShaderImage, type ShaderHandle } from "@/components/ShaderImage";
import { reducedMotion } from "@/components/motion";
import { candles, coinFor, useDayStats, usdCompact, type DayStats } from "@/lib/hl";

/**
 * Trade tab (PRD V8.4): perps on every listed market, Up or Down, with a "Refund if
 * liquidated" switch. Off: you pick leverage, it's a plain perp. On: the desk sets leverage so
 * liquidation sits at a refund level, and the refund is priced before you sign.
 */

type AnyQuote = PerpQuote | RefundedQuote | RefundedRefusal;
type Held = { key: string; q: AnyQuote };
type Step = "window" | "prepare" | "build" | "sign" | "send" | "record";

const PLAIN = { min: 1, max: 1_000, presets: [10, 25, 50, 100] as const, initial: 25 };
const REFUND = {
  min: 10,
  max: HOUR_DEFAULTS.maxHourAmountUsd,
  presets: HOUR_DEFAULTS.refundedAmountPresetsUsd,
  initial: 50,
};
const CandleChart = dynamic(() => import("./CandleChart").then((x) => x.CandleChart), {
  ssr: false,
  loading: () => <span className="sk" style={{ display: "block", height: "clamp(380px, 56vh, 600px)", borderRadius: 10 }} />,
});

const CLASS_LABEL: Record<PerpMarket["assetClass"], string> = {
  equities: "Stocks",
  commodities: "Commodities",
  fx: "FX",
};

const isPlain = (q: AnyQuote): q is PerpQuote => "openFee" in q;
const isRefunded = (q: AnyQuote): q is RefundedQuote => "refund" in q;
const isRefusal = (q: AnyQuote): q is RefundedRefusal => !("id" in q) && !("openFee" in q);
const tradable = (q: AnyQuote | null) => !!q && !isRefusal(q) && q.tradable;

export function TradeTab() {
  const params = useSearchParams();
  const router = useRouter();
  const { data, error, loading, reload } = usePerpMarkets();
  const markets = useMemo(() => data?.markets ?? [], [data]);
  const symbol = params.get("s")?.toUpperCase() ?? null;
  const m = symbol ? (markets.find((x) => x.symbol === symbol) ?? null) : null;
  // Every poll feeds the session price history behind the sparklines and the stock chart.
  useEffect(() => {
    for (const x of markets) recordTick(x.symbol, x.price);
  }, [markets]);
  const open = (s: string | null) => {
    router.push(s ? `/app/trade?s=${s}` : "/app/trade", { scroll: false });
    window.scrollTo({ top: 0 });
  };

  if (error && !data)
    return (
      <div className="awrap page-top">
        <div className="empty" role="alert">
          <h2>Markets didn&apos;t load.</h2>
          <p>{error}</p>
          <button type="button" className="abtn" onClick={reload}>
            Try again
          </button>
        </div>
      </div>
    );

  if (symbol && !m && loading) return <TradeTabSkeleton />;
  if (symbol)
    return (
      <div className="awrap page-top">
        {m ? (
          <StockPage key={m.symbol} m={m} markets={markets} onBack={() => open(null)} />
        ) : (
          <div className="empty">
            <h2>No market called {symbol}.</h2>
            <button type="button" className="abtn" onClick={() => open(null)}>
              See all markets
            </button>
          </div>
        )}
      </div>
    );

  return (
    <div className="awrap page-top">
      <h1 className="sr-only">Trade</h1>
      <div className="th">
        <div className="th-main">
          <MarketList markets={markets} loading={loading} onPick={open} />
        </div>
        <aside className="th-side" aria-label="Your positions">
          <Positions markets={markets} />
        </aside>
      </div>
    </div>
  );
}

// ─── stock page ──────────────────────────────────────────────────────────────────────────

function StockPage({
  m,
  markets,
  onBack,
}: {
  m: PerpMarket;
  markets: PerpMarket[];
  onBack: () => void;
}) {
  const live = useLive(m.symbol, null);
  const [levels, setLevels] = useState<Level[]>([]);
  useEffect(() => {
    for (const k of live.ticks) recordTick(m.symbol, k.price, k.t);
  }, [live.ticks, m.symbol]);
  const ticks = historyOf(m.symbol);
  const day = useDayStats()?.get(coinFor(m.symbol)) ?? null;
  const now = useNow(60_000);
  const last = live.ticks.at(-1)?.price ?? m.price;
  const chg = day && last !== null && day.prevDayPx ? ((last - day.prevDayPx) / day.prevDayPx) * 100 : null;
  const brand = brandColor(m.symbol);
  const name = assetName(m.symbol);
  // The chart matches the ticket's height, so both columns end on the same line.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current;
    const tk = el?.querySelector<HTMLElement>(".stage");
    if (!el || !tk) return;
    const ro = new ResizeObserver(() => el.style.setProperty("--tk-h", `${tk.offsetHeight}px`));
    ro.observe(tk);
    return () => ro.disconnect();
  }, []);
  const topic = m.assetClass === "equities" ? newsTopic(m.symbol) : (newsTopic(m.symbol) ?? name);
  const listed = m.assetClass === "equities" && !topic;
  const co = useResource<CompanyData>(`co:${m.symbol}:${topic ?? ""}`, () =>
    fetch(
      `/api/company/${m.symbol}?name=${encodeURIComponent(name)}${topic ? `&topic=${encodeURIComponent(topic)}` : ""}`,
    ).then((r) => {
      if (!r.ok) throw new Error("company");
      return r.json() as Promise<CompanyData>;
    }),
  );
  const down = chg !== null && chg < 0;
  const headline =
    chg === null
      ? `${name} trades around the clock here.`
      : Math.abs(chg) < 0.05
        ? `${name} is flat today.`
        : `${name} is ${down ? "down" : "up"} ${pct(Math.abs(chg), 1).replace(/^[+-]/, "")} today.`;
  return (
    <div ref={root} className="sp brand-page" style={brandTheme(brand)}>
      <div className="sp-glow" aria-hidden="true" />
      <button type="button" className="back" onClick={onBack}>
        <span aria-hidden="true">←</span> All markets
      </button>
      <header className="mhead">
        <Ticker symbol={m.symbol} large />
        <div className="mhead-main">
          <p className="mhead-kick">
            <span>{name}</span>
            <span className="num">{m.symbol}</span>
            <span>{sectorOf(m)}</span>
          </p>
          <h1>{headline}</h1>
          <p className="mhead-status">
            {m.fresh ? (
              <span className="pill pill-live">
                <i className="live-dot" aria-hidden="true" /> Trading 24/7
              </span>
            ) : (
              <span className="pill pill-wait">Paused</span>
            )}
            <span>
              {m.fresh
                ? `Up or Down with up to ${m.maxLeverage}×. Turn on the refund and liquidation pays you back.`
                : "The price feed is stale, so new trades are paused."}
            </span>
          </p>
        </div>
        <div className="mhead-price">
          <span className="label">{m.symbol} now</span>
          <span className="num v">{last !== null ? price(last) : "n/a"}</span>
          <span className="src">
            <i className={`live-dot${m.fresh ? "" : " stale"}`} aria-hidden="true" />
            {m.fresh ? "Phoenix price, live" : "Price paused"}
          </span>
        </div>
      </header>

      <div className="facts sp-facts">
        <div>
          <span className="label">24h change</span>
          <span className={`num v ${chg === null ? "" : down ? "down" : "up"}`}>{chg !== null ? pct(chg, 2) : "n/a"}</span>
          <span className="s num">
            {chg !== null && last !== null && day ? `${signedUsd(last - day.prevDayPx)} since yesterday` : "Waiting for prices"}
          </span>
        </div>
        <div>
          <span className="label">24h volume</span>
          <span className="num v">{day ? usdCompact(day.volUsd) : "n/a"}</span>
          <span className="s">Traded in the last day</span>
        </div>
        <div>
          <span className="label">Open interest</span>
          <span className="num v">{day ? usdCompact(day.oiUsd) : "n/a"}</span>
          <span className="s">Held in open positions</span>
        </div>
        <div>
          <span className="label">Funding</span>
          <span className="num v">{day ? `${(day.funding * 100).toFixed(4)}%` : "n/a"}</span>
          <span className="s">
            {day ? `Per hour, ${day.funding >= 0 ? "Up pays Down" : "Down pays Up"}` : "Per hour"}
          </span>
        </div>
      </div>
      <div className="mgrid tt-grid">
        <div>
          <section aria-label={`${name} price chart`}>
            <CandleChart
              symbol={m.symbol}
              brand={brandHi(brand)}
              live={live.ticks.at(-1)?.price ?? null}
              levels={levels}
              fallback={<StockChart ticks={ticks} levels={levels} />}
            />
          </section>
          <Positions markets={markets} only={m.symbol} />
          <div className="sp-info">
            {listed ? (
              <CompanyPanel name={name} ticker={m.symbol} data={co.data ?? undefined} loading={co.loading} px={last} />
            ) : null}
            <News name={name} data={co.data ?? undefined} loading={co.loading} now={now} />
          </div>
        </div>
        <Ticket
          m={m}
          onLevels={setLevels}
          facts={<MarketFacts m={m} last={last} />}
        />
      </div>
    </div>
  );
}

/** Under the ticket: today's range plus the market's rules, so the numbers above have context. */
function MarketFacts({ m, last }: { m: PerpMarket; last: number | null }) {
  const [rng, setRng] = useState<{ lo: number; hi: number } | null>(null);
  useEffect(() => {
    let dead = false;
    const run = () =>
      candles(m.symbol, "15m", 86400)
        .then((c) => {
          if (dead || !c.length) return;
          setRng({ lo: Math.min(...c.map((k) => k.l)), hi: Math.max(...c.map((k) => k.h)) });
        })
        .catch(() => {});
    void run();
    const t = setInterval(run, 60_000);
    return () => {
      dead = true;
      clearInterval(t);
    };
  }, [m.symbol]);
  const at = rng && last !== null ? Math.min(1, Math.max(0, (last - rng.lo) / (rng.hi - rng.lo || 1))) : null;
  return (
    <div className="mf">
      <div className="mf-range">
        <div className="mf-top">
          <span>24h range</span>
          {at !== null && <span className="num">{Math.round(at * 100)}% of the way up</span>}
        </div>
        <div className="mf-track" aria-hidden="true">
          {at !== null && <span className="mf-fill" style={{ width: `${at * 100}%` }} />}
          {at !== null && <span className="mf-pin" style={{ left: `${at * 100}%` }} />}
        </div>
        <div className="mf-ends num">
          <span>{rng ? price(rng.lo) : "—"}</span>
          <span>{rng ? price(rng.hi) : "—"}</span>
        </div>
      </div>
      <dl className="mf-grid">
        <div>
          <dt>Max leverage</dt>
          <dd>{m.maxLeverage}×</dd>
        </div>
        <div>
          <dt>Fee to open</dt>
          <dd>{(m.takerFeeBps / 100).toFixed(2)}%</dd>
        </div>
        <div>
          <dt>Maintenance</dt>
          <dd>{(m.mmBps / 100).toFixed(1)}%</dd>
        </div>
        <div>
          <dt>Trading</dt>
          <dd>{m.fresh ? "24/7" : "Paused"}</dd>
        </div>
      </dl>
    </div>
  );
}

// ─── market list ─────────────────────────────────────────────────────────────────────────

function MarketList({
  markets,
  loading,
  onPick,
}: {
  markets: PerpMarket[];
  loading: boolean;
  onPick: (s: string) => void;
}) {
  const w = useWallet();
  const stocks = useStocks(w.address);
  const earn = useEarn(w.address);
  const day = useDayStats();
  const held = useMemo(
    () => new Map((stocks.data?.stocks ?? []).map((x) => [x.symbol, BigInt(x.held ?? "0")])),
    [stocks.data],
  );
  const earning = useMemo(
    () => new Set((earn.data?.vaults ?? []).filter((v) => v.you).map((v) => v.symbol)),
    [earn.data],
  );
  const [q, setQ] = useState("");
  const [cls, setCls] = useState<PerpMarket["assetClass"] | "all">("all");
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || (e.target as HTMLElement).closest("input, textarea")) return;
      e.preventDefault();
      search.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const stat = (m: PerpMarket) => day?.get(coinFor(m.symbol)) ?? null;
  const match = (m: PerpMarket) =>
    !q || m.symbol.includes(q.toUpperCase()) || assetName(m.symbol).toLowerCase().includes(q.toLowerCase());
  const byVolume = (a: PerpMarket, b: PerpMarket) => (stat(b)?.volUsd ?? -1) - (stat(a)?.volUsd ?? -1);
  const groups = (["equities", "commodities", "fx"] as const)
    .filter((c) => cls === "all" || cls === c)
    .map((c) => ({ c, ms: markets.filter((m) => m.assetClass === c && match(m)).sort(byVolume) }))
    .filter((g) => g.ms.length > 0);
  const lead = day
    ? ([...markets].filter((m) => stat(m) && m.fresh).sort((a, b) => Math.abs(stat(b)!.change) - Math.abs(stat(a)!.change))[0] ?? null)
    : null;
  const count = (c: PerpMarket["assetClass"] | "all") =>
    c === "all" ? markets.length : markets.filter((m) => m.assetClass === c).length;

  return (
    <>
      {lead ? <LeadMarket m={lead} d={stat(lead)!} onPick={onPick} /> : <section className="next next-sk sk" aria-hidden="true" />}

      <div className="mk-bar tm-bar">
        <div className="seg" role="tablist" aria-label="Asset class">
          {(["all", "equities", "commodities", "fx"] as const).map((c) => (
            <button key={c} type="button" role="tab" aria-selected={cls === c} onClick={() => setCls(c)}>
              {c === "all" ? "All" : CLASS_LABEL[c]}
              <span className="num">{count(c)}</span>
            </button>
          ))}
        </div>
        <label className="mk-search">
          <input
            ref={search}
            type="search"
            placeholder="Search markets"
            aria-label="Search markets"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <kbd aria-hidden="true">/</kbd>
        </label>
      </div>

      <div className="cal tm">
        {loading && (
          <section aria-hidden="true">
            <div className="wk-head">
              <span className="sk" style={{ width: 120, height: 28 }} />
            </div>
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="tm-row">
                <span className="sk" style={{ height: 40, gridColumn: "1 / -1" }} />
              </div>
            ))}
          </section>
        )}
        {groups.map(({ c, ms }) => {
          const sectors = new Map<string, PerpMarket[]>();
          for (const m of ms) sectors.set(sectorOf(m), [...(sectors.get(sectorOf(m)) ?? []), m]);
          const ordered = [...sectors.entries()].sort(
            (x, y) =>
              y[1].reduce((t, m) => t + (stat(m)?.volUsd ?? 0), 0) -
              x[1].reduce((t, m) => t + (stat(m)?.volUsd ?? 0), 0),
          );
          return (
            <section key={c} aria-label={CLASS_LABEL[c]}>
              <div className="wk-head">
                <h2>{CLASS_LABEL[c]}</h2>
                <span className="num dim">{ms.length} markets</span>
              </div>
              {ordered.map(([sector, list]) => (
                <div className="day" key={sector}>
                  <div className="day-date">
                    <span className="dow">{list.length} {list.length === 1 ? "market" : "markets"}</span>
                    <span className="dn">{sector}</span>
                  </div>
                  <div className="day-rows">
                    {list.map((m) => {
                      const d = stat(m);
                      const mine = (held.get(m.symbol) ?? BigInt(0)) > BigInt(0);
                      return (
                        <div className="mrow-wrap" key={m.symbol}>
                          <div className="mrow tm-mrow">
                            <button
                              type="button"
                              className="mrow-link tm-link"
                              onClick={() => onPick(m.symbol)}
                              aria-label={`${assetName(m.symbol)}, ${m.price !== null ? price(m.price) : "no price"}${d ? `, ${pct(d.change, 2)} in 24 hours` : ""}`}
                            >
                              <span className="mrow-main">
                                <Ticker symbol={m.symbol} />
                                <span className="mrow-name">
                                  <b>{assetName(m.symbol)}</b>
                                  <span>
                                    {m.symbol} · up to {m.maxLeverage}×
                                    {mine && ` · you hold ${fmtTokens(held.get(m.symbol))}`}
                                    {earning.has(m.symbol) && " · earning"}
                                  </span>
                                </span>
                              </span>
                              <span className="mrow-cell">
                                <span className="label">Price</span>
                                <span className="num v">{m.price !== null ? price(m.price) : "n/a"}</span>
                              </span>
                              <span className="mrow-cell">
                                <span className="label">24h</span>
                                <span className={`num v ${d ? (d.change < 0 ? "down" : "up") : ""}`}>
                                  {d ? pct(d.change, 2) : "n/a"}
                                </span>
                              </span>
                              <span className="mrow-cell">
                                <span className="label">Volume</span>
                                <span className="num v">{d ? usdCompact(d.volUsd) : "n/a"}</span>
                              </span>
                              <span className="mrow-status">
                                {m.fresh ? (
                                  <DaySpark symbol={m.symbol} up={(d?.change ?? 0) >= 0} />
                                ) : (
                                  <>
                                    <span className="pill pill-wait">Paused</span>
                                    <span className="why">Price is stale</span>
                                  </>
                                )}
                              </span>
                            </button>
                            <span className="mrow-end">
                              <button type="button" className="abtn abtn-quiet rule-btn" onClick={() => onPick(m.symbol)} tabIndex={-1}>
                                Trade
                              </button>
                              <span className="mrow-go" aria-hidden="true">›</span>
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </section>
          );
        })}
        {!loading && groups.length === 0 && (
          <div className="wk-empty">
            <span>No market matches “{q}”.</span>
            <button type="button" className="textlink" onClick={() => setQ("")}>
              Clear search
            </button>
          </div>
        )}
      </div>
    </>
  );
}

/** Sector for the calendar-style left column. */
const SECTORS: Record<string, string> = {
  QQQ: "Indexes", SPY: "Indexes", TLT: "Indexes", SOXL: "Indexes",
  NVDA: "Chips", AMD: "Chips", AVGO: "Chips", TSM: "Chips", ASML: "Chips", AMAT: "Chips", KLAC: "Chips",
  MU: "Chips", INTC: "Chips", QCOM: "Chips", ARM: "Chips", MRVL: "Chips", TXN: "Chips", SNDK: "Chips",
  SKHY: "Chips", CRDO: "Chips", CBRS: "Chips",
  ANT: "AI & cloud", MSFT: "AI & cloud", GOOGL: "AI & cloud", META: "AI & cloud", AMZN: "AI & cloud",
  ORCL: "AI & cloud", CRM: "AI & cloud", SNOW: "AI & cloud", NET: "AI & cloud", PLTR: "AI & cloud",
  CRWV: "AI & cloud", NBIS: "AI & cloud", IBM: "AI & cloud", DELL: "AI & cloud", CSCO: "AI & cloud",
  PANW: "AI & cloud", CRWD: "AI & cloud",
  COIN: "Crypto", HOOD: "Crypto", MSTR: "Crypto", CRCL: "Crypto", IREN: "Crypto",
  AAPL: "Consumer", TSLA: "Consumer", NFLX: "Consumer", BABA: "Consumer", SHAZ: "Consumer", OPEN: "Consumer",
  LLY: "Health", MRNA: "Health", SPCX: "Space",
  GOLD: "Metals", SILVER: "Metals", COPPER: "Metals", WTIOIL: "Energy",
};
const sectorOf = (m: PerpMarket) =>
  SECTORS[m.symbol] ?? (m.assetClass === "fx" ? "Currencies" : m.assetClass === "commodities" ? "Other" : "More stocks");

/** A real 24h line (hourly closes), fetched once the row scrolls into view and cached. */
const sparkCache = new Map<string, { at: number; pts: number[] }>();
function DaySpark({ symbol, up }: { symbol: string; up: boolean }) {
  const el = useRef<HTMLSpanElement>(null);
  const [pts, setPts] = useState<number[] | null>(() => sparkCache.get(symbol)?.pts ?? null);
  useEffect(() => {
    const hit = sparkCache.get(symbol);
    if (hit && Date.now() - hit.at < 10 * 60_000) return;
    const node = el.current;
    if (!node) return;
    let dead = false;
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e?.isIntersecting) return;
        io.disconnect();
        candles(symbol, "1h", 86400)
          .then((c) => {
            const p = c.map((k) => k.c);
            sparkCache.set(symbol, { at: Date.now(), pts: p });
            if (!dead) setPts(p);
          })
          .catch(() => {});
      },
      { rootMargin: "200px" },
    );
    io.observe(node);
    return () => {
      dead = true;
      io.disconnect();
    };
  }, [symbol]);
  const W = 120, H = 28;
  let d = "";
  if (pts && pts.length > 1) {
    const lo = Math.min(...pts), hi = Math.max(...pts);
    d = pts
      .map((v, i) => `${i ? "L" : "M"}${((i / (pts.length - 1)) * W).toFixed(1)},${(hi === lo ? H / 2 : H - 2 - ((v - lo) / (hi - lo)) * (H - 4)).toFixed(1)}`)
      .join("");
  }
  return (
    <span ref={el} className="tm-spark" aria-hidden="true">
      {d && (
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={up ? "up" : "down"}>
          <path d={d} />
        </svg>
      )}
    </span>
  );
}

/** The calendar's lead card, for markets: the biggest mover, brand photo out of a dot matrix. */
function LeadMarket({ m, d, onPick }: { m: PerpMarket; d: DayStats; onPick: (s: string) => void }) {
  const shader = useRef<ShaderHandle>(null);
  useEffect(() => {
    if (reducedMotion()) return;
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / 2200);
      shader.current?.setProgress(1 - (1 - p) ** 3);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, []);
  const name = assetName(m.symbol);
  const up = d.change >= 0;
  return (
    <section className="next" aria-label="Biggest move today" style={brandTheme(brandColor(m.symbol))}>
      <ShaderImage ref={shader} src="/brand/hero.png" mode={1} focus={[0.5, 0.8]} minTop={0.54} initial={reducedMotion() ? 1 : 0} />
      <div className="next-in">
        <div className="next-top">
          <span className="label" style={{ color: "rgb(245 246 238 / 0.8)" }}>
            Biggest move · 24h
          </span>
          <span className="pill pill-live">
            <i className="live-dot" aria-hidden="true" /> Trading 24/7
          </span>
        </div>
        <h2 className="next-h">
          <span className="next-tk">
            <Ticker symbol={m.symbol} />
          </span>
          {name} is {up ? "up" : "down"} {pct(Math.abs(d.change), 1).replace(/^[+-]/, "")} today.
        </h2>
        <div className="next-foot">
          <div className="next-stats">
            <div>
              <span className="label">{m.symbol} now</span>
              <span className="num v">{m.price !== null ? price(m.price) : price(d.markPx)}</span>
            </div>
            <div>
              <span className="label">24h volume</span>
              <span className="num v">{usdCompact(d.volUsd)}</span>
            </div>
            <div>
              <span className="label">Leverage</span>
              <span className="num v">up to {m.maxLeverage}×</span>
            </div>
          </div>
          <button type="button" className="abtn abtn-lg" onClick={() => onPick(m.symbol)}>
            Trade {m.symbol} <span className="arr" aria-hidden="true">→</span>
          </button>
        </div>
      </div>
    </section>
  );
}

// ─── ticket ──────────────────────────────────────────────────────────────────────────────

function Ticket({
  m,
  onLevels,
  facts,
}: {
  m: PerpMarket;
  onLevels?: (l: Level[]) => void;
  /** Market facts shown under the button (stock page only). */
  facts?: React.ReactNode;
}) {
  const w = useWallet();
  const router = useRouter();
  const now = useNow(1000);
  const [side, setSide] = useState<Side | null>(null);
  const [refundOn, setRefundOn] = useState(false);
  const payWith: string | null = null; // pay-with-stock is paused (2026-12-06)
  const lim = refundOn ? REFUND : PLAIN;
  const [preset, setPreset] = useState<number | null>(PLAIN.initial);
  const [custom, setCustom] = useState("");
  const [lev, setLev] = useState(() => Math.min(5, m.maxLeverage));
  const [win, setWin] = useState<RefundWindow | null>(null);
  const [held, setHeld] = useState<Held | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [qErr, setQErr] = useState<string | null>(null);
  const [phase, setPhase] = useState<"pick" | "confirm" | "working" | "done">("pick");
  const [step, setStep] = useState<Step>("build");
  const [fail, setFail] = useState<string | null>(null);
  const [doneTx, setDoneTx] = useState<string | null>(null);
  const [attest, setAttest] = useState(
    () => typeof window !== "undefined" && localStorage.getItem(ATTEST) === "1",
  );
  const seq = useRef(0);

  const amount = preset ?? Number(custom);
  const amountErr =
    preset === null && custom !== ""
      ? !Number.isFinite(amount) || amount < lim.min
        ? `The smallest amount here is ${usdShort(lim.min)}.`
        : amount > lim.max
          ? `The largest amount on the test network is ${usdShort(lim.max)}.`
          : null
      : null;
  const valid = side !== null && Number.isFinite(amount) && amount >= lim.min && amount <= lim.max;
  const key = `${refundOn ? "R" : "P"}:${side}:${amount}:${refundOn ? "" : lev}`;
  const q = valid && held?.key === key ? held.q : null;
  const liq = q && !isRefusal(q) ? q.liqPrice : null;
  const lvl = q && isRefunded(q) ? q.level : null;
  useEffect(() => {
    onLevels?.([
      ...(liq ? [{ v: liq, label: "Liquidation", tone: "liq" as const }] : []),
      ...(lvl && lvl !== liq ? [{ v: lvl, label: "Refund level", tone: "refund" as const }] : []),
    ]);
  }, [liq, lvl, onLevels]);

  async function windowFor(): Promise<RefundWindow> {
    if (win && new Date(win.refundCutoffTs).getTime() > Date.now() + 5_000) return win;
    const next = await api.refundWindow(m.symbol);
    setWin(next);
    return next;
  }

  async function fetchQuote(): Promise<AnyQuote | null> {
    if (!valid || !side) return null;
    const my = ++seq.current;
    setQuoting(true);
    try {
      const next = refundOn
        ? await api.refundedQuote({ hourId: (await windowFor()).hourId, side, amountUsd: amount })
        : await api.perpQuote({ symbol: m.symbol, side, marginUsd: amount, leverage: lev });
      if (my !== seq.current) return null;
      setHeld({ key, q: next });
      setQErr(null);
      return next;
    } catch (e) {
      if (my === seq.current) {
        setQErr(errorText(e, "Couldn't get a price. Try again in a moment."));
        setHeld(null);
      }
      return null;
    } finally {
      if (my === seq.current) setQuoting(false);
    }
  }

  useEffect(() => {
    if (phase !== "pick") return;
    if (!valid) {
      seq.current++;
      return;
    }
    const t = setTimeout(fetchQuote, preset === null || !refundOn ? 350 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, valid, phase]);

  // Plain quotes don't expire on the server; refresh both every 10 s so the numbers stay live.
  useEffect(() => {
    if (phase !== "pick" || !q) return;
    const t = setTimeout(() => document.visibilityState === "visible" && void fetchQuote(), 10_000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, phase]);

  function toggleRefund(on: boolean) {
    setRefundOn(on);
    setPreset((on ? REFUND : PLAIN).initial);
    setCustom("");
    setHeld(null);
    setQErr(null);
  }

  async function take() {
    if (!w.address || !side) return;
    setFail(null);
    setPhase("working");
    try {
      if (refundOn) {
        setStep("window");
        const wd = await windowFor();
        let cur = q && isRefunded(q) ? q : null;
        if (!cur || !cur.prepared) {
          setStep("prepare");
          await api.prepareRefunded({ hourId: wd.hourId, side });
          cur = null; // re-price against the market that now exists
        }
        setStep("build");
        if (!cur || new Date(cur.expiresAt).getTime() - Date.now() < 4000) {
          const fresh = await api.refundedQuote({ hourId: wd.hourId, side, amountUsd: amount });
          if (!isRefunded(fresh) || !fresh.tradable)
            throw new DeskApiError(
              409,
              localReason(fresh.reason) ?? "Not open for trading right now.",
            );
          cur = fresh;
        }
        const built = await api.buildRefunded({
          quoteId: cur.id,
          user: w.address,
          ...(payWith ? { payWith } : {}),
        });
        if (built.preTx) {
          // The token sale didn't fit in the trade's transaction: it goes first.
          setStep("sign");
          await sendTransaction(await w.signTransaction(fromBase64(built.preTx)));
        }
        setStep("sign");
        const signed = await w.signTransaction(fromBase64(built.tx));
        setStep("send");
        const sig = await sendTransaction(signed);
        setStep("record");
        await api.positionSubmitted(built.positionId, sig).catch(() => null);
        router.push(`/app/p/${built.positionId}`);
        return;
      }
      setStep("build");
      const built = await api.buildPerp({
        symbol: m.symbol,
        side,
        marginUsd: amount,
        leverage: lev,
        user: w.address,
      });
      setStep("sign");
      const signed = await w.signTransaction(fromBase64(built.tx));
      setStep("send");
      const sig = await sendTransaction(signed);
      setStep("record");
      await api.perpSubmitted(built.tradeId, sig).catch(() => null);
      setDoneTx(sig);
      setPhase("done");
    } catch (e) {
      setFail(failText(e));
      setPhase("confirm");
      setHeld(null);
      void fetchQuote();
    }
  }

  const sideWord = side === "UP" ? "Up" : "Down";
  const name = assetName(m.symbol);

  if (phase === "done") {
    return (
      <Glass
        symbol={m.symbol}
        px={m.price}
        title="You're in"
        sub={`${m.symbol} · ${sideWord} · ${lev}×`}
      >
        <p className="confirm-copy">
          {name} {sideWord.toLowerCase()} at <span className="num">{lev}×</span> with{" "}
          <span className="num">{usd(amount)}</span>. It&apos;s under Open positions on this page,
          with a Close button.
        </p>
        {doneTx && (
          <p className="fine2">
            <a href={explorerTx(doneTx)} target="_blank" rel="noreferrer">
              View the transaction
            </a>
          </p>
        )}
        <button
          type="button"
          className="abtn abtn-line abtn-lg abtn-block"
          onClick={() => (setPhase("pick"), setHeld(null), setDoneTx(null))}
        >
          New trade
        </button>
      </Glass>
    );
  }

  if (phase !== "pick" && side) {
    const steps: { id: Step; label: string }[] = [
      ...(refundOn
        ? [
            { id: "window" as const, label: "Opening this window's refund" },
            { id: "prepare" as const, label: "Pricing your refund" },
          ]
        : []),
      { id: "build", label: "Preparing your trade" },
      { id: "sign", label: "Approve in your wallet" },
      { id: "send", label: "Sending to Solana" },
      { id: "record", label: "Recording it" },
    ];
    const copy = !q ? (
      <>Getting a fresh price…</>
    ) : isRefunded(q) ? (
      <>
        {name} {sideWord.toLowerCase()} at <span className="num">{q.leverage.toFixed(1)}×</span>,{" "}
        <span className="num">{usd(amount)}</span>. If you&apos;re liquidated,{" "}
        <span className="num sig">{usdBase(q.refund)}</span> comes back. Refund cost:{" "}
        <span className="num">{usdBase(q.refundCost)}</span>.
      </>
    ) : isPlain(q) ? (
      <>
        {name} {sideWord.toLowerCase()} at <span className="num">{q.leverage}×</span>:{" "}
        <span className="num">{usdBase(q.margin)}</span> margin, position size{" "}
        <span className="num">{usdBase(q.notional)}</span>. Liquidated at{" "}
        <span className="num">{price(q.liqPrice)}</span>, and then the margin is gone.
      </>
    ) : (
      <>{localReason(q.reason)}</>
    );
    return (
      <Glass
        symbol={m.symbol}
        px={m.price}
        title="Check and sign"
        sub={`${m.symbol} · ${sideWord} · ${usd(amount)}`}
      >
        <p className="confirm-copy">{copy}</p>
        {phase === "working" ? (
          <ol className="steps" aria-live="polite">
            {steps.map((s, i) => {
              const at = steps.findIndex((x) => x.id === step);
              return (
                <li key={s.id} data-s={i < at ? "done" : i === at ? "now" : "next"}>
                  {s.label}
                </li>
              );
            })}
          </ol>
        ) : (
          <>
            <label className="check">
              <input
                type="checkbox"
                checked={attest}
                onChange={(e) => {
                  setAttest(e.target.checked);
                  localStorage.setItem(ATTEST, e.target.checked ? "1" : "0");
                }}
              />
              <span>
                I&apos;m not in the US, the UK or Canada, and I can trade from where I am.
              </span>
            </label>
            {fail && (
              <p className="note note-bad" role="alert">
                {fail}
              </p>
            )}
            <div className="row-btns">
              <button
                type="button"
                className="abtn abtn-signal abtn-lg take"
                disabled={!attest || !w.address || !tradable(q)}
                onClick={take}
              >
                Sign ·{" "}
                <span className="num">{q && !isRefusal(q) ? usdBase(q.debit) : usd(amount)}</span>
              </button>
              <button
                type="button"
                className="abtn abtn-line abtn-lg"
                onClick={() => (setPhase("pick"), setFail(null))}
              >
                Back
              </button>
            </div>
            <p className="fine2">
              {refundOn
                ? "Your wallet shows one transaction. It opens the position and buys the refund together, or does neither."
                : "Your wallet shows one transaction. You can close the position any time from this page."}
            </p>
          </>
        )}
      </Glass>
    );
  }

  let cta: { label: string; disabled: boolean; onClick?: () => void };
  if (!side) cta = { label: "Pick Up or Down", disabled: true };
  else if (!valid) cta = { label: "Set an amount", disabled: true };
  else if (!w.address)
    cta = {
      label: "Connect a wallet to trade",
      disabled: false,
      onClick: () => w.setPickerOpen(true),
    };
  else if (qErr) cta = { label: "No price right now", disabled: true };
  else if (!q) cta = { label: "Getting a price…", disabled: true };
  else if (!tradable(q)) cta = { label: "Not open for trading", disabled: true };
  else cta = { label: "", disabled: false, onClick: () => (setFail(null), setPhase("confirm")) };
  const sk = (wd: number) =>
    valid && !qErr && !q ? <span className="sk" style={{ width: wd, height: 22 }} /> : "n/a";

  return (
    <Glass
      symbol={m.symbol}
      px={m.price}
      title={name}
      sub={`${m.symbol} · ${CLASS_LABEL[m.assetClass]} · up to ${m.maxLeverage}×`}
    >
      <div className="sides" role="group" aria-label="Side">
        <button
          type="button"
          className="side side-up"
          aria-pressed={side === "UP"}
          onClick={() => setSide("UP")}
        >
          ↑ Up
          <small>You gain if {m.symbol} rises</small>
        </button>
        <button
          type="button"
          className="side side-down"
          aria-pressed={side === "DOWN"}
          onClick={() => setSide("DOWN")}
        >
          ↓ Down
          <small>You gain if {m.symbol} falls</small>
        </button>
      </div>

      <label className="tt-switch">
        <input
          type="checkbox"
          role="switch"
          checked={refundOn}
          onChange={(e) => toggleRefund(e.target.checked)}
        />
        <span className="tt-switch-ui" aria-hidden="true" />
        <span>
          <b>Refund if liquidated</b>
          <small>
            {refundOn
              ? "Leverage is set so liquidation sits at the refund level."
              : "Off: a plain position. Liquidation loses the margin."}
          </small>
        </span>
      </label>

      <div className="field">
        <div className="field-row">
          <span className="label" id="tt-amt">
            {refundOn ? "Amount" : "Margin"}
          </span>
          <span className="fine2">
            {refundOn
              ? "What you put in. The refund comes on top if you're liquidated."
              : "What you put in. The most you can lose, plus the fee."}
          </span>
        </div>
        <div className="presets" role="group" aria-labelledby="tt-amt">
          {lim.presets.map((p) => (
            <button
              key={p}
              type="button"
              className="preset"
              aria-pressed={preset === p}
              onClick={() => (setPreset(p), setCustom(""))}
            >
              ${p}
            </button>
          ))}
          <button
            type="button"
            className="preset"
            aria-pressed={preset === null}
            onClick={() => setPreset(null)}
          >
            Other
          </button>
        </div>
        {preset === null && (
          <>
            <label className="money-in">
              <span aria-hidden="true">$</span>
              <input
                autoFocus
                inputMode="decimal"
                aria-label="Custom amount in dollars"
                aria-invalid={!!amountErr}
                placeholder={`${lim.min} to ${lim.max}`}
                value={custom}
                onChange={(e) => setCustom(e.target.value.replace(/[^\d.]/g, ""))}
              />
            </label>
            {amountErr && <span className="field-err">{amountErr}</span>}
          </>
        )}
      </div>

      {!refundOn && (
        <div className="field">
          <div className="field-row">
            <label className="label" htmlFor="tt-lev">
              Leverage
            </label>
            <span className="num tt-levv">{lev}×</span>
          </div>
          <input
            id="tt-lev"
            className="tt-range"
            type="range"
            min={1}
            max={m.maxLeverage}
            step={1}
            value={lev}
            onChange={(e) => setLev(Number(e.target.value))}
            aria-valuetext={`${lev} times`}
          />
          <div className="tt-range-ends num">
            <span>1×</span>
            <span>{m.maxLeverage}×</span>
          </div>
        </div>
      )}

      <div className="quote" aria-live="polite" aria-busy={quoting}>
        {refundOn ? (
          <>
            <div className="qrow">
              <span className="k">
                Refund if liquidated
                <span>
                  {q && isRefunded(q)
                    ? `Refund cost ${usdBase(q.refundCost)}`
                    : "Shown before you sign"}
                </span>
              </span>
              <span className={`num v${side ? " sig" : " v-hint"}`}>
                {q && isRefunded(q) ? usdBase(q.refund) : !side ? "Pick a side" : sk(90)}
              </span>
            </div>
            <div className="qrow">
              <span className="k">Leverage, set by the desk</span>
              <span className="num v">
                {q && isRefunded(q) ? `${q.leverage.toFixed(1)}×` : side ? sk(60) : "n/a"}
              </span>
            </div>
          </>
        ) : (
          <div className="qrow">
            <span className="k">
              Position size
              <span>
                {q && isPlain(q) ? `Fee ${usdBase(q.openFee)} to open` : "Margin × leverage"}
              </span>
            </span>
            <span className="num v">
              {q && isPlain(q)
                ? usdBase(q.notional)
                : side
                  ? sk(90)
                  : Number.isFinite(amount) && amount > 0
                    ? usd(amount * lev)
                    : "n/a"}
            </span>
          </div>
        )}
        <div className="qrow">
          <span className="k">
            Liquidation price
            {q && !isRefusal(q) && q.markPrice > 0 && (
              <span className="num">
                {pct(((q.liqPrice - q.markPrice) / q.markPrice) * 100, 2)} from now
              </span>
            )}
          </span>
          <span className="num v">
            {q && !isRefusal(q) ? (
              price(q.liqPrice)
            ) : side ? (
              sk(80)
            ) : !refundOn && m.price ? (
              // Before a side is picked: where each side would be liquidated, from the margin rules.
              <span className="tt-liq2">
                <span className="up">↑ {price(m.price * (1 - 1 / lev + m.mmBps / 1e4))}</span>
                <span className="down">↓ {price(m.price * (1 + 1 / lev - m.mmBps / 1e4))}</span>
              </span>
            ) : (
              "n/a"
            )}
          </span>
        </div>
        <div className="qrow">
          <span className="k">Paid at open</span>
          <span className="num v">
            {q && !isRefusal(q) ? usdBase(q.debit) : usd(Number.isFinite(amount) ? amount : 0)}
          </span>
        </div>
      </div>

      {qErr && <p className="note note-warn">{qErr}</p>}
      {q && isRefusal(q) && <p className="note note-info">{localReason(q.reason)}</p>}
      {q && !isRefusal(q) && !q.tradable && (
        <p className="note note-info">{localReason(q.reason)} The numbers above are a preview.</p>
      )}
      {refundOn && win && (
        <p className="note note-info">
          This refund window runs to {clock(win.endTs)}. The trade closes by {clock(win.closeBy)} if
          it&apos;s still open, and the refund pays if any posted {m.symbol} price before then
          reaches the level{q && isRefunded(q) ? ` (${price(q.level)})` : ""}.
        </p>
      )}

      <button
        type="button"
        className="abtn abtn-signal abtn-lg abtn-block take"
        data-side={side ?? undefined}
        disabled={cta.disabled}
        onClick={cta.onClick}
      >
        {cta.label || (
          <>
            {sideWord} {q && isRefunded(q) ? `at ${q.leverage.toFixed(1)}×` : `at ${lev}×`} ·{" "}
            <span className="num">{usdShort(Math.round(amount * 100) / 100)}</span>
          </>
        )}
      </button>
      <div className="qmeta">
        <span>
          {refundOn
            ? "Refunded trades close at the end of their window."
            : "Stays open until you close it or it's liquidated."}
        </span>
        {q && isRefunded(q) && new Date(q.expiresAt).getTime() > now && (
          <span className="num">{Math.ceil((new Date(q.expiresAt).getTime() - now) / 1000)}s</span>
        )}
      </div>
      {facts}
    </Glass>
  );
}

// ─── open positions ──────────────────────────────────────────────────────────────────────

function Positions({ markets, only }: { markets: PerpMarket[]; only?: string }) {
  const w = useWallet();
  const perps = usePerpTrades(w.address);
  const refunded = usePositions(w.address);
  const [busy, setBusy] = useState<string | null>(null);
  const [fail, setFail] = useState<{ id: string; text: string } | null>(null);
  const [covers, setCovers] = useState<CoverView[]>([]);
  const [offer, setOffer] = useState<CoverQuote | null>(null);
  useEffect(() => {
    if (!w.address) return;
    api.covers(w.address).then((r) => setCovers(r.covers)).catch(() => {});
  }, [w.address, busy]);
  if (!w.address)
    return only ? null : (
      <section className="tt-pos">
        <h2 className="tbl-h">Your positions</h2>
        <p className="dim">Connect a wallet to see and close your positions here.</p>
        <button type="button" className="abtn abtn-line" onClick={() => w.setPickerOpen(true)}>
          Connect wallet
        </button>
      </section>
    );
  const coverOf = new Map(covers.filter((c) => c.state === "OPEN").map((c) => [c.position, c]));

  async function quoteCover(id: string) {
    setBusy(id);
    setFail(null);
    try {
      const q = await api.coverQuote(id);
      if (!q.protectable) setFail({ id, text: q.reason ?? "This position can't be protected right now." });
      else setOffer(q);
    } catch (e) {
      setFail({ id, text: failText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function protect(q: CoverQuote) {
    if (!w.address || !q.quoteId) return;
    setBusy(q.tradeId);
    setFail(null);
    try {
      const { tx } = await api.buildCover(q.quoteId, w.address);
      await sendTransaction(await w.signTransaction(fromBase64(tx)));
      setOffer(null);
    } catch (e) {
      setFail({ id: q.tradeId, text: failText(e) });
    } finally {
      setBusy(null);
    }
  }
  const px = new Map(markets.map((m) => [m.symbol, m.price]));
  const mine = (s: string) => !only || s === only;
  const livePerps = (perps.data ?? []).filter(
    (t) => (t.state === "LIVE" || t.state === "SIGNED") && mine(t.symbol),
  );
  const liveRefunded = (refunded.data ?? []).filter(
    (p) =>
      p.kind === "REFUNDED" && (p.state === "LIVE" || p.state === "SIGNED") && mine(p.symbol),
  );
  const recent = (perps.data ?? [])
    .filter((t) => (t.state === "CLOSED" || t.state === "LIQUIDATED") && mine(t.symbol))
    .slice(0, 5);

  async function close(kind: "perp" | "refunded", id: string) {
    if (!w.address) return;
    setBusy(id);
    setFail(null);
    try {
      const { tx } =
        kind === "perp"
          ? await api.closePerp(id, w.address)
          : await api.closePosition(id, w.address);
      const signed = await w.signTransaction(fromBase64(tx));
      const sig = await sendTransaction(signed);
      if (kind === "perp") await api.perpClosed(id, sig).catch(() => null);
      perps.reload();
      refunded.reload();
    } catch (e) {
      setFail({ id, text: failText(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="tt-pos" aria-label="Open positions">
      <div className="pos-head">
        <h2 className="tbl-h">{only ? `Your ${only} positions` : "Your positions"}</h2>
        {livePerps.length + liveRefunded.length > 0 && (
          <span className="num pos-count">{livePerps.length + liveRefunded.length} open</span>
        )}
      </div>
      {livePerps.length === 0 && liveRefunded.length === 0 && (
        <div className="pos-empty">
          <b>{only ? "Nothing open here yet." : "No open positions."}</b>
          <span>
            {only
              ? "Pick Up or Down on the right to open one."
              : "Open any market, pick Up or Down, and it shows here with a Close button."}
          </span>
        </div>
      )}
      <ul className="tt-pos-list">
        {livePerps.map((t) => (
          <PerpRow
            key={t.id}
            t={t}
            mark={px.get(t.symbol) ?? t.markPrice}
            busy={busy === t.id}
            onClose={() => close("perp", t.id)}
            fail={fail?.id === t.id ? fail.text : null}
            cover={coverOf.get(t.position) ?? null}
            offer={offer?.tradeId === t.id ? offer : null}
            onProtect={() => (offer?.tradeId === t.id ? protect(offer) : quoteCover(t.id))}
            onCancel={() => setOffer(null)}
          />
        ))}
        {liveRefunded.map((p) => (
          <RefundedRow
            key={p.id}
            p={p}
            busy={busy === p.id}
            onClose={() => close("refunded", p.id)}
            fail={fail?.id === p.id ? fail.text : null}
          />
        ))}
      </ul>
      {recent.length > 0 && (
        <>
          <h2 className="tbl-h">Recently closed</h2>
          <ul className="tt-pos-list">
            {recent.map((t) => (
              <li key={t.id} className="tt-pos-row">
                <span className="mrow-name">
                  <b>
                    {t.symbol} {t.side === "UP" ? "Up" : "Down"} {t.leverage}×
                  </b>
                  <span>{t.state === "LIQUIDATED" ? "Liquidated" : "Closed"}</span>
                </span>
                <span className={`num v ${t.pnl && Number(t.pnl) < 0 ? "down" : "up"}`}>
                  {t.pnl ? signedUsd(toUsd(t.pnl)) : "n/a"}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="fine2">
        Refunded trades also show in <Link href="/app/trades">Your trades</Link>.
      </p>
      {!only && <PhoenixPanel />}
    </section>
  );
}

function PerpRow({
  t,
  mark,
  busy,
  onClose,
  fail,
  cover,
  offer,
  onProtect,
  onCancel,
}: {
  t: PerpTradeView;
  mark: number | null;
  busy: boolean;
  onClose: () => void;
  fail: string | null;
  cover: CoverView | null;
  offer: CoverQuote | null;
  onProtect: () => void;
  onCancel: () => void;
}) {
  const pnl = t.pnl ? toUsd(t.pnl) : null;
  return (
    <li className="tt-pos-row">
      <Ticker symbol={t.symbol} />
      <span className="mrow-name">
        <b>
          {t.symbol} {t.side === "UP" ? "Up" : "Down"} {t.leverage}×{" "}
          {cover && <span className="pill pill-live">Protected</span>}
        </b>
        <span className="num">
          {cover && <>pays {usdBase(cover.refund)} if {price(cover.level)} is hit · </>}
          {usdBase(t.margin)} margin · entry{" "}
          {t.entryPrice !== null ? price(t.entryPrice) : "confirming"} · liq{" "}
          {t.liqPrice !== null ? price(t.liqPrice) : "n/a"}
        </span>
      </span>
      <span className="tt-pos-v">
        <span className="label">Now {mark !== null ? price(mark) : ""}</span>
        <span className={`num v ${pnl === null ? "" : pnl < 0 ? "down" : "up"}`}>
          {pnl !== null ? signedUsd(pnl) : "n/a"}
        </span>
      </span>
      <button
        type="button"
        className="abtn abtn-line"
        disabled={busy || t.state !== "LIVE"}
        onClick={onClose}
      >
        {busy ? "Closing…" : "Close"}
      </button>
      {!cover && t.state === "LIVE" && (
        <button type="button" className="abtn abtn-signal" disabled={busy} onClick={onProtect}>
          {busy ? "Pricing…" : offer ? `Pay ${usdBase(offer.premium!)}` : "Protect"}
        </button>
      )}
      {offer && (
        <p className="note note-info tt-pos-fail">
          Pay {usdBase(offer.premium!)} now. If {t.symbol} touches {price(offer.level)} before{" "}
          {clock(offer.windowEnd)}, you get {usdBase(offer.refund!)}, liquidated or not. Your
          position stays yours.{" "}
          <button type="button" className="textlink" onClick={onCancel}>
            Not now
          </button>
        </p>
      )}
      {fail && (
        <p className="note note-bad tt-pos-fail" role="alert">
          {fail}
        </p>
      )}
    </li>
  );
}

function RefundedRow({
  p,
  busy,
  onClose,
  fail,
}: {
  p: PositionView;
  busy: boolean;
  onClose: () => void;
  fail: string | null;
}) {
  return (
    <li className="tt-pos-row">
      <Ticker symbol={p.symbol} />
      <span className="mrow-name">
        <b>
          <Link href={`/app/p/${p.id}`}>
            {p.symbol} {p.side === "UP" ? "Up" : "Down"}{" "}
            {p.leverage ? `${p.leverage.toFixed(1)}×` : ""}
          </Link>{" "}
          <span className="pill pill-live">Refund on</span>
        </b>
        <span className="num">
          {usdBase(p.amount)} in · refund {usdBase(p.tokens)} if liquidated · liq{" "}
          {p.liqPrice !== null ? price(p.liqPrice) : "n/a"}
        </span>
      </span>
      <span className="tt-pos-v">
        <span className="label">Level</span>
        <span className="num v">{p.level !== null ? price(p.level) : "n/a"}</span>
      </span>
      <button
        type="button"
        className="abtn abtn-line"
        disabled={busy || p.state !== "LIVE"}
        onClick={onClose}
      >
        {busy ? "Closing…" : "Close"}
      </button>
      {fail && (
        <p className="note note-bad tt-pos-fail" role="alert">
          {fail}
        </p>
      )}
    </li>
  );
}

export function TradeTabSkeleton() {
  return (
    <div className="awrap page-top" role="status" aria-label="Loading markets">
      <div className="ptitle">
        <span className="sk" style={{ width: 160, height: 40 }} />
      </div>
      <div className="mgrid tt-grid">
        <span className="sk" style={{ height: 480, borderRadius: 10 }} />
        <span className="sk" style={{ height: 520, borderRadius: 16 }} />
      </div>
    </div>
  );
}
