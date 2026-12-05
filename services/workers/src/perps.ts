/**
 * perp-liquidator (PRD V8.3): plain perps the user opened from the Trade tab. Only positions
 * recorded in `perp_trades` are touched (never router-owned legs, which the router liquidates
 * through `liquidate_event_trade`). Checked with the sim's own math first, so we only send
 * transactions the sim will accept. A position that vanished (the user closed it) is synced.
 */
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { and, eq, inArray, perpTrades } from "@desk/db";
import { simMath } from "@desk/venues";
import { log } from "./lib/chain.js";
import { fromWeb3, send } from "./lib/kit.js";
import type { Ctx } from "./settlement.js";

/** Payout of a settled sim position, from its PositionClosed event. */
async function closedPayout(ctx: Ctx, sig: string): Promise<{ payout: bigint; liquidated: boolean } | null> {
  for (let i = 0; i < 10; i++) {
    const tx = await ctx.sim.connection.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
    if (tx) {
      const ev = ctx.sim.decodePositionClosed(tx)[0];
      return ev ? { payout: ev.payout, liquidated: ev.liquidated } : null;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}

export async function perpLiquidator(ctx: Ctx): Promise<number> {
  const live = await ctx.db.select().from(perpTrades).where(inArray(perpTrades.state, ["SIGNED", "LIVE"]));
  if (!live.length) return 0;
  const markets = new Map((await ctx.sim.fetchMarkets()).map((m) => [m.symbol, m]));
  const mint = new PublicKey(ctx.mint);
  let n = 0;
  for (const t of live) {
    try {
      const pos = await ctx.sim.fetchPosition(new PublicKey(t.position));
      if (!pos) {
        // SIGNED and never landed (a minute on) → FAILED; LIVE and gone → closed by its owner.
        const old = Date.now() - t.createdAt.getTime() > 120_000;
        if (t.state === "SIGNED" && old) await ctx.db.update(perpTrades).set({ state: "FAILED" }).where(eq(perpTrades.id, t.id));
        if (t.state === "LIVE") await ctx.db.update(perpTrades).set({ state: "CLOSED", closedAt: new Date() }).where(and(eq(perpTrades.id, t.id), eq(perpTrades.state, "LIVE")));
        continue;
      }
      if (t.state === "SIGNED") {
        await ctx.db.update(perpTrades).set({ state: "LIVE", entryPriceE8: pos.entryPriceE8, notional: pos.notional }).where(eq(perpTrades.id, t.id));
      }
      const sm = markets.get(t.symbol);
      if (!sm) continue;
      const mark = sm.overridePriceE8 > 0n ? sm.overridePriceE8 : sm.relayPriceE8;
      if (mark <= 0n) continue;
      const pnl = simMath.pnl(pos.side, pos.notional, pos.entryPriceE8, mark);
      if (!simMath.isLiquidatable(pos.margin, pos.notional, BigInt(sm.mmBps), pnl)) continue;
      const ix = await ctx.sim.settle({
        kind: "liquidate",
        signer: new PublicKey(ctx.keeper.address),
        position: new PublicKey(t.position),
        owner: pos.owner,
        market: pos.market,
        mint,
        ownerToken: getAssociatedTokenAddressSync(mint, pos.owner, true),
      });
      const sig = await send([fromWeb3(ix, [ctx.keeper])], ctx.keeper);
      const r = await closedPayout(ctx, sig);
      await ctx.db
        .update(perpTrades)
        .set({ state: "LIQUIDATED", closeTx: sig, payout: r?.payout ?? 0n, pnl: (r?.payout ?? 0n) - t.margin, closedAt: new Date() })
        .where(eq(perpTrades.id, t.id));
      log("perp-liquidator", "liquidated", { id: t.id, symbol: t.symbol, mark: mark.toString(), tx: sig });
      n++;
    } catch (e) {
      log("perp-liquidator", "failed", { id: t.id, error: (e as Error).message.slice(0, 300) });
    }
  }
  return n;
}
