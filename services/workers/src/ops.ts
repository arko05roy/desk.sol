/**
 * Ops signals (PRD E4): heartbeat, keeper lag, stale prices, and alert delivery.
 * Alerts go to the log always, to Telegram when TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID are set,
 * to ALERT_WEBHOOK_URL when set, and to Sentry when SENTRY_DSN is set. The same alert key is
 * sent at most once per ALERT_REPEAT_S, so a stuck condition pages once, not every tick.
 */
import * as Sentry from "@sentry/node";
import type { Redis } from "ioredis";
import { and, lte, ne, gte } from "@desk/db";
import { moments, type Db } from "@desk/db";
import { router } from "@desk/sdk";
import { MAX_PRICE_AGE_S } from "@desk/shared";
import type { SimClient } from "@desk/venues";
import { log } from "./lib/chain.js";
import type { ChainTrade } from "./lib/kit.js";

export const HEARTBEAT_KEY = "workers:heartbeat";
export const ALERT_REPEAT_S = Number(process.env.ALERT_REPEAT_S ?? 1800);
/** A perp still open this long after window close means the keeper is behind. */
export const KEEPER_LAG_ALERT_S = 5 * 60;
/** A protection market unresolved this long after its endTs means the resolver is behind. */
export const RESOLVER_LAG_ALERT_S = 15 * 60;

const big = (_: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

export function createAlerter(redis: Pick<Redis, "set">) {
  const tg = process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID;
  const webhook = process.env.ALERT_WEBHOOK_URL;
  const env = process.env.DEPLOY_ENV ?? "local";
  return async (msg: string, data: Record<string, unknown>, key = msg): Promise<void> => {
    log("alert", msg, data);
    // NX + EX: only the first alert per key per window goes out.
    const first = await redis.set(`alert:${key}`, "1", "EX", ALERT_REPEAT_S, "NX").catch(() => "OK");
    if (first !== "OK") return;
    const text = `[desk.sol ${env}] ${msg}\n${JSON.stringify(data, big, 1).slice(0, 3000)}`;
    const sends: Promise<unknown>[] = [];
    if (tg) {
      sends.push(
        fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }),
        }),
      );
    }
    if (webhook) sends.push(fetch(webhook, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, msg, data }, big) }));
    if (process.env.SENTRY_DSN) Sentry.captureMessage(msg, { level: "error", extra: JSON.parse(JSON.stringify(data, big)) as Record<string, unknown> });
    await Promise.allSettled(sends);
  };
}

export interface Heartbeat {
  at: string;
  tickMs: number;
  failedJobs: string[];
  openTrades: number;
}

export async function heartbeat(redis: Pick<Redis, "set">, hb: Heartbeat): Promise<void> {
  await redis.set(HEARTBEAT_KEY, JSON.stringify(hb));
}

/** Trades whose perp leg should have been closed by now. Pure. */
export function keeperLag(trades: ChainTrade[], nowS: number): ChainTrade[] {
  return trades.filter(
    (t) => (t.data.state === router.TradeState.Open || t.data.state === router.TradeState.ProtectionClaimed) && nowS - Number(t.data.windowClose) > KEEPER_LAG_ALERT_S,
  );
}

/** Symbols with a moment in its trading window whose on-chain price is too old to trade. */
export async function stalePrices(db: Db, sim: Pick<SimClient, "fetchMarkets">, now: Date): Promise<{ symbol: string; ageS: number }[]> {
  const live = await db
    .select({ ticker: moments.ticker })
    .from(moments)
    .where(and(ne(moments.status, "CANCELLED"), ne(moments.status, "RESOLVED"), lte(moments.windowOpenTs, now), gte(moments.windowCloseTs, now)));
  if (!live.length) return [];
  const want = new Set(live.map((m) => m.ticker));
  const nowS = Math.floor(now.getTime() / 1000);
  return (await sim.fetchMarkets())
    .filter((m) => want.has(m.symbol) && m.overridePriceE8 === 0n)
    .map((m) => ({ symbol: m.symbol, ageS: nowS - m.relayPublishTs }))
    .filter((x) => x.ageS > MAX_PRICE_AGE_S);
}
