"use client";

import { useId, useRef, useState, type PointerEvent } from "react";
import { pct, price } from "@/lib/format";
import type { Tick } from "@/lib/hooks";

/**
 * Prices seen this session, per symbol. The market list polls every 5 s and the stock page
 * streams over /live; both feed this, so a sparkline and the big chart never start blank twice.
 */
const store = new Map<string, Tick[]>();
export function recordTick(symbol: string, p: number | null, t = Date.now()) {
  if (p === null || !Number.isFinite(p)) return;
  const xs = store.get(symbol) ?? [];
  const last = xs.at(-1);
  if (last && t - last.t < 900) return;
  xs.push({ t, price: p });
  if (xs.length > 2400) xs.splice(0, xs.length - 2400);
  store.set(symbol, xs);
}
export const historyOf = (symbol: string): Tick[] => store.get(symbol) ?? [];

export function changeOf(ticks: Tick[]): number | null {
  if (ticks.length < 2) return null;
  const a = ticks[0]!.price;
  return a ? ((ticks.at(-1)!.price - a) / a) * 100 : null;
}

/** A small line for the market list. Colored by direction since the session started. */
export function Spark({ ticks }: { ticks: Tick[] }) {
  if (ticks.length < 2) return <span className="spark spark-wait" aria-hidden="true" />;
  const ys = ticks.map((k) => k.price);
  const lo = Math.min(...ys), hi = Math.max(...ys);
  const W = 96, H = 28;
  const y = (v: number) => (hi === lo ? H / 2 : H - 2 - ((v - lo) / (hi - lo)) * (H - 4));
  const d = ys.map((v, i) => `${i ? "L" : "M"}${((i / (ys.length - 1)) * W).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const up = ys.at(-1)! >= ys[0]!;
  return (
    <svg className={`spark ${up ? "up" : "down"}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

export type Level = { v: number; label: string; tone: "liq" | "refund" | "entry" };

/** The stock page's chart: area under the line, a crosshair on hover, and trade levels. */
export function StockChart({ ticks, levels = [] }: { ticks: Tick[]; levels?: Level[] }) {
  const gid = useId();
  const box = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);

  if (ticks.length < 2)
    return (
      <div className="sc">
        <div className="chart-wait">Waiting for prices…</div>
      </div>
    );

  const ys = ticks.map((k) => k.price);
  const t0 = ticks[0]!.t, t1 = ticks.at(-1)!.t;
  let lo = Math.min(...ys), hi = Math.max(...ys);
  const span0 = hi - lo || hi * 0.002;
  const shown = levels.filter((l) => Math.abs(l.v - ys.at(-1)!) < Math.max(span0 * 5, ys.at(-1)! * 0.04));
  for (const l of shown) {
    lo = Math.min(lo, l.v);
    hi = Math.max(hi, l.v);
  }
  const pad = (hi - lo || hi * 0.002) * 0.14;
  lo -= pad;
  hi += pad;
  const W = 1000, H = 400;
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W;
  const y = (v: number) => H - ((v - lo) / (hi - lo)) * H;
  const line = ticks.map((k, i) => `${i ? "L" : "M"}${x(k.t).toFixed(1)},${y(k.price).toFixed(1)}`).join("");
  const area = `${line}L${W},${H}L0,${H}Z`;
  const up = ys.at(-1)! >= ys[0]!;
  const pctY = (v: number) => `${(y(v) / H) * 100}%`;
  const h = hover !== null ? ticks[hover]! : null;

  function move(e: PointerEvent<HTMLDivElement>) {
    const r = box.current?.getBoundingClientRect();
    if (!r) return;
    const t = t0 + ((e.clientX - r.left) / r.width) * (t1 - t0);
    let best = 0;
    for (let i = 1; i < ticks.length; i++) if (Math.abs(ticks[i]!.t - t) < Math.abs(ticks[best]!.t - t)) best = i;
    setHover(best);
  }

  return (
    <div
      ref={box}
      className={`sc ${up ? "up" : "down"}`}
      onPointerMove={move}
      onPointerLeave={() => setHover(null)}
    >
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Price from ${price(ys[0]!)} to ${price(ys.at(-1)!)}`}>
        <defs>
          <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="currentColor" stopOpacity="0.22" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} className="sc-grid" x1={0} x2={W} y1={H * f} y2={H * f} />
        ))}
        <path d={area} fill={`url(#${gid})`} />
        {shown.map((l) => (
          <line key={l.label} className={`sc-lv sc-${l.tone}`} x1={0} x2={W} y1={y(l.v)} y2={y(l.v)} />
        ))}
        <path className="sc-ln" d={line} />
        {h && <line className="sc-x" x1={x(h.t)} x2={x(h.t)} y1={0} y2={H} />}
      </svg>
      <div className="chart-tags" aria-hidden="true">
        <span className="chart-tag num sc-now" style={{ top: pctY(ys.at(-1)!) }}>
          {price(ys.at(-1)!)}
        </span>
        {shown.map((l) => (
          <span key={l.label} className={`chart-tag num sc-tag-${l.tone}`} style={{ top: pctY(l.v), right: "auto", left: 12 }}>
            {l.label} {price(l.v)}
          </span>
        ))}
        {h && (
          <>
            <span className="sc-dot" style={{ left: `${(x(h.t) / W) * 100}%`, top: pctY(h.price) }} />
            <span className="sc-tip num" style={{ left: `${(x(h.t) / W) * 100}%` }}>
              {price(h.price)} · {new Date(h.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
              {ys[0] ? ` · ${pct(((h.price - ys[0]) / ys[0]) * 100, 2)}` : ""}
            </span>
          </>
        )}
      </div>
    </div>
  );
}
