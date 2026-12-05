"use client";

import type { HourDetail, HourLiveMessage, HourView, LiveMessage, MomentDetail, MomentView, PerpMarketList, PerpTradeView, PositionView, StockList, EarnList, TradeView } from "@desk/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorText } from "./api";
import { balances } from "./rpc";

/** Ticks every `ms`. Countdowns read from this, not their own timers. */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export type Resource<T> = { data: T | undefined; error: string | null; loading: boolean; reload: () => void };

/**
 * Fetch with stale-while-revalidate: data stays on screen during refetch and poll, so
 * nothing re-animates or flashes a skeleton. `key` null = don't fetch. Data from an older
 * key is never shown for a new one.
 */
export function useResource<T>(key: string | null, load: () => Promise<T>, pollMs?: number): Resource<T> {
  const [state, setState] = useState<{ key: string | null; data?: T; error: string | null }>({ key: null, error: null });
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });
  const [n, setN] = useState(0);

  useEffect(() => {
    if (key === null) return;
    let live = true;
    const run = () =>
      loadRef
        .current()
        .then((d) => live && setState({ key, data: d, error: null }))
        .catch(
          (e) =>
            live &&
            setState((s) => ({ key, data: s.key === key ? s.data : undefined, error: errorText(e, "Couldn't reach desk.sol. Check your connection and try again.") })),
        );
    void run();
    const t = pollMs ? setInterval(run, pollMs) : undefined;
    return () => {
      live = false;
      if (t) clearInterval(t);
    };
  }, [key, pollMs, n]);

  const reload = useCallback(() => setN((x) => x + 1), []);
  const mine = key !== null && state.key === key;
  return {
    data: mine ? state.data : undefined,
    error: mine ? state.error : null,
    loading: key !== null && (!mine || (state.data === undefined && state.error === null)),
    reload,
  };
}

export const useMoments = () => useResource<MomentView[]>("moments", () => api.moments(), 30_000);
export const useMoment = (id: string | null) =>
  useResource<MomentDetail>(id ? `moment:${id}` : null, () => api.moment(id!), 15_000);
export const useTrades = (user: string | null) =>
  useResource<TradeView[]>(user ? `trades:${user}` : null, () => api.trades(user!), 10_000);

export function useBalances(user: string | null) {
  return useResource(user ? `bal:${user}` : null, () => balances(user!), 20_000);
}

export type Tick = { t: number; price: number };

/**
 * Live prices (and one trade) over WS /live. If the socket fails or stays silent for 5 s
 * (serverless hosts can't always hold one open), it falls back to polling every 2 s.
 */
export function useLive(symbol: string | null, momentId: string | null, tradeId?: string | null) {
  const [ticks, setTicks] = useState<Tick[]>([]);
  const [trade, setTrade] = useState<TradeView | null>(null);
  const [mode, setMode] = useState<"connecting" | "live" | "polling">("connecting");

  useEffect(() => {
    if (!symbol) return;
    let closed = false;
    let poll: ReturnType<typeof setInterval> | undefined;
    let got = false;

    const push = (price: number, publishTs: number) =>
      setTicks((xs) => {
        const t = publishTs * 1000;
        if (xs.length && xs[xs.length - 1]!.t >= t) return xs;
        return [...xs.slice(-899), { t, price }];
      });

    const onMsg = (m: LiveMessage | HourLiveMessage) => {
      got = true;
      setMode("live");
      if (m.type === "prices") {
        const p = m.prices.find((x) => x.symbol === symbol);
        if (p) push(p.price, p.publishTs);
      } else if (m.type === "trade") setTrade(m.trade);
    };

    const startPolling = () => {
      if (closed || poll) return;
      setMode("polling");
      const run = async () => {
        const [m, t] = await Promise.all([
          momentId ? api.moment(momentId).catch(() => null) : Promise.resolve(null),
          tradeId ? api.trade(tradeId).catch(() => null) : Promise.resolve(null),
        ]);
        if (m?.price) push(m.price.value, m.price.publishTs);
        if (t) setTrade(t);
      };
      void run();
      poll = setInterval(run, 2000);
    };

    let stop: () => void = () => {};
    try {
      stop = api.live({ symbols: [symbol], trade: tradeId ?? undefined }, onMsg);
    } catch {
      startPolling();
    }
    const watchdog = setTimeout(() => !got && (stop(), startPolling()), 5000);
    return () => {
      closed = true;
      clearTimeout(watchdog);
      if (poll) clearInterval(poll);
      stop();
    };
  }, [symbol, momentId, tradeId]);

  return { ticks, trade, mode };
}

/* ── v2: Hourly and refunded trades ── */

export const useHours = () => useResource<HourView[]>("hours", () => api.hours(), 15_000);
export const useHour = (id: string | null) => useResource<HourDetail>(id ? `hour:${id}` : null, () => api.hour(id!), 10_000);
export const usePositions = (user: string | null) =>
  useResource<PositionView[]>(user ? `positions:${user}` : null, () => api.positions(user!), 10_000);
export const usePosition = (id: string | null) => useResource<PositionView>(id ? `position:${id}` : null, () => api.position(id!), 5000);

export type HourLive = { ticks: Tick[]; up: number | null; down: number | null; secondsLeft: number | null; mode: "connecting" | "live" | "polling" };

/**
 * One hour, live: the symbol's prices plus the hour's Up/Down pool prices and countdown over
 * WS /live. Falls back to polling the hour every 2 s, like useLive.
 */
export function useHourLive(symbol: string | null, hourId: string | null): HourLive {
  // Ticks are kept per hour, so switching hours never shows the previous hour's line.
  const [series, setSeries] = useState<{ hourId: string | null; ticks: Tick[] }>({ hourId: null, ticks: [] });
  const [pool, setPool] = useState<{ up: number | null; down: number | null; secondsLeft: number | null }>({ up: null, down: null, secondsLeft: null });
  const [mode, setMode] = useState<HourLive["mode"]>("connecting");

  useEffect(() => {
    if (!symbol || !hourId) return;
    let closed = false;
    let poll: ReturnType<typeof setInterval> | undefined;
    let got = false;
    const push = (price: number, publishTs: number) =>
      setSeries((cur) => {
        const xs = cur.hourId === hourId ? cur.ticks : [];
        const t = publishTs * 1000;
        if (xs.length && xs[xs.length - 1]!.t >= t) return cur.hourId === hourId ? cur : { hourId, ticks: xs };
        return { hourId, ticks: [...xs.slice(-1799), { t, price }] };
      });

    const onMsg = (m: LiveMessage | HourLiveMessage) => {
      got = true;
      setMode("live");
      if (m.type === "prices") {
        const p = m.prices.find((x) => x.symbol === symbol);
        if (p) push(p.price, p.publishTs);
      } else if (m.type === "hour" && m.hourId === hourId) setPool({ up: m.upPrice, down: m.downPrice, secondsLeft: m.secondsLeft });
    };

    const startPolling = () => {
      if (closed || poll) return;
      setMode("polling");
      const run = async () => {
        const h = await api.hour(hourId).catch(() => null);
        if (!h || closed) return;
        if (h.price) push(h.price.value, h.price.publishTs);
        setPool({ up: h.upPrice, down: h.downPrice, secondsLeft: Math.max(0, Math.round((new Date(h.endTs).getTime() - Date.now()) / 1000)) });
      };
      void run();
      poll = setInterval(run, 2000);
    };

    let stop: () => void = () => {};
    try {
      stop = api.live({ symbols: [symbol], hour: hourId }, onMsg);
    } catch {
      startPolling();
    }
    const watchdog = setTimeout(() => !got && (stop(), startPolling()), 5000);
    return () => {
      closed = true;
      clearTimeout(watchdog);
      if (poll) clearInterval(poll);
      stop();
    };
  }, [symbol, hourId]);

  return { ticks: series.hourId === hourId ? series.ticks : [], ...pool, mode };
}

/** Trade tab (PRD V8.4): every perp market with its live price, and the wallet's perps. */
export const useEarn = (user: string | null) => useResource<EarnList>(`earn:${user ?? "-"}`, () => api.earn(user), 15_000);
export const useStocks = (user: string | null) => useResource<StockList>(`stocks:${user ?? "-"}`, () => api.stocks(user), 10_000);
export const usePerpMarkets = () => useResource<PerpMarketList>("perp-markets", () => api.perpMarkets(), 5_000);
export const usePerpTrades = (user: string | null) =>
  useResource<PerpTradeView[]>(user ? `perps:${user}` : null, () => api.perpPositions(user!), 5_000);
