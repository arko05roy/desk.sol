"use client";

import type { LiveMessage, MomentDetail, MomentView, TradeView } from "@desk/shared";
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

    const onMsg = (m: LiveMessage) => {
      got = true;
      setMode("live");
      if (m.type === "prices") {
        const p = m.prices.find((x) => x.symbol === symbol);
        if (p) push(p.price, p.publishTs);
      } else setTrade(m.trade);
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
