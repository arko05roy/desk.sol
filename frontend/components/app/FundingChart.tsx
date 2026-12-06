"use client";

import { useState, type PointerEvent } from "react";
import { API_URL } from "@/lib/api";
import { useResource } from "@/lib/hooks";

/**
 * What the vault's short has been paid: Phoenix's hourly funding on this market over the
 * last 4 days, annualised. One brand-coloured line over a soft fill, a zero line when
 * funding dips negative, and a hover readout.
 */

type Pt = { t: number; apr: number };
const W = 720;
const H = 200;
const PAD = 8;

export function FundingChart({ symbol }: { symbol: string }) {
  const res = useResource<{ points: Pt[] }>(`funding:${symbol}`, () =>
    fetch(`${API_URL}/earn/funding/${symbol}`).then((r) => {
      if (!r.ok) throw new Error("funding");
      return r.json();
    }),
  );
  const [hover, setHover] = useState<number | null>(null);
  const pts = res.data?.points ?? [];

  const head = (
    <div className="fc-head">
      <div>
        <span className="dim">Funding APY · last 4 days</span>
        <span className="num fc-now">
          {pts.length ? pctStr(pts[hover ?? pts.length - 1]!.apr) : res.loading ? "…" : "–"}
        </span>
        <span className="dim fc-when">
          {pts.length
            ? hover !== null
              ? new Date(pts[hover]!.t * 1000).toLocaleString([], {
                  weekday: "short",
                  hour: "numeric",
                })
              : `4-day avg. ${pctStr(pts.reduce((a, p) => a + p.apr, 0) / pts.length)}`
            : "Paid hourly on Phoenix"}
        </span>
      </div>
    </div>
  );

  if (res.loading && !res.data)
    return (
      <section className="fc" aria-label="Funding history">
        {head}
        <span className="sk" style={{ height: H, borderRadius: 8 }} />
      </section>
    );
  if (pts.length < 2)
    return (
      <section className="fc" aria-label="Funding history">
        {head}
        <p className="dim fc-empty">Funding history isn&apos;t available right now.</p>
      </section>
    );

  const lo = Math.min(0, ...pts.map((p) => p.apr));
  const hi = Math.max(...pts.map((p) => p.apr)) || 0.01;
  const x = (i: number) => (i / (pts.length - 1)) * W;
  const y = (v: number) => PAD + (1 - (v - lo) / (hi - lo || 1)) * (H - PAD * 2);
  const line = pts
    .map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.apr).toFixed(1)}`)
    .join("");
  const area = `${line}L${W},${y(lo)}L0,${y(lo)}Z`;
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left) / r.width) * (pts.length - 1));
    setHover(Math.max(0, Math.min(pts.length - 1, i)));
  };

  return (
    <section className="fc" aria-label="Funding history">
      {head}
      <div className="fc-plot">
        <svg
          className="fc-svg"
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          onPointerMove={move}
          onPointerLeave={() => setHover(null)}
          role="img"
          aria-label={`Funding over the last 4 days, now ${pctStr(pts.at(-1)!.apr)} a year`}
        >
          <defs>
            <linearGradient id="fc-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--brand, #9bb06b)" stopOpacity="0.32" />
              <stop offset="100%" stopColor="var(--brand, #9bb06b)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {lo < 0 && <line className="fc-zero" x1="0" x2={W} y1={y(0)} y2={y(0)} />}
          <path d={area} fill="url(#fc-fill)" />
          <path className="fc-line" d={line} />
          {hover !== null && (
            <>
              <line className="fc-cross" x1={x(hover)} x2={x(hover)} y1="0" y2={H} />
            </>
          )}
        </svg>
        {hover !== null && (
          <span
            className="fc-dot"
            aria-hidden="true"
            style={{ left: `${(x(hover) / W) * 100}%`, top: `${(y(pts[hover]!.apr) / H) * 100}%` }}
          />
        )}
      </div>
      <div className="fc-axis dim num">
        <span>
          {new Date(pts[0]!.t * 1000).toLocaleDateString([], { month: "short", day: "numeric" })}
        </span>
        <span>Now</span>
      </div>
    </section>
  );
}

const pctStr = (r: number) => `${(r * 100).toFixed(2)}%`;
