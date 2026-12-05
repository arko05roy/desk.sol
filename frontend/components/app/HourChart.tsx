"use client";

import { price } from "@/lib/format";
import type { Tick } from "@/lib/hooks";

export type ChartLine = { v: number; label: string; cls: "stop" | "ref" };

/** The hour's prices as a thin line: open dashed, other levels dotted when within reach. */
export function HourChart({ ticks, open, lines }: { ticks: Tick[]; open: number | null; lines: ChartLine[] }) {
  if (ticks.length < 2)
    return (
      <div className="chart">
        <div className="chart-wait">Waiting for prices…</div>
      </div>
    );
  const xs = ticks.map((k) => k.t), ys = ticks.map((k) => k.price);
  let lo = Math.min(...ys, ...(open ? [open] : [])), hi = Math.max(...ys, ...(open ? [open] : []));
  const span0 = hi - lo || hi * 0.002;
  // Only draw levels within a few views' reach, otherwise the price line would flatten.
  const shown = lines.filter((l) => Math.abs(l.v - (open ?? ys.at(-1)!)) < span0 * 6 + (open ?? 0) * 0.01);
  for (const l of shown) {
    lo = Math.min(lo, l.v);
    hi = Math.max(hi, l.v);
  }
  const pad = (hi - lo || hi * 0.002) * 0.12;
  lo -= pad;
  hi += pad;
  const W = 1000, H = 400;
  const x = (v: number) => ((v - xs[0]!) / Math.max(1, xs.at(-1)! - xs[0]!)) * W;
  const y = (v: number) => H - ((v - lo) / (hi - lo)) * H;
  const d = ticks.map((k, i) => `${i ? "L" : "M"}${x(k.t).toFixed(1)},${y(k.price).toFixed(1)}`).join("");
  const pctY = (v: number) => `${(y(v) / H) * 100}%`;
  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Price from ${price(ys[0]!)} to ${price(ys.at(-1)!)}`}>
        {open && <line className="ref" x1={0} x2={W} y1={y(open)} y2={y(open)} />}
        {shown.map((l) => (
          <line key={l.label} className={l.cls} x1={0} x2={W} y1={y(l.v)} y2={y(l.v)} />
        ))}
        <path className="ln" d={d} />
      </svg>
      <div className="chart-tags" aria-hidden="true">
        {open && (
          <span className="chart-tag num" style={{ top: pctY(open) }}>
            Open {price(open)}
          </span>
        )}
        {shown.map((l) => (
          <span key={l.label} className={`chart-tag num${l.cls === "stop" ? " stop-tag" : ""}`} style={{ top: pctY(l.v) }}>
            {l.label}
          </span>
        ))}
      </div>
    </div>
  );
}
