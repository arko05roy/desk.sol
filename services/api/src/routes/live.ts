/**
 * WS /live?symbols=AVGO,MU&trade=<id>&hour=<hour id>: prices every 2s for the symbols, the
 * trade's chain-reconciled state when it changes, and (v2) the hour's Up/Down prices and
 * countdown. One socket per screen.
 */
import { eq } from "@desk/db";
import type { FastifyInstance } from "fastify";
import { eventTrades, hours } from "@desk/db";
import { marketState } from "@desk/venues";
import type { Deps } from "../deps.js";
import { reconcile, tradeDetail } from "./trades.js";

const TICK_MS = 2_000;

export async function liveRoutes(app: FastifyInstance, deps: Deps) {
  app.get("/live", { websocket: true }, (socket, req) => {
    const q = req.query as { symbols?: string; trade?: string; hour?: string };
    const symbols = (q.symbols ?? "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean).slice(0, 20);
    let lastTrade = "";
    const tick = async () => {
      await deps.prices.ensureFresh();
      const prices = symbols.flatMap((s) => {
        const p = deps.prices.get(s);
        return p ? [{ symbol: s, price: Number(p.priceE8) / 1e8, publishTs: p.publishTs, fresh: p.fresh }] : [];
      });
      if (prices.length) socket.send(JSON.stringify({ type: "prices", prices }));
      if (q.trade) {
        const [t] = await deps.db.select().from(eventTrades).where(eq(eventTrades.id, q.trade));
        if (t) {
          const view = JSON.stringify({ type: "trade", trade: await tradeDetail(deps, await reconcile(deps, t).catch(() => t)) });
          if (view !== lastTrade) socket.send((lastTrade = view));
        }
      }
      if (q.hour) {
        const [h] = await deps.db.select().from(hours).where(eq(hours.id, q.hour));
        if (h) {
          const now = deps.now();
          const m = h.updownMarket ? await deps.chain.pmMarket(h.updownMarket).catch(() => null) : null;
          const st = m ? marketState(m, Math.floor(now.getTime() / 1000)) : null;
          const pooled = !!m && (st!.resolved || BigInt(m.totalLpShares.toString()) > 0n);
          const up = st && pooled ? (st.resolved ? (st.winner === "yes" ? 1 : 0) : st.price) : null;
          const secondsLeft = Math.max(0, Math.floor((h.endTs.getTime() - now.getTime()) / 1000));
          socket.send(JSON.stringify({ type: "hour", hourId: h.id, upPrice: up, downPrice: up === null ? null : 1 - up, secondsLeft }));
        }
      }
    };
    void tick().catch(() => {});
    const timer = setInterval(() => void tick().catch(() => {}), TICK_MS);
    socket.on("close", () => clearInterval(timer));
  });
}
