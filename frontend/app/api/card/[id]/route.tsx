import { ImageResponse } from "next/og";
import type { MomentDetail, TradeView } from "@desk/shared";

/**
 * Shareable result card (PRD F6), 1200×630. The brand photo is cropped to the door and the
 * grass (the baked-in wordmark sits above the crop), with the result set over it.
 */
const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8787";

const money = (base: string | null) => {
  const n = Number(base ?? 0) / 1e6;
  const s = `$${Math.abs(n).toFixed(2)}`;
  return Math.abs(n) < 0.005 ? "$0.00" : n > 0 ? `+${s}` : `−${s}`;
};

export async function GET(req: Request, ctx: RouteContext<"/api/card/[id]">) {
  const { id } = await ctx.params;
  const t = (await fetch(`${API}/trades/${encodeURIComponent(id)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null)) as TradeView | null;
  if (!t || t.state !== "SETTLED") return new Response("Not settled", { status: 404 });
  const m = (await fetch(`${API}/moments/${encodeURIComponent(t.momentId)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null)) as MomentDetail | null;
  const pnl = Number(t.realizedPnl ?? 0);
  const ticker = m?.ticker ?? t.momentId.split("-")[0];
  const ev = m?.protection.find((p) => p.evidence)?.evidence as { moveBps?: number } | undefined;
  const photo = new URL("/brand/hero.png", req.url).toString();

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", position: "relative", background: "#0b0b0b", color: "#f5f6ee" }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={photo} width={2400} height={1350} style={{ position: "absolute", left: -600, top: -720 }} alt="" />
        <div style={{ position: "absolute", inset: 0, display: "flex", background: "linear-gradient(to top, rgba(8,14,6,0.92), rgba(8,14,6,0.5) 45%, rgba(8,14,6,0.1) 80%)" }} />
        <div style={{ position: "absolute", inset: 0, padding: 64, display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 30 }}>
            <span style={{ display: "flex" }}>desk.sol</span>
            <span style={{ display: "flex", opacity: 0.8 }}>
              {ticker} · {t.side === "UP" ? "Up" : "Down"}
            </span>
          </div>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <span style={{ fontSize: 150, letterSpacing: -8, lineHeight: 1, color: pnl > 0 ? "#7ff0bd" : pnl < 0 ? "#ff9c9c" : "#f5f6ee" }}>{money(t.realizedPnl)}</span>
            <span style={{ fontSize: 34, marginTop: 20, opacity: 0.9 }}>
              {typeof ev?.moveBps === "number" ? `${ticker} moved ${ev.moveBps >= 0 ? "+" : "−"}${Math.abs(ev.moveBps / 100).toFixed(1)}%. ` : ""}
              Max loss was {money(t.maxLoss).replace("+", "")}.
            </span>
          </div>
        </div>
      </div>
    ),
    { width: 1200, height: 630, headers: { "cache-control": "public, max-age=3600" } },
  );
}
