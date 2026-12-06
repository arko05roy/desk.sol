"use client";

import { useEffect, useState } from "react";

/**
 * Hyperliquid's public xyz market: same underlyings as ours, quoted 24/7. Used only for
 * reference data we don't keep ourselves (24h change, 24h volume, candle history).
 */
export const HL = "https://api.hyperliquid.xyz/info";

/** Our symbol → the xyz name. FX pairs are listed by their base there (EURUSD → EUR). */
const RENAME: Record<string, string> = { WTIOIL: "CL", SPY: "SP500", QQQ: "XYZ100" };
export const coinFor = (s: string) =>
  RENAME[s] ?? (/^[A-Z]{3}USD$/.test(s) ? s.slice(0, 3) : s.replace(/^USD([A-Z]{3})$/, "$1"));

export type DayStats = {
  prevDayPx: number;
  markPx: number;
  volUsd: number;
  change: number;
  /** Open interest in dollars. */
  oiUsd: number;
  /** Hourly funding rate, as a fraction. */
  funding: number;
};

let cache: { at: number; data: Map<string, DayStats> } | null = null;

async function loadDay(): Promise<Map<string, DayStats>> {
  if (cache && Date.now() - cache.at < 10_000) return cache.data;
  const r = await fetch(HL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "metaAndAssetCtxs", dex: "xyz" }),
  });
  if (!r.ok) throw new Error(String(r.status));
  const [meta, ctxs] = (await r.json()) as [
    { universe: { name: string }[] },
    { prevDayPx: string; markPx: string; dayNtlVlm: string; openInterest: string; funding: string }[],
  ];
  const out = new Map<string, DayStats>();
  meta.universe.forEach((u, i) => {
    const c = ctxs[i];
    if (!c) return;
    const prev = +c.prevDayPx, mark = +c.markPx;
    out.set(u.name.replace(/^xyz:/, ""), {
      prevDayPx: prev,
      markPx: mark,
      volUsd: +c.dayNtlVlm,
      change: prev ? ((mark - prev) / prev) * 100 : 0,
      oiUsd: +c.openInterest * mark,
      funding: +c.funding,
    });
  });
  cache = { at: Date.now(), data: out };
  return out;
}

/** 24h stats per xyz coin, refreshed every 15 s. Null until the first load (or if it fails). */
export function useDayStats() {
  const [data, setData] = useState<Map<string, DayStats> | null>(null);
  useEffect(() => {
    let dead = false;
    const run = () =>
      loadDay()
        .then((d) => !dead && setData(d))
        .catch(() => {});
    void run();
    const t = setInterval(() => document.visibilityState === "visible" && void run(), 15_000);
    return () => {
      dead = true;
      clearInterval(t);
    };
  }, []);
  return data;
}

export type Candle = { t: number; o: number; h: number; l: number; c: number; v: number };

export async function candles(symbol: string, interval: string, backSec: number): Promise<Candle[]> {
  const now = Date.now();
  const r = await fetch(HL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      type: "candleSnapshot",
      req: { coin: `xyz:${coinFor(symbol)}`, interval, startTime: now - backSec * 1000, endTime: now },
    }),
  });
  if (!r.ok) throw new Error(String(r.status));
  const rows = (await r.json()) as { t: number; o: string; h: string; l: string; c: string; v: string }[];
  return rows.map((k) => ({ t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v }));
}

/** Compact dollars for volume: $6.1M, $840K. */
export const usdCompact = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 }).format(n);
