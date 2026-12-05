"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { pct, price } from "@/lib/format";

/**
 * How the stock reacts to earnings. Two views of real data:
 *  - Price: ~2 years of daily closes, each past report's gap (close before → next open) drawn
 *    where it happened, and the expected move projected forward as a band to the coming report.
 *  - Reactions: one bar per report, ± expected move shaded.
 * Up/down use the app's rise/fall pair; direction is also carried by position and the sign of
 * every label (the pair alone isn't CVD-safe). Hover/arrow keys give the exact numbers, and
 * "Show as table" has all of them without hovering.
 */

export type Bar = { d: string; c: number; o: number };
export type Reaction = { date: string; from: number; to: number; timing?: string };

export function parseReactions(evidence: unknown): Reaction[] {
  const rx = (evidence as { reactions?: unknown } | null)?.reactions;
  if (!Array.isArray(rx)) return [];
  return rx
    .filter((r): r is Reaction => typeof r?.date === "string" && typeof r?.from === "number" && typeof r?.to === "number" && r.from > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
}

const DAY = 86_400_000;
const ms = (d: string) => Date.parse(`${d}T12:00:00Z`);
const move = (r: Reaction) => ((r.to - r.from) / r.from) * 100;
const fmtDay = (t: number) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const fmtMonth = (t: number) => new Date(t).toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.round(e!.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

function niceTicks(lo: number, hi: number, n = 4) {
  const raw = (hi - lo) / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(v);
  return out;
}

type Props = {
  ticker: string;
  bars: Bar[] | null;
  reactions: Reaction[];
  expectedBps: number | null;
  eventTs: string;
  nowPrice: number | null;
  loading: boolean;
  /** Current time, rounded by the caller (keeps render pure). */
  now: number;
};

export function EarningsChart(p: Props) {
  const [view, setView] = useState<"price" | "bars">("price");
  const moves = p.reactions.map(move);
  const ups = moves.filter((m) => m > 0).length;
  const avg = moves.length ? moves.reduce((s, m) => s + Math.abs(m), 0) / moves.length : null;
  const bigI = moves.length ? moves.reduce((bi, m, i) => (Math.abs(m) > Math.abs(moves[bi]!) ? i : bi), 0) : -1;
  const canPrice = !!p.bars && p.bars.length > 20;
  const shown = canPrice || p.loading ? view : "bars";

  return (
    <section className="ec" aria-labelledby="ec-title">
      <div className="ec-head">
        <div>
          <h2 id="ec-title">How {p.ticker} trades around earnings</h2>
          {moves.length > 0 && (
            <dl className="ec-stats">
              <div>
                <dt>Average move</dt>
                <dd className="num">±{avg!.toFixed(1)}%</dd>
              </div>
              <div>
                <dt>Moved up</dt>
                <dd className="num">
                  {ups} of {moves.length}
                </dd>
              </div>
              <div>
                <dt>Largest</dt>
                <dd className="num">
                  {pct(moves[bigI]!)} <span className="dim">· {fmtMonth(ms(p.reactions[bigI]!.date))}</span>
                </dd>
              </div>
              {p.expectedBps !== null && (
                <div>
                  <dt>Expected this time</dt>
                  <dd className="num">±{(p.expectedBps / 100).toFixed(1)}%</dd>
                </div>
              )}
            </dl>
          )}
        </div>
        <div className="seg" role="tablist" aria-label="Chart view">
          <button type="button" role="tab" aria-selected={shown === "price"} disabled={!canPrice && !p.loading} onClick={() => setView("price")}>
            Price
          </button>
          <button type="button" role="tab" aria-selected={shown === "bars"} onClick={() => setView("bars")}>
            Reactions
          </button>
        </div>
      </div>

      {shown === "price" ? (
        p.loading && !canPrice ? (
          <div className="ec-plot">
            <span className="sk" style={{ position: "absolute", inset: 0, borderRadius: 10 }} />
          </div>
        ) : (
          <PriceView {...p} bars={p.bars!} />
        )
      ) : (
        <BarsView reactions={p.reactions} expectedBps={p.expectedBps} />
      )}

      {p.reactions.length > 0 && (
        <details className="details ec-table">
          <summary>Show as table</summary>
          <table className="tbl" style={{ minWidth: 0 }}>
            <thead>
              <tr>
                <th scope="col">Report</th>
                <th scope="col" className="r">Close before</th>
                <th scope="col" className="r">Next open</th>
                <th scope="col" className="r">Move</th>
              </tr>
            </thead>
            <tbody>
              {[...p.reactions].reverse().map((r) => (
                <tr key={r.date} style={{ cursor: "default" }}>
                  <td className="num">{fmtDay(ms(r.date))}</td>
                  <td className="r num">{price(r.from)}</td>
                  <td className="r num">{price(r.to)}</td>
                  <td className={`r num ${move(r) >= 0 ? "up" : "down"}`}>{pct(move(r))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  );
}

/* ── Price view ─────────────────────────────────────────── */

function PriceView({ ticker, bars, reactions, expectedBps, eventTs, nowPrice, now }: Props & { bars: Bar[] }) {
  const [wrap, W] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = 340, padT = 34, padB = 26, padL = 4, padR = 64;
  const narrow = W < 560;

  const g = useMemo(() => {
    if (!W) return null;
    const pts = bars.map((b) => ({ t: ms(b.d), v: b.c, o: b.o, d: b.d }));
    const last = pts.at(-1)!;
    const lastV = nowPrice ?? last.v;
    const ev = Date.parse(eventTs);
    const em = expectedBps ? expectedBps / 10_000 : 0;
    const t0 = pts[0]!.t;
    const t1 = Math.max(ev, last.t) + 9 * DAY;
    // Each report's gap: BMO gaps on the report day, otherwise on the next session.
    const gaps = reactions.flatMap((r) => {
      const i = pts.findIndex((x) => (r.timing === "BMO" ? x.d >= r.date : x.d > r.date));
      return i > 0 ? [{ r, t: pts[i]!.t, m: move(r) }] : [];
    });
    let lo = Math.min(...pts.map((x) => x.v), ...gaps.map((x) => Math.min(x.r.from, x.r.to)), lastV * (1 - em));
    let hi = Math.max(...pts.map((x) => x.v), ...gaps.map((x) => Math.max(x.r.from, x.r.to)), lastV * (1 + em));
    const pad = (hi - lo) * 0.06;
    lo -= pad;
    hi += pad;
    const x = (t: number) => padL + ((t - t0) / (t1 - t0)) * (W - padL - padR);
    const y = (v: number) => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);
    const line = pts.map((q, i) => `${i ? "L" : "M"}${x(q.t).toFixed(1)},${y(q.v).toFixed(1)}`).join("") + (nowPrice ? `L${x(now).toFixed(1)},${y(nowPrice).toFixed(1)}` : "");
    const area = `${line}L${x(nowPrice ? now : last.t).toFixed(1)},${H - padB}L${x(t0).toFixed(1)},${H - padB}Z`;
    const months: number[] = [];
    const m = new Date(t0);
    m.setUTCDate(1);
    m.setUTCMonth(m.getUTCMonth() + 1);
    for (; m.getTime() < t1; m.setUTCMonth(m.getUTCMonth() + 1)) if (m.getUTCMonth() % (narrow ? 6 : 3) === 0) months.push(m.getTime());
    const startX = x(nowPrice ? now : last.t);
    return { pts, lastV, ev, em, gaps, x, y, line, area, months, ticks: niceTicks(lo, hi), startX, t1 };
  }, [W, bars, reactions, expectedBps, eventTs, nowPrice, narrow, now]);

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!g) return;
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    let best = 0;
    for (let i = 0; i < g.pts.length; i++) if (Math.abs(g.x(g.pts[i]!.t) - px) < Math.abs(g.x(g.pts[best]!.t) - px)) best = i;
    setHover(best);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!g) return;
    const n = g.pts.length;
    const step = e.shiftKey ? 20 : 1;
    if (e.key === "ArrowLeft") setHover((h) => Math.max(0, (h ?? n - 1) - step));
    else if (e.key === "ArrowRight") setHover((h) => Math.min(n - 1, (h ?? n - 1) + step));
    else if (e.key === "Escape") setHover(null);
    else return;
    e.preventDefault();
  };

  const hp = g && hover !== null ? g.pts[hover]! : null;
  const hg = hp && g ? g.gaps.find((x) => x.t === hp.t) : null;

  return (
    <div
      ref={wrap}
      className="ec-plot"
      tabIndex={0}
      role="img"
      aria-label={`${ticker} daily closing price over the last two years with its earnings gaps, and the expected move of ±${((expectedBps ?? 0) / 100).toFixed(1)}% before the coming report. Use the arrow keys to read values.`}
      onPointerMove={onMove}
      onPointerLeave={() => setHover(null)}
      onKeyDown={onKey}
      onBlur={() => setHover(null)}
    >
      {g && (
        <svg width={W} height={H} className="ec-svg" aria-hidden="true">
          <defs>
            <linearGradient id="ec-area" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#e7e9d6" stopOpacity="0.14" />
              <stop offset="1" stopColor="#e7e9d6" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="ec-cone" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#4f9ca6" stopOpacity="0.05" />
              <stop offset="1" stopColor="#4f9ca6" stopOpacity="0.28" />
            </linearGradient>
          </defs>
          {g.ticks.map((v) => (
            <g key={v}>
              <line className="ec-grid" x1={padL} x2={W - padR} y1={g.y(v)} y2={g.y(v)} />
              {/* Hide a price label that would collide with the ± expected-move labels. */}
              {(g.em <= 0 || (Math.abs(g.y(v) - (g.y(g.lastV * (1 + g.em)) - 12)) > 16 && Math.abs(g.y(v) - (g.y(g.lastV * (1 - g.em)) + 12)) > 16)) && (
              <text className="ec-ax" x={W - padR + 10} y={g.y(v) + 4}>
                {v >= 1000 ? `$${(v / 1000).toFixed(1)}k` : `$${v % 1 ? v.toFixed(1) : v}`}
              </text>
              )}
            </g>
          ))}
          {g.months.map((t) => (
            <text key={t} className="ec-ax" x={g.x(t)} y={H - 6} textAnchor="middle">
              {fmtMonth(t)}
            </text>
          ))}

          <path d={g.area} fill="url(#ec-area)" />
          <path d={g.line} className="ec-line" />

          {/* Expected move: a cone from today's price to the report, held through the window. */}
          {g.em > 0 && (
            <g>
              <path
                d={`M${g.startX},${g.y(g.lastV)} L${g.x(g.ev)},${g.y(g.lastV * (1 + g.em))} L${g.x(g.t1)},${g.y(g.lastV * (1 + g.em))} L${g.x(g.t1)},${g.y(g.lastV * (1 - g.em))} L${g.x(g.ev)},${g.y(g.lastV * (1 - g.em))} Z`}
                fill="url(#ec-cone)"
                className="ec-cone"
              />
              <line className="ec-event" x1={g.x(g.ev)} x2={g.x(g.ev)} y1={padT - 14} y2={H - padB} />
              <text className="ec-evlabel" x={g.x(g.ev) - 6} y={padT - 18} textAnchor="end">
                Results
              </text>
              <text className="ec-ax ec-cone-l" x={W - padR + 10} y={g.y(g.lastV * (1 + g.em)) - 8}>
                +{(g.em * 100).toFixed(1)}%
              </text>
              <text className="ec-ax ec-cone-l" x={W - padR + 10} y={g.y(g.lastV * (1 - g.em)) + 16}>
                −{(g.em * 100).toFixed(1)}%
              </text>
            </g>
          )}

          {/* Past gaps: a thick stroke from the close before to the next open, labelled with the move. */}
          {g.gaps.map(({ r, t, m }) => {
            const cx = g.x(t), y1 = g.y(r.from), y2 = g.y(r.to);
            const top = Math.min(y1, y2);
            return (
              <g key={r.date} className={hg?.t === t ? "ec-gap on" : "ec-gap"}>
                <line className="ec-gap-stem" x1={cx} x2={cx} y1={padT - 4} y2={H - padB} />
                <rect className={m >= 0 ? "ec-up" : "ec-down"} x={cx - 3} y={top} width={6} height={Math.max(3, Math.abs(y2 - y1))} rx={3} />
                {!narrow && (
                  <g transform={`translate(${cx},${padT - 12})`}>
                    <rect className="ec-chip" x={-24} y={-11} width={48} height={18} rx={5} />
                    <text className="ec-chip-t" y={2} textAnchor="middle">
                      {pct(m)}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {nowPrice && <circle className="ec-now" cx={g.startX} cy={g.y(nowPrice)} r={4} />}

          {hp && (
            <g>
              <line className="ec-cross" x1={g.x(hp.t)} x2={g.x(hp.t)} y1={padT - 4} y2={H - padB} />
              <circle className="ec-dot" cx={g.x(hp.t)} cy={g.y(hp.v)} r={4.5} />
            </g>
          )}
        </svg>
      )}
      {g && hp && (
        <div className="ec-tip" style={{ left: Math.min(Math.max(g.x(hp.t), 90), W - 150), top: 6 }}>
          <span className="ec-tip-v num">{hg ? pct(hg.m) : price(hp.v)}</span>
          <span className="ec-tip-k">{hg ? `Earnings gap, ${price(hg.r.from)} → ${price(hg.r.to)}` : "Close"}</span>
          <span className="ec-tip-k num">{fmtDay(hp.t)}</span>
        </div>
      )}
    </div>
  );
}

/* ── Reactions view ─────────────────────────────────────── */

function BarsView({ reactions, expectedBps }: { reactions: Reaction[]; expectedBps: number | null }) {
  const [wrap, W] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = 340, padT = 30, padB = 30, padR = 56;
  const moves = reactions.map(move);
  const em = expectedBps ? expectedBps / 100 : 0;
  const scale = Math.max(em, ...moves.map(Math.abs), 1) * 1.18;
  const mid = padT + (H - padT - padB) / 2, half = (H - padT - padB) / 2;
  const y = (v: number) => mid - (v / scale) * half;
  const slot = W ? (W - padR) / Math.max(1, reactions.length) : 0;
  const bw = Math.min(56, slot * 0.5);
  const hm = hover !== null ? reactions[hover] : null;

  return (
    <div ref={wrap} className="ec-plot" onPointerLeave={() => setHover(null)}>
      {W > 0 && (
        <svg width={W} height={H} className="ec-svg" role="img" aria-label={`Moves after the last ${reactions.length} reports: ${moves.map((m) => pct(m)).join(", ")}.`}>
          {em > 0 && <rect className="ec-band" x={0} y={y(em)} width={W - padR} height={y(-em) - y(em)} />}
          <line className="ec-zero" x1={0} x2={W - padR} y1={mid} y2={mid} />
          {em > 0 && (
            <>
              <text className="ec-ax" x={W - padR + 10} y={y(em) + 4}>
                +{em.toFixed(1)}%
              </text>
              <text className="ec-ax" x={W - padR + 10} y={mid + 4}>
                0%
              </text>
              <text className="ec-ax" x={W - padR + 10} y={y(-em) + 4}>
                −{em.toFixed(1)}%
              </text>
            </>
          )}
          {moves.map((v, i) => {
            const cx = slot * i + slot / 2;
            const up = v >= 0;
            const h = Math.max(2, Math.abs(y(v) - mid));
            // Rounded data end, square at the baseline.
            const r = Math.min(4, h / 2, bw / 2);
            const yTop = up ? mid - h : mid;
            const d = up
              ? `M${cx - bw / 2},${mid} V${yTop + r} Q${cx - bw / 2},${yTop} ${cx - bw / 2 + r},${yTop} H${cx + bw / 2 - r} Q${cx + bw / 2},${yTop} ${cx + bw / 2},${yTop + r} V${mid} Z`
              : `M${cx - bw / 2},${mid} V${mid + h - r} Q${cx - bw / 2},${mid + h} ${cx - bw / 2 + r},${mid + h} H${cx + bw / 2 - r} Q${cx + bw / 2},${mid + h} ${cx + bw / 2},${mid + h - r} V${mid} Z`;
            return (
              <g
                key={reactions[i]!.date}
                className={hover === i ? "ec-bar on" : "ec-bar"}
                tabIndex={0}
                onPointerEnter={() => setHover(i)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
              >
                <rect x={cx - slot / 2} y={padT} width={slot} height={H - padT - padB} fill="transparent" />
                <path d={d} className={up ? "ec-up" : "ec-down"} />
                <text className="ec-val" x={cx} y={up ? mid - h - 8 : mid + h + 16} textAnchor="middle">
                  {pct(v)}
                </text>
                <text className="ec-ax" x={cx} y={H - 8} textAnchor="middle">
                  {fmtMonth(ms(reactions[i]!.date))}
                </text>
              </g>
            );
          })}
        </svg>
      )}
      {hm && W > 0 && (
        <div className="ec-tip" style={{ left: Math.min(Math.max(slot * hover! + slot / 2, 90), W - 150), top: 6 }}>
          <span className="ec-tip-v num">{pct(move(hm))}</span>
          <span className="ec-tip-k num">
            {price(hm.from)} → {price(hm.to)}
          </span>
          <span className="ec-tip-k num">Reported {fmtDay(ms(hm.date))}</span>
        </div>
      )}
    </div>
  );
}
