"use client";

import type { CSSProperties } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { pct, price } from "@/lib/format";
import { useHour, useHourLive, useNow, type Tick } from "@/lib/hooks";
import { brandColor, Ticker } from "./moment-ui";
import { assetName, cents, clock, hourRange, hourState, HourPill } from "./hour-ui";
import { HourSheet } from "./HourSheet";

export function HourScreen() {
  const { hourId } = useParams<{ hourId: string }>();
  const { data: h, error, loading, reload } = useHour(hourId ?? null);
  const live = useHourLive(h?.symbol ?? null, h?.id ?? null);
  const now = useNow();

  if (loading) return <HourSkeleton />;
  if (!h)
    return (
      <div className="awrap">
        <div className="state-big" role="alert">
          <h1>We couldn&apos;t load this hour.</h1>
          <p>{error ?? "Check the link and try again."}</p>
          <div className="row-btns">
            <button type="button" className="abtn" onClick={reload}>
              Try again
            </button>
            <Link className="abtn abtn-line" href="/app/hourly">
              Back to Hourly
            </Link>
          </div>
        </div>
      </div>
    );

  const last = live.ticks.at(-1);
  const px = last?.price ?? h.price?.value ?? null;
  const fresh = last ? now - last.t < 60_000 : !!h.price?.fresh;
  const vsOpen = px !== null && h.openPrice ? ((px - h.openPrice) / h.openPrice) * 100 : null;
  const up = live.up ?? h.upPrice;
  const down = live.down ?? h.downPrice;
  const s = hourState(h, now);
  const name = assetName(h.symbol);
  const downLevel = h.touch.find((t) => t.dir === "down")?.level ?? null;
  const upLevel = h.touch.find((t) => t.dir === "up")?.level ?? null;
  const ended = h.status === "RESOLVED" || now >= new Date(h.endTs).getTime();

  return (
    <div className="awrap brand-page" style={{ "--brand": brandColor(h.symbol) } as CSSProperties}>
      <Link href="/app/hourly" className="back">
        <span aria-hidden="true">←</span> Hourly
      </Link>
      <header className="mhead">
        <Ticker symbol={h.symbol} large />
        <div className="mhead-main">
          <p className="mhead-kick">
            <span>{name}</span>
            <span className="num">{h.symbol}</span>
            <span>Hourly</span>
          </p>
          <h1>
            {name}, <span className="num">{hourRange(h)}</span>.
          </h1>
          <p className="mhead-status">
            <HourPill s={s} />
            {s.why && <span>{s.why}</span>}
          </p>
        </div>
        <div className="mhead-price">
          <span className="label">{h.symbol} now</span>
          <span className="num v">{px !== null ? price(px) : "n/a"}</span>
          <span className="src">
            <i className={`live-dot${fresh ? "" : " stale"}`} aria-hidden="true" />
            {fresh ? "Phoenix mark price, live" : "Price paused"}
          </span>
        </div>
      </header>

      <div className="mgrid">
        <div>
          <div className="facts">
            <div>
              <span className="label">Open</span>
              <span className="num v">{h.openPrice !== null ? price(h.openPrice) : "n/a"}</span>
              <span className="s">Posted as the hour opened</span>
            </div>
            <div>
              <span className="label">Vs open</span>
              <span className={`num v ${vsOpen === null ? "" : vsOpen > 0 ? "up" : vsOpen < 0 ? "down" : ""}`}>{vsOpen !== null ? pct(vsOpen, 2) : "n/a"}</span>
              <span className="s">Up wins only above the open</span>
            </div>
            <div>
              <span className="label">Up · Down</span>
              <span className="num v">
                <span className="up">{cents(up)}</span> · <span className="down">{cents(down)}</span>
              </span>
              <span className="s">Per $1 back if right</span>
            </div>
            <div>
              <span className="label">{ended ? "Settled" : "Settles"}</span>
              <span className="num v">{clock(h.endTs)}</span>
              <span className="s">{h.result ? `Closed ${h.result === "UP" ? "up" : "down"}` : `Trading closes ${clock(h.cutoffTs)}`}</span>
            </div>
          </div>

          <div>
            <HourChart
              ticks={live.ticks}
              open={h.openPrice}
              lines={[
                ...(downLevel !== null ? [{ v: downLevel, label: `Up refund level ${price(downLevel)}`, cls: "stop" as const }] : []),
                ...(upLevel !== null ? [{ v: upLevel, label: `Down refund level ${price(upLevel)}`, cls: "stop" as const }] : []),
              ]}
            />
            <div className="chart-cap">
              <span>Prices seen since you opened this page. The dashed line is the hour&apos;s open.</span>
              <span>{live.mode === "live" ? "Live" : live.mode === "polling" ? "Updating every 2 s" : "Connecting…"}</span>
            </div>
          </div>

          {(h.sessionLabel || h.busyLabel) && (
            <p className="note note-info">
              {[h.busyLabel, h.sessionLabel].filter(Boolean).join(". ")}. Prices this hour come from Phoenix&apos;s mark price, bounded by the session limit shown.
            </p>
          )}

          <details className="details" open={false}>
            <summary>The rule</summary>
            <p className="rule-text">{h.ruleText}</p>
            <p className="fine2">Published before the hour opens and never changed after. Settled from posted prices, with the evidence kept on Solana.</p>
          </details>
        </div>
        <HourSheet h={h} px={px} />
      </div>
    </div>
  );
}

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

export function HourSkeleton() {
  return (
    <div className="awrap" role="status" aria-label="Loading this hour">
      <span className="back">
        <span className="sk" style={{ width: 90, height: 14 }} />
      </span>
      <div className="mhead">
        <span className="sk" style={{ width: 64, height: 64 }} />
        <div className="mhead-main">
          <span className="sk" style={{ width: 160, height: 14 }} />
          <span className="sk" style={{ width: 320, height: 44, marginTop: 10 }} />
        </div>
        <span className="sk" style={{ width: 120, height: 48 }} />
      </div>
      <div className="mgrid">
        <span className="sk" style={{ height: 480, borderRadius: 10 }} />
        <span className="sk" style={{ height: 520, borderRadius: 16 }} />
      </div>
    </div>
  );
}
