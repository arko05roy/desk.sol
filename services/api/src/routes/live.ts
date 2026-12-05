/**
 * WS /live?symbols=AVGO,MU&trade=<id>: prices every 2s for the symbols, and the trade's
 * chain-reconciled state when it changes. One socket per screen.
 */
import { eq } from "@desk/db";
import type { FastifyInstance } from "fastify";
import { eventTrades } from "@desk/db";
import type { Deps } from "../deps.js";
import { reconcile, tradeDetail } from "./trades.js";

const TICK_MS = 2_000;

export async function liveRoutes(app: FastifyInstance, deps: Deps) {
  app.get("/live", { websocket: true }, (socket, req) => {
    const q = req.query as { symbols?: string; trade?: string };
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
    };
    void tick().catch(() => {});
    const timer = setInterval(() => void tick().catch(() => {}), TICK_MS);
    socket.on("close", () => clearInterval(timer));
  });
}
