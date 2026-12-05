"use client";

import type { MomentView, TradeView } from "@desk/shared";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Mark } from "@/components/Mark";
import { ShaderImage, type ShaderHandle } from "@/components/ShaderImage";
import { reducedMotion } from "@/components/motion";
import { api, explorerTx } from "@/lib/api";
import { dateTime, pct, price, shortDate, signedUsd, span, timingText, toUsd, usd, usdBase, when, weekday } from "@/lib/format";
import { useLive, useMoment, useMoments, useNow, useResource, type Tick } from "@/lib/hooks";
import { protectionFor, shortName, Ticker } from "./moment-ui";

export function TradeScreen() {
  const { id } = useParams<{ id: string }>();
  const polled = useResource<TradeView>(id ? `trade:${id}` : null, () => api.trade(id!), 5000);
  const moment = useMoment(polled.data?.momentId ?? null);
  const live = useLive(moment.data?.ticker ?? null, moment.data?.id ?? null, id);
  const now = useNow();

  // The socket's copy is fresher than the poll when both exist.
  const t = live.trade && polled.data && live.trade.state !== polled.data.state ? live.trade : (polled.data ?? live.trade);
  const m = moment.data;

  if (polled.loading || (t && !m && moment.loading)) return <TradeSkeleton />;
  if (!t || !m)
    return (
      <div className="awrap">
        <div className="state-big" role="alert">
          <h1>We couldn&apos;t load this trade.</h1>
          <p>{polled.error ?? moment.error ?? "Check the link and try again."}</p>
          <div className="row-btns">
            <button type="button" className="abtn" onClick={polled.reload}>
              Try again
            </button>
            <Link className="abtn abtn-line" href="/app/trades">
              Your trades
            </Link>
          </div>
        </div>
      </div>
    );

  if (t.state === "FAILED_REFUNDED")
    return (
      <div className="awrap">
        <div className="state-big" role="alert">
          <span className="pill pill-bad">
            <i aria-hidden="true" />
            Didn&apos;t go through
          </span>
          <h1>That didn&apos;t go through. Nothing was charged.</h1>
          <p>The trade opens as one transaction, so when it fails nothing leaves your wallet except the network fee.</p>
          <div className="row-btns">
            <Link className="abtn abtn-go" href={`/app/m/${m.id}`}>
              Try {m.ticker} again
            </Link>
            {t.openTx && (
              <a className="abtn abtn-line" href={explorerTx(t.openTx)} target="_blank" rel="noreferrer">
                See the transaction
              </a>
            )}
          </div>
        </div>
      </div>
    );

  const short = shortName(m.name);
  const sideWord = t.side === "UP" ? "Up" : "Down";
  const settled = t.state === "SETTLED";
  const pending = t.state === "QUOTED" || t.state === "SIGNED";

  return (
    <div className="awrap">
      <Link href="/app/trades" className="back">
        <span aria-hidden="true">←</span> Your trades
      </Link>
      <header className="thead">
        <div>
          <h1>
            {short} · <span className={t.side === "UP" ? "up" : "down"}>{sideWord}</span>
          </h1>
          <div className="thead-meta">
            <Ticker symbol={m.ticker} />
            <span>
              Results {when(m.eventTs, now)} {timingText(m.timing)}
            </span>
            <StateBadge t={t} />
          </div>
        </div>
        <div className="mhead-price">
          <span className="label">Max loss</span>
          <span className="num v ml">{usdBase(t.maxLoss)}</span>
        </div>
      </header>

      <Timeline t={t} m={m} now={now} />

      {pending ? (
        <Pending t={t} now={now} />
      ) : settled ? (
        <Settled t={t} m={m} />
      ) : (
        <Live t={t} m={m} ticks={live.ticks} now={now} mode={live.mode} />
      )}
    </div>
  );
}

function StateBadge({ t }: { t: TradeView }) {
  const map: Record<TradeView["state"], [string, string]> = {
    QUOTED: ["Confirming", "pill-wait"],
    SIGNED: ["Confirming", "pill-wait"],
    OPEN: ["Open", "pill-open"],
    LIVE: ["Live", "pill-live"],
    CLOSING: ["Settling", "pill-wait"],
    SETTLED: ["Settled", "pill-wait"],
    FAILED_REFUNDED: ["Didn't go through", "pill-bad"],
  };
  const [label, cls] = map[t.state];
  return (
    <span className={`pill ${cls}`}>
      <i aria-hidden="true" />
      {label}
    </span>
  );
}

function Timeline({ t, m, now }: { t: TradeView; m: MomentView; now: number }) {
  const opened = new Date(t.createdAt).getTime();
  const ev = new Date(m.eventTs).getTime();
  const close = new Date(m.windowCloseTs).getTime();
  const steps = [
    { label: "Opened", at: t.createdAt, from: opened, to: ev },
    { label: "Results", at: m.eventTs, from: ev, to: close },
    { label: "Closes itself", at: m.windowCloseTs, from: close, to: close + 120_000 },
    { label: "Settled", at: t.settledAt, from: Infinity, to: Infinity },
  ];
  const settled = t.state === "SETTLED";
  const idx = settled ? 4 : t.state === "CLOSING" ? 2 : now >= ev ? 1 : 0;
  return (
    <ol className="tl" aria-label="Trade timeline">
      {steps.map((s, i) => {
        const st = i < idx ? "done" : i === idx ? "now" : "next";
        const p = st === "now" && Number.isFinite(s.to) ? Math.min(100, Math.max(4, ((now - s.from) / (s.to - s.from)) * 100)) : 0;
        return (
          <li key={s.label} data-s={i === 3 && settled ? "done" : st} style={{ ["--p" as string]: `${p}%` }} aria-current={st === "now" ? "step" : undefined}>
            <b>
              {st === "now" && <i className="live-dot" aria-hidden="true" />}
              {s.label}
            </b>
            <span className="num">{s.at ? dateTime(s.at) : i === 3 ? "After the close" : ""}</span>
          </li>
        );
      })}
    </ol>
  );
}

function Pending({ t, now }: { t: TradeView; now: number }) {
  const slow = now - new Date(t.createdAt).getTime() > 90_000;
  return (
    <div className="state-big" aria-live="polite">
      <h2 style={{ fontSize: "clamp(1.5rem, 2.6vw, 2.1rem)", fontWeight: 500, letterSpacing: "-0.03em" }}>Confirming your trade on Solana.</h2>
      <p>This usually takes a few seconds. The page updates by itself.</p>
      {slow && <p className="note note-warn">Still confirming. If it doesn&apos;t land, nothing is charged.</p>}
      {t.openTx && (
        <a className="textlink" href={explorerTx(t.openTx)} target="_blank" rel="noreferrer">
          See the transaction
        </a>
      )}
    </div>
  );
}

/** Live estimate: perp P&L at the live price minus what the protection and fees cost. */
function estimate(t: TradeView, mark: number | null) {
  if (!t.entryPrice || mark === null) return null;
  const dir = t.side === "UP" ? 1 : -1;
  const margin = toUsd(t.margin);
  const perp = Math.max(-margin, dir * ((mark - t.entryPrice) / t.entryPrice) * toUsd(t.notional));
  const spent = toUsd(t.debit ?? String(BigInt(t.margin) + BigInt(t.premium))) - margin;
  return perp - spent;
}

function Live({ t, m, ticks, now, mode }: { t: TradeView; m: MomentView; ticks: Tick[]; now: number; mode: string }) {
  const last = ticks.at(-1);
  const mark = last?.price ?? m.price?.value ?? null;
  const est = estimate(t, mark);
  const prot = protectionFor(m, t.side);
  const close = new Date(m.windowCloseTs).getTime();
  const change = t.entryPrice && mark ? ((mark - t.entryPrice) / t.entryPrice) * 100 : null;
  const stop = t.entryPrice ? t.entryPrice * (1 - (t.side === "UP" ? 1 : -1) * (toUsd(t.margin) / toUsd(t.notional))) : null;
  return (
    <div className="tgrid">
      <div>
        <div className="big3">
          <div>
            <span className="label">{m.ticker} now</span>
            <span className="num v">{mark !== null ? price(mark) : "n/a"}</span>
            <span className="s num">{change !== null ? `${pct(change, 2)} since you entered at ${price(t.entryPrice!)}` : "Entry price loading"}</span>
          </div>
          <div>
            <span className="label">Now, estimated</span>
            <span className={`num v ${est === null ? "" : est >= 0 ? "up" : "down"}`}>{est !== null ? signedUsd(est) : "n/a"}</span>
            <span className="s">Protection counts once it resolves</span>
          </div>
          <div>
            <span className="label">Max loss</span>
            <span className="num v ml">{usdBase(t.maxLoss)}</span>
            <span className="s">Fixed when you signed</span>
          </div>
        </div>
        <div style={{ marginTop: 24 }}>
          <PriceChart ticks={ticks} entry={t.entryPrice} stop={stop} />
          <div className="chart-cap">
            <span>
              {t.state === "CLOSING" ? "Closing now and paying out." : `Closes itself in ${span(close - now)}, at ${dateTime(m.windowCloseTs)}.`}
            </span>
            <span>{mode === "live" ? "Live" : mode === "polling" ? "Updating every 2 s" : "Connecting…"}</span>
          </div>
        </div>
      </div>
      <TradeFacts t={t} m={m} protThreshold={prot?.thresholdBps ?? null} />
    </div>
  );
}

function TradeFacts({ t, m, protThreshold }: { t: TradeView; m: MomentView; protThreshold: number | null }) {
  const txs = [
    ["Open", t.openTx],
    ["Close", t.closeTx],
    ["Protection payout", t.claimTx],
  ].filter(([, s]) => s) as [string, string][];
  return (
    <div className="side-col">
      <section className="block" style={{ paddingTop: 0 }} aria-labelledby="in-title">
        <h2 id="in-title">What&apos;s in the trade</h2>
        <dl className="dl">
          <div>
            <dt>Paid at open</dt>
            <dd className="num">{t.debit ? usdBase(t.debit) : "…"}</dd>
          </div>
          <div>
            <dt>Position size</dt>
            <dd className="num">{usdBase(t.notional)}</dd>
          </div>
          <div>
            <dt>Protection pays</dt>
            <dd className="num">{t.yesTokens ? `up to ${usdBase(t.yesTokens)}` : "…"}</dd>
          </div>
          <span className="note-line">
            If {m.ticker} ends the window {protThreshold ? `${(protThreshold / 100).toFixed(2)}% or more` : "far"} {t.side === "UP" ? "below" : "above"} where it started.
          </span>
        </dl>
      </section>
      {txs.length > 0 && (
        <section className="block" style={{ paddingTop: 0 }} aria-labelledby="tx-title">
          <h2 id="tx-title">On Solana</h2>
          <ul className="srcs txs">
            {txs.map(([k, s]) => (
              <li key={k}>
                <span className="dim">{k}</span>
                <a className="textlink" href={explorerTx(s)} target="_blank" rel="noreferrer">
                  {s.slice(0, 6)}…{s.slice(-4)}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
      <details className="details">
        <summary>The rule</summary>
        <p className="rule-text">{m.ruleText}</p>
      </details>
    </div>
  );
}

/** Thin line of the prices seen on this screen, entry dashed, the stop dotted. */
function PriceChart({ ticks, entry, stop }: { ticks: Tick[]; entry: number | null; stop: number | null }) {
  if (ticks.length < 2)
    return (
      <div className="chart">
        <div className="chart-wait">Waiting for prices…</div>
      </div>
    );
  const xs = ticks.map((k) => k.t), ys = ticks.map((k) => k.price);
  let lo = Math.min(...ys, ...(entry ? [entry] : [])), hi = Math.max(...ys, ...(entry ? [entry] : []));
  // Show the stop only if it's within reach of the view; otherwise the line would flatten.
  const showStop = stop !== null && Math.abs(stop - (entry ?? stop)) < (hi - lo) * 6 + (entry ?? 0) * 0.02;
  if (showStop) {
    lo = Math.min(lo, stop!);
    hi = Math.max(hi, stop!);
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
        {entry && <line className="ref" x1={0} x2={W} y1={y(entry)} y2={y(entry)} />}
        {showStop && <line className="stop" x1={0} x2={W} y1={y(stop!)} y2={y(stop!)} />}
        <path className="ln" d={d} />
      </svg>
      <div className="chart-tags" aria-hidden="true">
        {entry && (
          <span className="chart-tag num" style={{ top: pctY(entry) }}>
            Entry {price(entry)}
          </span>
        )}
        {showStop && (
          <span className="chart-tag num stop-tag" style={{ top: pctY(stop!) }}>
            Max loss near {price(stop!)}
          </span>
        )}
      </div>
    </div>
  );
}

function Settled({ t, m }: { t: TradeView; m: MomentView }) {
  const all = useMoments();
  const now = useNow(60_000);
  const pnl = toUsd(t.realizedPnl);
  const maxLoss = toUsd(t.maxLoss);
  const short = shortName(m.name);
  const ev = m.protection.find((p) => p.evidence)?.evidence as { moveBps?: number } | undefined;
  const prot = protectionFor(m, t.side);
  const paid = prot?.resolution === "YES";
  const win = pnl > 0;
  const atMax = pnl < 0 && -pnl >= maxLoss * 0.995;
  const line = win
    ? `${short} settled. You made ${usd(pnl)}.`
    : atMax
      ? `You lost ${usd(-pnl)}, exactly what you set.`
      : pnl < 0
        ? `You lost ${usd(-pnl)}. Your max loss was ${usd(maxLoss)}.`
        : `${short} settled flat. Nothing gained, nothing lost.`;
  const next = all.data?.find((x) => x.id !== m.id && x.ticker !== m.ticker && (x.status === "UPCOMING" || x.status === "OPEN") && x.dateConfirmed);
  const [copied, setCopied] = useState(false);

  const shader = useRef<ShaderHandle>(null);
  useEffect(() => {
    if (reducedMotion()) return;
    let raf = 0;
    const t0 = performance.now();
    const step = (tt: number) => {
      const p = Math.min(1, (tt - t0) / 1800);
      shader.current?.setProgress(1 - (1 - p) ** 3);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, []);

  const share = async () => {
    const url = `${location.origin}/app/t/${t.id}`;
    if (navigator.share) await navigator.share({ title: "desk.sol", text: line, url }).catch(() => {});
    else
      await navigator.clipboard.writeText(url).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      });
  };

  return (
    <div className="tgrid">
      <div style={{ display: "grid", gap: 20 }}>
        <section className="result" aria-label="Result">
          <ShaderImage ref={shader} src="/brand/hero.png" mode={1} focus={[0.5, 0.8]} minTop={0.54} initial={reducedMotion() ? 1 : 0} />
          <div className="result-top">
            <span className="result-mark">
              <Mark size={18} /> desk.sol
            </span>
            <span className="label" style={{ color: "rgb(245 246 238 / 0.8)" }}>
              {m.ticker} · {t.side === "UP" ? "Up" : "Down"} · {shortDate(m.eventTs)}
            </span>
          </div>
          <div>
            <p className={`num result-n ${win ? "up" : pnl < 0 ? "down" : ""}`}>{signedUsd(pnl)}</p>
            <p className="result-line">{line}</p>
            <p className="result-facts">
              {typeof ev?.moveBps === "number" && (
                <span>
                  {m.ticker} moved <span className="num">{pct(ev.moveBps / 100)}</span> over the window
                </span>
              )}
              <span>
                Max loss <span className="num">{usd(maxLoss)}</span>
              </span>
              {paid && <span>Protection paid out</span>}
            </p>
          </div>
        </section>
        <div className="row-btns">
          <button type="button" className="abtn abtn-lg" onClick={share}>
            {copied ? "Link copied" : "Share result"}
          </button>
          <a className="abtn abtn-line abtn-lg" href={`/api/card/${t.id}`} download={`desk-${m.ticker}.png`}>
            Save image
          </a>
        </div>
        {next && (
          <Link className="next-cta" href={`/app/m/${next.id}`}>
            <span>
              <span className="label">Next</span>
              <br />
              <b>
                {shortName(next.name)} reports {new Date(next.eventTs).getTime() - now < 6 * 86_400_000 ? weekday(next.eventTs) : shortDate(next.eventTs)}.
              </b>
            </span>
            <span className="abtn abtn-go">
              Take a side <span className="arr" aria-hidden="true">→</span>
            </span>
          </Link>
        )}
      </div>
      <TradeFacts t={t} m={m} protThreshold={prot?.thresholdBps ?? null} />
    </div>
  );
}

export function TradeSkeleton() {
  return (
    <div className="awrap" role="status" aria-label="Loading this trade">
      <span className="back">
        <span className="sk" style={{ width: 90, height: 14 }} />
      </span>
      <div className="thead">
        <div>
          <span className="sk" style={{ width: 300, height: 44 }} />
          <span className="sk" style={{ width: 240, height: 16, marginTop: 12 }} />
        </div>
        <span className="sk" style={{ width: 120, height: 40 }} />
      </div>
      <span className="sk" style={{ height: 64 }} />
      <div className="tgrid">
        <span className="sk" style={{ height: 420, borderRadius: 10 }} />
        <span className="sk" style={{ height: 300 }} />
      </div>
    </div>
  );
}
