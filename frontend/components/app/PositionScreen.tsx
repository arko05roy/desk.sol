"use client";

import type { HourDetail, PositionView } from "@desk/shared";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Mark } from "@/components/Mark";
import { ShaderImage, type ShaderHandle } from "@/components/ShaderImage";
import { reducedMotion } from "@/components/motion";
import { explorerTx } from "@/lib/api";
import { countdown, pct, price, signedUsd, toUsd, usd, usdBase } from "@/lib/format";
import { useHour, useHourLive, useHours, useNow, usePosition, type HourLive } from "@/lib/hooks";
import { Ticker } from "./moment-ui";
import { assetName, clock, hourRange, POSITION_STATE } from "./hour-ui";
import { HourChart } from "./HourScreen";

/** Live and result screen for an Hourly position or a refunded trade (PRD v2 §8). */
export function PositionScreen() {
  const { id } = useParams<{ id: string }>();
  const pos = usePosition(id ?? null);
  const p = pos.data;
  const hour = useHour(p?.hourId ?? null);
  const h = hour.data;
  const live = useHourLive(p && p.state !== "SETTLED" ? p.symbol : null, p && p.state !== "SETTLED" ? p.hourId : null);
  const now = useNow();

  if (pos.loading || (p && !h && hour.loading)) return <PositionSkeleton />;
  if (!p || !h)
    return (
      <div className="awrap">
        <div className="state-big" role="alert">
          <h1>We couldn&apos;t load this trade.</h1>
          <p>{pos.error ?? hour.error ?? "Check the link and try again."}</p>
          <div className="row-btns">
            <button type="button" className="abtn" onClick={pos.reload}>
              Try again
            </button>
            <Link className="abtn abtn-line" href="/app/trades">
              Your trades
            </Link>
          </div>
        </div>
      </div>
    );

  if (p.state === "FAILED")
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
            <Link className="abtn abtn-signal" href={`/app/h/${p.hourId}`}>
              Try {p.symbol} again
            </Link>
            {p.openTx && (
              <a className="abtn abtn-line" href={explorerTx(p.openTx)} target="_blank" rel="noreferrer">
                See the transaction
              </a>
            )}
          </div>
        </div>
      </div>
    );

  const [label, cls] = POSITION_STATE[p.state];
  const pending = p.state === "QUOTED" || p.state === "SIGNED";
  return (
    <div className="awrap">
      <Link href="/app/trades" className="back">
        <span aria-hidden="true">←</span> Your trades
      </Link>
      <header className="thead">
        <div>
          <h1>
            {assetName(p.symbol)} · <span className={p.side === "UP" ? "up" : "down"}>{p.side === "UP" ? "Up" : "Down"}</span>
            {p.kind === "REFUNDED" && p.leverage !== null && <span className="num dim"> · {p.leverage.toFixed(1)}×</span>}
          </h1>
          <div className="thead-meta">
            <Ticker symbol={p.symbol} />
            <span className="num">
              {p.kind === "HOURLY" ? "Hourly" : "Refunded trade"} · {hourRange(h)}
            </span>
            <span className={`pill ${cls}`}>
              <i aria-hidden="true" />
              {label}
            </span>
          </div>
        </div>
        <div className="mhead-price">
          <span className="label">{p.kind === "REFUNDED" ? "Refund if liquidated" : "You put in"}</span>
          <span className={`num v ${p.kind === "REFUNDED" ? "sig" : ""}`}>{p.kind === "REFUNDED" ? usdBase(p.tokens) : usdBase(p.amount)}</span>
        </div>
      </header>

      {pending ? <Pending p={p} now={now} /> : p.state === "SETTLED" ? <Result p={p} h={h} /> : <Live p={p} h={h} live={live} now={now} />}
    </div>
  );
}

function Pending({ p, now }: { p: PositionView; now: number }) {
  const slow = now - new Date(p.createdAt).getTime() > 90_000;
  return (
    <div className="state-big" aria-live="polite">
      <h2 style={{ fontSize: "clamp(1.5rem, 2.6vw, 2.1rem)", fontWeight: 500, letterSpacing: "-0.03em" }}>Confirming your trade on Solana.</h2>
      <p>This usually takes a few seconds. The page updates by itself.</p>
      {slow && <p className="note note-warn">Still confirming. If it doesn&apos;t land, nothing is charged.</p>}
      {p.openTx && (
        <a className="textlink" href={explorerTx(p.openTx)} target="_blank" rel="noreferrer">
          See the transaction
        </a>
      )}
    </div>
  );
}

/** Refunded trades are liquidated at the level; any price at or past it means the refund pays. */
function liquidated(p: PositionView, h: HourDetail, live: HourLive): boolean {
  if (p.kind !== "REFUNDED") return false;
  if (p.refunded) return true;
  const touch = h.touch.find((t) => t.dir === (p.side === "UP" ? "down" : "up"));
  if (touch?.resolution === "YES") return true;
  const level = p.level ?? touch?.level ?? null;
  if (level === null) return false;
  return live.ticks.some((t) => (p.side === "UP" ? t.price <= level : t.price >= level));
}

function Live({ p, h, live, now }: { p: PositionView; h: HourDetail; live: HourLive; now: number }) {
  const end = new Date(h.endTs).getTime();
  const mark = live.ticks.at(-1)?.price ?? h.price?.value ?? null;
  const vsOpen = mark !== null && h.openPrice ? ((mark - h.openPrice) / h.openPrice) * 100 : null;
  const winning = vsOpen === null ? null : p.side === "UP" ? vsOpen > 0 : vsOpen <= 0;
  const liq = liquidated(p, h, live);
  const sidePrice = p.side === "UP" ? (live.up ?? h.upPrice) : (live.down ?? h.downPrice);
  // Hourly: the pool's price for your side × your tokens, minus what you put in.
  const est = p.kind === "HOURLY" && p.tokens && sidePrice !== null ? toUsd(p.tokens) * sidePrice - toUsd(p.amount) : null;
  const left = end - now;

  return (
    <div className="tgrid">
      <div>
        {liq && (
          <div className="note note-info" role="status" style={{ marginBottom: 20 }}>
            {assetName(p.symbol)} reached your liquidation price. Liquidated, and your refund of <span className="num sig">{usdBase(p.tokens)}</span> lands at {clock(h.endTs)}.
          </div>
        )}
        <div className="big3">
          <div>
            <span className="label">{p.symbol} now</span>
            <span className="num v">{mark !== null ? price(mark) : "n/a"}</span>
            <span className="s num">{vsOpen !== null && h.openPrice ? `${pct(vsOpen, 2)} vs the open, ${price(h.openPrice)}` : "Waiting for prices"}</span>
          </div>
          {p.kind === "HOURLY" ? (
            <div>
              <span className="label">If it ends now</span>
              <span className={`num v ${winning === null ? "" : winning ? "up" : "down"}`}>
                {winning === null ? "n/a" : winning ? usdBase(p.tokens) : usd(0)}
              </span>
              <span className="s">{est !== null ? `Worth ${signedUsd(est)} at the current pool price` : "Paid when the hour ends"}</span>
            </div>
          ) : (
            <div>
              <span className="label">Liquidation price</span>
              <span className="num v">{p.liqPrice !== null ? price(p.liqPrice) : "n/a"}</span>
              <span className="s num">
                {p.liqPrice !== null && mark !== null ? `${pct(((p.liqPrice - mark) / mark) * 100, 2)} from now` : `Refund level ${p.level !== null ? price(p.level) : "n/a"}`}
              </span>
            </div>
          )}
          <div>
            <span className="label">Hour ends in</span>
            <span className="num v">{left > 0 ? countdown(left).slice(3) : "00:00"}</span>
            <span className="s num">Settles at {clock(h.endTs)}</span>
          </div>
        </div>
        <div style={{ marginTop: 24 }}>
          <HourChart
            ticks={live.ticks}
            open={h.openPrice}
            lines={[
              ...(p.kind === "REFUNDED" && p.level !== null ? [{ v: p.level, label: `Refund level ${price(p.level)}`, cls: "stop" as const }] : []),
            ]}
          />
          <div className="chart-cap">
            <span>{p.state === "CLOSING" ? "Settling now and paying out." : `Settles itself at ${clock(h.endTs)}.`}</span>
            <span>{live.mode === "live" ? "Live" : live.mode === "polling" ? "Updating every 2 s" : "Connecting…"}</span>
          </div>
        </div>
      </div>
      <Facts p={p} h={h} />
    </div>
  );
}

function Facts({ p, h }: { p: PositionView; h: HourDetail }) {
  return (
    <div className="side-col">
      <section className="block" style={{ paddingTop: 0 }} aria-labelledby="in-title">
        <h2 id="in-title">What&apos;s in the trade</h2>
        <dl className="dl">
          <div>
            <dt>Paid at open</dt>
            <dd className="num">{p.debit ? usdBase(p.debit) : usdBase(p.amount)}</dd>
          </div>
          {p.kind === "HOURLY" ? (
            <div>
              <dt>If you&apos;re right</dt>
              <dd className="num up">{p.tokens ? usdBase(p.tokens) : "…"}</dd>
            </div>
          ) : (
            <>
              <div>
                <dt>Leverage</dt>
                <dd className="num">{p.leverage !== null ? `${p.leverage.toFixed(1)}×` : "…"}</dd>
              </div>
              <div>
                <dt>Refund if liquidated</dt>
                <dd className="num sig">{p.tokens ? usdBase(p.tokens) : "…"}</dd>
              </div>
              <span className="note-line">Paid if any posted {p.symbol} price this hour reaches {p.level !== null ? price(p.level) : "the refund level"}.</span>
            </>
          )}
          <div>
            <dt>Open</dt>
            <dd className="num">{h.openPrice !== null ? price(h.openPrice) : "n/a"}</dd>
          </div>
        </dl>
      </section>
      {p.openTx && (
        <section className="block" style={{ paddingTop: 0 }} aria-labelledby="tx-title">
          <h2 id="tx-title">On Solana</h2>
          <ul className="srcs txs">
            <li>
              <span className="dim">Open</span>
              <a className="textlink" href={explorerTx(p.openTx)} target="_blank" rel="noreferrer">
                {p.openTx.slice(0, 6)}…{p.openTx.slice(-4)}
              </a>
            </li>
          </ul>
        </section>
      )}
      <details className="details">
        <summary>The rule</summary>
        <p className="rule-text">{h.ruleText}</p>
      </details>
    </div>
  );
}

/** brand.md §8 result lines: win, loss, liquidated-and-refunded. */
function resultLine(p: PositionView, h: HourDetail, nextAt: string | null): string {
  const name = assetName(p.symbol);
  const pnl = toUsd(p.pnl);
  const dir = h.result === "UP" ? "up" : h.result === "DOWN" ? "down" : null;
  const closed = dir ? `${name} closed the hour ${dir}.` : `${name}'s hour settled.`;
  const next = nextAt ? ` Next hour opens at ${clock(nextAt)}.` : "";
  if (p.kind === "REFUNDED" && p.refunded) return `${name} hit your liquidation price. Your refund of ${usdBase(p.payout)} is in your wallet.`;
  if (pnl > 0.005) return `${closed} You made ${usd(pnl)}.${next}`;
  if (p.kind === "HOURLY" && pnl < 0) return `${closed} You lost ${usd(-pnl)}, the amount you put in.`;
  if (pnl < -0.005) return `${closed} You lost ${usd(-pnl)}.`;
  return `${closed} Nothing gained, nothing lost.`;
}

function Result({ p, h }: { p: PositionView; h: HourDetail }) {
  const hours = useHours();
  const now = useNow(30_000);
  const next = hours.data
    ?.filter((x) => x.symbol === p.symbol && x.status !== "SKIPPED" && new Date(x.endTs).getTime() > now)
    .sort((a, b) => a.hourStart.localeCompare(b.hourStart))[0];
  const pnl = toUsd(p.pnl);
  const line = resultLine(p, h, next && new Date(next.hourStart).getTime() > now ? next.hourStart : null);
  const [copied, setCopied] = useState(false);
  const shader = useRef<ShaderHandle>(null);
  useEffect(() => {
    if (reducedMotion()) return;
    let raf = 0;
    const t0 = performance.now();
    const step = (tt: number) => {
      const k = Math.min(1, (tt - t0) / 1800);
      shader.current?.setProgress(1 - (1 - k) ** 3);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, []);

  const share = async () => {
    const url = `${location.origin}/app/p/${p.id}`;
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
              {p.symbol} · {p.side === "UP" ? "Up" : "Down"} · {hourRange(h)}
            </span>
          </div>
          <div>
            <p className={`num result-n ${pnl > 0.005 ? "up" : pnl < -0.005 ? "down" : ""}`}>{signedUsd(pnl)}</p>
            <p className="result-line">{line}</p>
            <p className="result-facts">
              <span>
                Put in <span className="num">{usdBase(p.debit ?? p.amount)}</span>
              </span>
              <span>
                Paid back <span className="num">{usdBase(p.payout)}</span>
              </span>
              {p.kind === "REFUNDED" && p.refunded && <span>Refund paid</span>}
            </p>
          </div>
        </section>
        <div className="row-btns">
          <button type="button" className="abtn abtn-lg" onClick={share}>
            {copied ? "Link copied" : "Share result"}
          </button>
        </div>
        {next && (
          <Link className="next-cta" href={`/app/h/${next.id}`}>
            <span>
              <span className="label">Next hour</span>
              <br />
              <b>
                {assetName(next.symbol)}, {hourRange(next)}.
              </b>
            </span>
            <span className="abtn abtn-signal">
              Take a side <span className="arr" aria-hidden="true">→</span>
            </span>
          </Link>
        )}
      </div>
      <Facts p={p} h={h} />
    </div>
  );
}

export function PositionSkeleton() {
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
      <div className="tgrid">
        <span className="sk" style={{ height: 420, borderRadius: 10 }} />
        <span className="sk" style={{ height: 300 }} />
      </div>
    </div>
  );
}
