"use client";

import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  createChart,
  CrosshairMode,
  HistogramSeries,
  LastPriceAnimationMode,
  LineStyle,
  type CandlestickData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import { pct, price } from "@/lib/format";
import { candles } from "@/lib/hl";
import type { Level } from "./StockChart";

/**
 * The stock page chart, drawn with TradingView's Lightweight Charts. History comes from
 * Hyperliquid's xyz market (same underlyings, quoted 24/7); the live mark moves the last bar.
 * You pick a range; the candle size follows from it.
 */

const RANGES = [
  { id: "1D", iv: "5m", sec: 300, back: 86400 },
  { id: "1W", iv: "30m", sec: 1800, back: 7 * 86400 },
  { id: "1M", iv: "2h", sec: 7200, back: 30 * 86400 },
  { id: "3M", iv: "8h", sec: 28800, back: 90 * 86400 },
  { id: "1Y", iv: "1d", sec: 86400, back: 365 * 86400 },
] as const;
type Range = (typeof RANGES)[number]["id"];
type Kind = "candles" | "line";

const C = {
  grid: "rgba(231,233,214,0.04)",
  text: "#8a9099",
  line: "rgba(231,233,214,0.14)",
  up: "#3ddc97",
  down: "#ff5c5c",
  liq: "#ff5c5c",
  refund: "#c6f432",
  entry: "#c9cbbb",
};

type Bar = CandlestickData<UTCTimestamp> & { v: number };

async function loadBars(symbol: string, r: (typeof RANGES)[number]): Promise<Bar[]> {
  return (await candles(symbol, r.iv, r.back)).map((k) => ({
    time: Math.floor(k.t / 1000) as UTCTimestamp,
    open: k.o,
    high: k.h,
    low: k.l,
    close: k.c,
    v: k.v,
  }));
}

const alpha = (rgb: string, a: number) => rgb.replace(")", ` / ${a})`);

export function CandleChart({
  symbol,
  brand,
  live,
  levels = [],
  fallback,
}: {
  symbol: string;
  /** Brand colour as `rgb(r g b)`, already lifted to read on the dark background. */
  brand: string;
  live: number | null;
  levels?: Level[];
  fallback: React.ReactNode;
}) {
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const candle = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const area = useRef<ISeriesApi<"Area"> | null>(null);
  const vol = useRef<ISeriesApi<"Histogram"> | null>(null);
  const last = useRef<Bar | null>(null);
  const first = useRef<Bar | null>(null);
  const lines = useRef<IPriceLine[]>([]);
  const [range, setRange] = useState<Range>("1D");
  const [kind, setKind] = useState<Kind>("candles");
  const [state, setState] = useState<"loading" | "ok" | "none">("loading");
  const [hover, setHover] = useState<Bar | null>(null);
  const [tail, setTail] = useState<{ first: Bar; last: Bar } | null>(null);

  // One chart per stock page (the page remounts per symbol).
  useEffect(() => {
    if (!el.current) return;
    const mono = "ui-monospace, SFMono-Regular, Menlo, monospace";
    const c = createChart(el.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: C.text,
        fontFamily: mono,
        fontSize: 11,
        attributionLogo: true,
      },
      grid: { vertLines: { visible: false }, horzLines: { color: C.grid } },
      crosshair: {
        mode: CrosshairMode.Magnet,
        vertLine: { color: alpha(brand, 0.5), width: 1, style: LineStyle.Solid, labelBackgroundColor: "#22262c" },
        horzLine: { color: alpha(brand, 0.5), width: 1, style: LineStyle.Dashed, labelBackgroundColor: "#22262c" },
      },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.1, bottom: 0.24 } },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 4 },
      handleScale: { axisPressedMouseMove: true },
    });
    const fmt = { type: "custom" as const, formatter: (p: number) => price(p), minMove: 0.01 };
    candle.current = c.addSeries(CandlestickSeries, {
      upColor: C.up,
      downColor: C.down,
      borderVisible: false,
      wickUpColor: C.up,
      wickDownColor: C.down,
      priceFormat: fmt,
    });
    area.current = c.addSeries(AreaSeries, {
      lineColor: brand,
      lineWidth: 2,
      topColor: alpha(brand, 0.28),
      bottomColor: alpha(brand, 0),
      priceFormat: fmt,
      visible: false,
      lastPriceAnimation: LastPriceAnimationMode.Continuous,
      crosshairMarkerBackgroundColor: brand,
    });
    vol.current = c.addSeries(HistogramSeries, {
      priceScaleId: "vol",
      priceFormat: { type: "volume" },
      lastValueVisible: false,
      priceLineVisible: false,
    });
    c.priceScale("vol").applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    c.subscribeCrosshairMove((p) => {
      const s = candle.current;
      const d = p.time && s ? (s.data().find((b) => b.time === p.time) as Bar | undefined) : undefined;
      setHover(d ?? null);
    });
    chart.current = c;
    return () => {
      c.remove();
      chart.current = candle.current = area.current = vol.current = null;
      lines.current = [];
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    candle.current?.applyOptions({ visible: kind === "candles" });
    area.current?.applyOptions({ visible: kind === "line" });
  }, [kind]);

  // History for the picked range, refreshed every 30 s.
  useEffect(() => {
    const r = RANGES.find((x) => x.id === range)!;
    let dead = false;
    let fitted = false;
    const load = async () => {
      try {
        const bars = await loadBars(symbol, r);
        if (dead || !candle.current || !area.current || !vol.current) return;
        if (bars.length === 0) return setState("none");
        candle.current.setData(bars);
        area.current.setData(bars.map((b) => ({ time: b.time, value: b.close })));
        vol.current.setData(
          bars.map((b) => ({ time: b.time, value: b.v, color: b.close >= b.open ? "rgba(61,220,151,0.28)" : "rgba(255,92,92,0.28)" })),
        );
        first.current = bars[0]!;
        last.current = bars.at(-1)!;
        setTail({ first: bars[0]!, last: bars.at(-1)! });
        if (!fitted) {
          chart.current?.timeScale().fitContent();
          fitted = true;
        }
        setState("ok");
      } catch {
        if (!dead && !last.current) setState("none");
      }
    };
    last.current = null;
    void load();
    const t = setInterval(() => document.visibilityState === "visible" && void load(), 30_000);
    return () => {
      dead = true;
      clearInterval(t);
    };
  }, [symbol, range]);

  // The live mark moves the last bar (or opens the next one) between refreshes.
  useEffect(() => {
    const b = last.current;
    if (live === null || !b || !candle.current || !area.current) return;
    // When our price and the history source disagree by more than 1.5% (devnet sim vs the real
    // market), stitching them draws a fake move at the right edge. Leave the history alone.
    if (Math.abs(live - b.close) / b.close > 0.015) return;
    const sec = RANGES.find((x) => x.id === range)!.sec;
    const bucket = (Math.floor(Date.now() / 1000 / sec) * sec) as UTCTimestamp;
    const next: Bar =
      bucket > b.time
        ? { time: bucket, open: b.close, high: Math.max(b.close, live), low: Math.min(b.close, live), close: live, v: 0 }
        : { ...b, high: Math.max(b.high, live), low: Math.min(b.low, live), close: live };
    candle.current.update(next);
    area.current.update({ time: next.time, value: next.close });
    last.current = next;
  }, [live, range]);

  // Liquidation / refund levels from the ticket, on whichever series is showing.
  useEffect(() => {
    const s = kind === "candles" ? candle.current : area.current;
    if (!s) return;
    const owners = [candle.current, area.current];
    for (const l of lines.current) for (const o of owners) try { o?.removePriceLine(l); } catch {}
    lines.current = levels.map((l) =>
      s.createPriceLine({ price: l.v, color: C[l.tone], lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: l.label }),
    );
  }, [levels, state, kind]);

  // Header readout: the hovered bar, else the change over the whole range.
  const r0 = tail?.first.open ?? null;
  const shown = hover ?? tail?.last ?? null;
  const chg = hover ? ((hover.close - hover.open) / hover.open) * 100 : r0 && tail ? ((tail.last.close - r0) / r0) * 100 : null;
  const tone = chg !== null && chg < 0 ? "down" : "up";

  return (
    <div className="cc">
      <div className="cc-bar">
        <div className="cc-ranges" role="tablist" aria-label="Time range">
          {RANGES.map((r) => (
            <button
              key={r.id}
              type="button"
              role="tab"
              aria-selected={range === r.id}
              onClick={() => {
                if (r.id !== range) setState("loading");
                setRange(r.id);
              }}
            >
              {r.id}
            </button>
          ))}
        </div>
        <div className="cc-read num" aria-live="off">
          {shown && state === "ok" && (
            <>
              {hover ? (
                <>
                  <span>O <b>{price(hover.open)}</b></span>
                  <span>H <b>{price(hover.high)}</b></span>
                  <span>L <b>{price(hover.low)}</b></span>
                  <span>C <b>{price(hover.close)}</b></span>
                </>
              ) : (
                <span>{range} change</span>
              )}
              {chg !== null && <b className={tone}>{pct(chg, 2)}</b>}
            </>
          )}
        </div>
        <div className="cc-kind" role="group" aria-label="Chart type">
          {(["candles", "line"] as const).map((k) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>
              {k === "candles" ? "Candles" : "Line"}
            </button>
          ))}
        </div>
      </div>
      <div className="cc-box">
        <div ref={el} className="cc-canvas" style={{ visibility: state === "none" ? "hidden" : "visible" }} />
        {state === "loading" && <span className="sk cc-sk" aria-label="Loading chart" />}
        {state === "none" && <div className="cc-fallback">{fallback}</div>}
      </div>
    </div>
  );
}
