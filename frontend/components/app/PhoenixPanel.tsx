"use client";

import type { PhoenixPositionView } from "@desk/sdk";
import { useEffect, useRef, useState } from "react";
import { api, errorText } from "@/lib/api";
import { price, shortAddr } from "@/lib/format";
import { coinFor, HL, usdCompact, useDayStats } from "@/lib/hl";
import { useWallet } from "@/lib/wallet";
import { Ticker } from "./moment-ui";
import { ShaderImage, type ShaderHandle } from "@/components/ShaderImage";
import { reducedMotion } from "@/components/motion";
import { Wordmark } from "@/components/Mark";

/**
 * "Import positions from": venues listed in the side rail. Phoenix opens a modal where you pick
 * whose positions to read (your connected wallet, or any pasted address) and see them, read only.
 * Protecting them goes live with mainnet routing; on devnet, cover works on desk.sol positions.
 */

const VENUES = [
  { id: "phoenix", name: "Phoenix", sub: "Stocks, commodities and crypto perps", logo: "/partners/phoenix-mark.svg", live: true },
  { id: "hyperliquid", name: "Hyperliquid", sub: "Perps on its own chain", logo: "/partners/hyperliquid.png", live: false },
  { id: "drift", name: "Drift", sub: "Solana perps", logo: "/partners/drift.svg", live: false },
  { id: "jupiter", name: "Jupiter Perps", sub: "Solana perps", logo: "/partners/jupiter.svg", live: false },
] as const;

export function PhoenixPanel() {
  const [open, setOpen] = useState(false);
  return (
    <section className="imp" aria-labelledby="imp-title">
      <div className="imp-top">
        <h2 id="imp-title" className="imp-h">Import positions</h2>
        <p className="imp-note">See a position you hold elsewhere and where it gets liquidated. Read only.</p>
      </div>
      <ul className="imp-list">
        {VENUES.map((v) => {
          const inner = (
            <>
              <span className={`imp-logo imp-logo-${v.id}`}>
                {/* eslint-disable-next-line @next/next/no-img-element -- small local logo */}
                <img src={v.logo} alt="" width={20} height={20} />
              </span>
              <span className="imp-name">
                <b>{v.name}</b>
                <span>{v.sub}</span>
              </span>
            </>
          );
          return (
            <li key={v.id}>
              {v.live ? (
                <button type="button" className="imp-row" onClick={() => setOpen(true)}>
                  {inner}
                  <span className="imp-cta">Import</span>
                </button>
              ) : (
                <div className="imp-row" aria-disabled="true">
                  {inner}
                  <span className="imp-soon">Soon</span>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <PhoenixModal open={open} onClose={() => setOpen(false)} />
    </section>
  );
}

type Phase = { k: "pick" } | { k: "loading"; addr: string } | { k: "done"; addr: string; rows: PhoenixPositionView[] } | { k: "error"; addr: string; msg: string };

function PhoenixModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const w = useWallet();
  const ref = useRef<HTMLDialogElement>(null);
  const [typed, setTyped] = useState("");
  const [phase, setPhase] = useState<Phase>({ k: "pick" });
  const wantMine = useRef(false);
  const [side, setSide] = useState<"all" | "long" | "short">("all");
  const [sel, setSel] = useState<string | null>(null);

  const shader = useRef<ShaderHandle>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
    if (!open || reducedMotion()) return;
    // Dot-matrix reveal of the brand scene each time the modal opens.
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / 1600);
      shader.current?.setProgress(1 - (1 - p) ** 3);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [open]);

  // "Connect wallet" opens the app's picker on top; once connected, read that wallet right away.
  useEffect(() => {
    const addr = w.address;
    if (!wantMine.current || !addr || !open) return;
    wantMine.current = false;
    void Promise.resolve().then(() => read(addr));
  }, [w.address, open]);

  const valid = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(typed.trim());

  async function read(addr: string) {
    setPhase({ k: "loading", addr });
    // Phoenix throttles bursts; retry quietly a couple of times before showing an error.
    for (let i = 0; ; i++) {
      try {
        const r = await api.phoenixPositions(addr);
        setPhase({ k: "done", addr, rows: r.positions });
        return;
      } catch (e) {
        const msg = errorText(e, "Couldn't read Phoenix right now.");
        if (i < 2 && /busy|requests/i.test(msg)) {
          await new Promise((r) => setTimeout(r, 2500 * (i + 1)));
          continue;
        }
        setPhase({ k: "error", addr, msg });
        return;
      }
    }
  }

  async function paste() {
    try {
      const t = (await navigator.clipboard.readText()).trim();
      if (t) setTyped(t);
    } catch {
      // Clipboard blocked: the field still takes a normal paste.
    }
  }

  // Phoenix's price when the API has it, else the same stock's live price on Hyperliquid.
  const day = useDayStats();
  const rows = (phase.k === "done" ? phase.rows : []).map((r) =>
    r.markPrice ? r : { ...r, markPrice: day?.get(coinFor(r.symbol))?.markPx ?? null },
  );
  const total = rows.reduce((t, r) => t + (r.value ?? 0), 0);
  const pnlOf = (r: PhoenixPositionView) =>
    !r.markPrice || r.value === null ? null : (r.markPrice - r.entryPrice) * (r.value / r.markPrice) * (r.side === "UP" ? 1 : -1);
  const totalPnl = rows.reduce((t, r) => t + (pnlOf(r) ?? 0), 0);
  const longs = rows.filter((r) => r.side === "UP");
  const shorts = rows.filter((r) => r.side === "DOWN");
  // Distance from the mark to liquidation, as a share of the mark. Null when unknown.
  const dist = (r: PhoenixPositionView) =>
    r.liqPrice === null || !r.markPrice ? null : (r.side === "UP" ? r.markPrice - r.liqPrice : r.liqPrice - r.markPrice) / r.markPrice;
  const moved = (r: PhoenixPositionView) =>
    !r.markPrice || !r.entryPrice ? null : ((r.markPrice - r.entryPrice) / r.entryPrice) * (r.side === "UP" ? 1 : -1);
  const shown = (side === "all" ? rows : side === "long" ? longs : shorts)
    .slice()
    .sort((a, b) => (dist(a) ?? Infinity) - (dist(b) ?? Infinity));
  const nearest = rows.map(dist).filter((d): d is number => d !== null).sort((a, b) => a - b)[0] ?? null;

  return (
    <dialog
      ref={ref}
      className="dlg pxm"
      data-wide={phase.k === "done" && rows.length > 0 ? "" : undefined}
      aria-labelledby="pxm-title"
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
    >
      <div className="pxm-in">
        <header className="pxm-ban">
          <ShaderImage ref={shader} src="/brand/chair-hills.png" mode={1} focus={[0.5, 0.84]} initial={reducedMotion() ? 1 : 0} />
          <div className="pxm-ban-in">
            <span className="pxm-lockup">
              <Wordmark />
              <span className="pxm-x-sep" aria-hidden="true">×</span>
              {/* eslint-disable-next-line @next/next/no-img-element -- small local SVG */}
              <img src="/partners/phoenix.svg" alt="Phoenix" width={96} height={16} />
            </span>
            <button type="button" className="pxm-x" onClick={onClose} aria-label="Close">
              ✕
            </button>
          </div>
        </header>

        {phase.k === "pick" || phase.k === "error" ? (
          <>
            <div className="pxm-title">
              <h2 id="pxm-title">Import your Phoenix stock positions</h2>
              <p>See every open position and the price it gets liquidated at.</p>
            </div>

            <div className="pxm-opt">
              <div className="pxm-opt-h">
                <b>Your wallet</b>
                <span>Phantom, Solflare, Backpack or any Solana wallet</span>
              </div>
              {w.address ? (
                <button type="button" className="pxm-mine" onClick={() => read(w.address!)}>
                  <span className="num">{shortAddr(w.address)}</span>
                  <span>Use this wallet →</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="abtn abtn-lg pxm-connect"
                  onClick={() => {
                    wantMine.current = true;
                    w.setPickerOpen(true);
                  }}
                >
                  Connect wallet
                </button>
              )}
            </div>

            <div className="pxm-or" aria-hidden="true">
              <span>or paste any address</span>
            </div>

            <form
              className="pxm-paste"
              onSubmit={(e) => {
                e.preventDefault();
                if (valid) void read(typed.trim());
              }}
            >
              <div className={`pxs ${typed && !valid ? "pxs-bad" : ""} ${valid ? "pxs-ok" : ""}`}>
                <svg className="pxs-ic" viewBox="0 0 20 20" aria-hidden="true">
                  <circle cx="9" cy="9" r="5.5" />
                  <path d="M13 13l4 4" />
                </svg>
                <input
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  placeholder="Paste a Solana wallet address"
                  aria-label="Wallet address"
                  aria-invalid={typed !== "" && !valid}
                  spellCheck={false}
                  autoComplete="off"
                />
                {typed ? (
                  <button type="button" className="pxs-clear" onClick={() => setTyped("")} aria-label="Clear">
                    ✕
                  </button>
                ) : (
                  <button type="button" className="pxs-paste" onClick={paste}>
                    Paste
                  </button>
                )}
                <button type="submit" className="pxs-go" disabled={!valid} aria-label="Show positions">
                  <span>Show</span>
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <path d="M4 10h11M11 5l5 5-5 5" />
                  </svg>
                </button>
              </div>
              {typed !== "" && !valid && <span className="field-err">That doesn&apos;t look like a Solana address.</span>}
            </form>

            {phase.k === "error" && (
              <p className="note note-warn" role="alert">
                {phase.msg}
              </p>
            )}
          </>
        ) : (
          <>
            <div className="pxm-title">
              <h2 id="pxm-title">
                {phase.k === "loading"
                  ? "Reading Phoenix…"
                  : rows.length === 0
                    ? "No stock positions"
                    : `${rows.length} stock ${rows.length === 1 ? "position" : "positions"}`}
              </h2>
              <p>
                <span className="num">{shortAddr(phase.addr)}</span>
                {w.address === phase.addr && " · your wallet"}
                {" · "}
                <button type="button" className="textlink" onClick={() => (setPhase({ k: "pick" }), setSide("all"))}>
                  Change wallet
                </button>
              </p>
            </div>

            {phase.k === "loading" ? (
              <ul className="pxm-list" aria-hidden="true">
                {[0, 1, 2].map((i) => (
                  <li key={i} className="pxm-row">
                    <span className="sk" style={{ height: 40, gridColumn: "1 / -1" }} />
                  </li>
                ))}
              </ul>
            ) : rows.length === 0 ? (
              <p className="pxm-empty">This wallet has no tokenized stock positions open on Phoenix. Crypto positions aren&apos;t shown.</p>
            ) : (
              <>
                <dl className="pxm-sum">
                  <div>
                    <dt>Total size</dt>
                    <dd className="num">{money(total)}</dd>
                  </div>
                  <div>
                    <dt>Long</dt>
                    <dd className="num up">{longs.length}</dd>
                  </div>
                  <div>
                    <dt>Short</dt>
                    <dd className="num down">{shorts.length}</dd>
                  </div>
                  <div>
                    <dt>Open P&amp;L</dt>
                    <dd className={`num ${totalPnl < 0 ? "down" : "up"}`}>
                      {totalPnl >= 0 ? "+" : "−"}
                      {money(Math.abs(totalPnl))}
                    </dd>
                  </div>
                </dl>
                <div className="pxm-bar">
                  <div className="seg" role="tablist" aria-label="Side">
                    {(
                      [
                        ["all", "All", rows.length],
                        ["long", "Long", longs.length],
                        ["short", "Short", shorts.length],
                      ] as const
                    ).map(([k, label, n]) => (
                      <button key={k} type="button" role="tab" aria-selected={side === k} onClick={() => setSide(k)}>
                        {label}
                        <span className="num">{n}</span>
                      </button>
                    ))}
                  </div>
                  {nearest !== null && <span className="pxm-sort">Closest to liquidation first</span>}
                </div>
                <div className="pxm-split">
                  <ul className="pxm-pick" aria-label="Positions">
                    {shown.map((p) => {
                      const k = `${p.symbol}-${p.side}`;
                      const mv = moved(p);
                      const pl = pnlOf(p);
                      return (
                        <li key={k}>
                          <button
                            type="button"
                            className="pxm-it"
                            aria-current={sel === k || (!sel && shown[0] === p) ? "true" : undefined}
                            onClick={() => setSel(k)}
                          >
                            <Ticker symbol={p.symbol} />
                            <span className="pxm-it-n">
                              <b>{p.symbol}</b>
                              <span className={p.side === "UP" ? "up" : "down"}>{p.side === "UP" ? "Long" : "Short"}</span>
                            </span>
                            <span className="pxm-it-v num">
                              {pl !== null ? (
                                <span className={pl < 0 ? "down" : "up"}>
                                  {pl >= 0 ? "+" : "−"}
                                  {money(Math.abs(pl))}
                                </span>
                              ) : (
                                "n/a"
                              )}
                              <small className={mv !== null && mv < 0 ? "down" : "up"}>
                                {mv !== null ? `${mv >= 0 ? "+" : ""}${(mv * 100).toFixed(1)}%` : ""}
                                {p.value !== null ? ` · ${money(p.value)}` : ""}
                              </small>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  {(() => {
                    const cur = shown.find((p) => `${p.symbol}-${p.side}` === sel) ?? shown[0];
                    return cur ? <Detail key={`${cur.symbol}-${cur.side}`} p={cur} dist={dist(cur)} moved={moved(cur)} /> : null;
                  })()}
                </div>
              </>
            )}
            {phase.k !== "done" || rows.length === 0 ? (
              <p className="pxm-foot">Protecting Phoenix positions turns on with mainnet routing.</p>
            ) : null}
          </>
        )}
      </div>
    </dialog>
  );
}

/* ── Detail pane: a small chart with entry and liquidation, and a protect preview ── */

async function series(symbol: string): Promise<number[]> {
  // Stocks live on Hyperliquid's xyz market, crypto on its main one. Try both.
  for (const coin of [`xyz:${coinFor(symbol)}`, symbol]) {
    try {
      const now = Date.now();
      const r = await fetch(HL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "candleSnapshot", req: { coin, interval: "1h", startTime: now - 7 * 86400_000, endTime: now } }),
      });
      if (!r.ok) continue;
      const rows = (await r.json()) as { c: string }[];
      if (rows.length > 1) return rows.map((k) => +k.c);
    } catch {}
  }
  return [];
}

function MiniChart({ p, ys, trigger, good }: { p: PhoenixPositionView; ys: number[] | null; trigger: number | null; good: boolean }) {
  if (ys === null) return <div className="pxm-chart"><span className="sk" style={{ position: "absolute", inset: 0 }} /></div>;
  if (ys.length < 2) return <div className="pxm-chart pxm-chart-none">No chart for {p.symbol}</div>;
  const W = 600, H = 180;
  const lv = [p.entryPrice, ...(p.liqPrice !== null ? [p.liqPrice] : []), ...(trigger !== null ? [trigger] : [])];
  let lo = Math.min(...ys), hi = Math.max(...ys);
  // Keep liquidation on the chart only when it's near enough to read.
  const span = hi - lo || hi * 0.01;
  for (const v of lv) if (Math.abs(v - ys.at(-1)!) < span * 3) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const pad = (hi - lo) * 0.12;
  lo -= pad;
  hi += pad;
  const y = (v: number) => H - ((v - lo) / (hi - lo)) * H;
  const d = ys.map((v, i) => `${i ? "L" : "M"}${((i / (ys.length - 1)) * W).toFixed(1)},${y(v).toFixed(1)}`).join("");
  // Coloured by how the position is doing, not by the market's week.
  const up = good;
  const inView = (v: number) => v >= lo && v <= hi;
  return (
    <div className={`pxm-chart ${up ? "up" : "down"}`}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-label={`${p.symbol}, last 7 days`} role="img">
        <path d={`${d}L${W},${H}L0,${H}Z`} className="pxm-ch-a" />
        <path d={d} className="pxm-ch-l" />
        {inView(p.entryPrice) && <line x1={0} x2={W} y1={y(p.entryPrice)} y2={y(p.entryPrice)} className="pxm-ch-e" />}
        {p.liqPrice !== null && inView(p.liqPrice) && <line x1={0} x2={W} y1={y(p.liqPrice)} y2={y(p.liqPrice)} className="pxm-ch-q" />}
        {trigger !== null && inView(trigger) && <line x1={0} x2={W} y1={y(trigger)} y2={y(trigger)} className="pxm-ch-g" />}
      </svg>
      <span className="pxm-ch-t">Last 7 days</span>
      {trigger !== null && inView(trigger) && (
        <span className="pxm-ch-tag pxm-ch-tag-g num" style={{ top: `${(y(trigger) / H) * 100}%` }}>{p.side === "UP" ? "▼" : "▲"} Pays at {price(trigger)} · against your {p.side === "UP" ? "long" : "short"}</span>
      )}
      {inView(p.entryPrice) && (
        <span className="pxm-ch-tag num" style={{ top: `${(y(p.entryPrice) / H) * 100}%` }}>Entry {price(p.entryPrice)}</span>
      )}
      {p.liqPrice !== null && inView(p.liqPrice) && (
        <span className="pxm-ch-tag pxm-ch-tag-q num" style={{ top: `${(y(p.liqPrice) / H) * 100}%` }}>Liq. {price(p.liqPrice)}</span>
      )}
    </div>
  );
}

function Detail({ p, dist, moved }: { p: PhoenixPositionView; dist: number | null; moved: number | null }) {
  const size = p.value ?? 0;
  const [cover, setCover] = useState(100);
  const [done, setDone] = useState(false);
  const [days, setDays] = useState(7);
  const [ys, setYs] = useState<number[] | null>(null);
  useEffect(() => {
    let dead = false;
    void series(p.symbol).then((v) => !dead && setYs(v));
    return () => {
      dead = true;
    };
  }, [p.symbol]);
  const can = size > 0;
  // Phoenix's liquidation price is account-wide on cross margin and can sit absurdly far away.
  // Offer it only when it's within 50%; otherwise pick how far the price has to go.
  const liqNear = p.liqPrice !== null && dist !== null && dist < 0.5;
  const [drop, setDrop] = useState<number | "liq">(liqNear ? "liq" : 20);
  const now0 = p.markPrice ?? p.entryPrice;
  const trigger =
    drop === "liq" && p.liqPrice !== null ? p.liqPrice : p.side === "UP" ? now0 * (1 - +drop / 100) : now0 * (1 + +drop / 100);
  const qty = size / now0;
  const pnl = p.markPrice ? (p.markPrice - p.entryPrice) * qty * (p.side === "UP" ? 1 : -1) : null;
  // Phoenix accounts are cross margin: losses aren't capped at this position's margin, so the
  // refund covers what you'd actually lose if the price reached the level, measured from entry.
  const loss = Math.max(0, (p.side === "UP" ? p.entryPrice - trigger : trigger - p.entryPrice) * qty);
  const refund = (loss * cover) / 100;
  // Cost = chance the price touches the level within the window, times the refund, plus a 10% spread.
  // Touch chance from the reflection principle with volatility from the last 7 days of hourly bars.
  const sigmaH = hourlyVol(ys);
  const chance = sigmaH === null ? null : touchChance(Math.abs(Math.log(trigger / now0)), sigmaH * Math.sqrt(days * 24));
  const fee = chance === null ? null : Math.max(0.0001, refund * chance * 1.1);
  return (
    <div className="pxm-det">
      <div className="pxm-det-h">
        <Ticker symbol={p.symbol} large />
        <div>
          <h3>
            {p.symbol}{" "}
            <span className={`pxm-sidepill ${p.side === "UP" ? "is-long" : "is-short"}`}>
              {p.side === "UP" ? "▲ Long" : "▼ Short"} · entry {price(p.entryPrice)}
            </span>
          </h3>
          <p className="num">
            {p.value !== null ? money(p.value) : "n/a"} position
            {pnl !== null && (
              <span className={pnl < 0 ? "down" : "up"}>
                {" · "}
                {pnl >= 0 ? "+" : "−"}
                {money(Math.abs(pnl))} ({moved !== null ? `${moved >= 0 ? "+" : ""}${(moved * 100).toFixed(2)}%` : ""})
              </span>
            )}
          </p>
        </div>
      </div>
      <MiniChart p={p} ys={ys} trigger={drop === "liq" ? null : trigger} good={moved === null || moved >= 0} />
      <dl className="pxm-det-f">
        <div><dt>Entry</dt><dd className="num">{price(p.entryPrice)}</dd></div>
        <div><dt>Now</dt><dd className="num">{p.markPrice ? price(p.markPrice) : "n/a"}</dd></div>
        <div>
          <dt>P&amp;L</dt>
          <dd className={`num ${pnl === null ? "" : pnl < 0 ? "down" : "up"}`}>
            {pnl === null ? "n/a" : `${pnl >= 0 ? "+" : "−"}${money(Math.abs(pnl))}`}
          </dd>
        </div>
        <div>
          <dt>Liquidation</dt>
          <dd className="num down">
            {p.liqPrice === null ? "None" : liqNear ? price(p.liqPrice) : "Far away"}
          </dd>
        </div>
      </dl>

      <div className="pxm-prot">
        {!can ? (
          <p className="pxm-prot-none">Phoenix didn&apos;t return a size for this position.</p>
        ) : done ? (
          <div className="pxm-ok" role="status">
            <span className="pxm-prot-k">Protection preview</span>
            <p className="pxm-prot-big">
              <b className="num">{money(refund)}</b> back if {p.symbol} touches <span className="num">{price(trigger)}</span> within {days === 1 ? "a day" : `${days} days`}
            </p>
            <button type="button" className="textlink" onClick={() => setDone(false)}>Change</button>
          </div>
        ) : (
          <>
            <div className="pxm-prot-top">
              <h4>Liquidation cover</h4>
              <span className="pxm-prev">Preview</span>
            </div>
            <div className="pxm-pay">
              <div className="pxm-pay-l">
                <span className="pxm-pay-k">You get back</span>
                <b className="num">{money(refund)}</b>
                <span className="pxm-pay-s">
                  if {p.symbol} {drop === "liq" ? "hits your liquidation price," : p.side === "UP" ? "falls to" : "rises to"} <span className="num">{price(trigger)}</span>{" "}
                  within {days === 1 ? "a day" : `${days} days`}
                </span>
              </div>
              {fee !== null && fee > 0 && (
                <div className="pxm-mult">
                  <b className="num">{Math.min(999, refund / fee).toFixed(refund / fee >= 10 ? 0 : 1)}×</b>
                  <span>what you pay</span>
                </div>
              )}
            </div>
            <div className="pxm-rows">
              <div className="pxm-r">
                <span>Pays at</span>
                <div className="pxm-chips" role="radiogroup" aria-label="Pays at">
                  {liqNear && (
                    <button type="button" role="radio" aria-checked={drop === "liq"} onClick={() => setDrop("liq")}>
                      Liq.
                    </button>
                  )}
                  {[5, 10, 20, 30].map((d) => (
                    <button key={d} type="button" role="radio" aria-checked={drop === d} onClick={() => setDrop(d)}>
                      {p.side === "UP" ? "−" : "+"}{d}%
                    </button>
                  ))}
                </div>
              </div>
              <div className="pxm-r">
                <span>Within</span>
                <div className="pxm-chips" role="radiogroup" aria-label="Window">
                  {[1, 7, 30].map((d) => (
                    <button key={d} type="button" role="radio" aria-checked={days === d} onClick={() => setDays(d)}>
                      {d === 1 ? "1 day" : `${d} days`}
                    </button>
                  ))}
                </div>
              </div>
              <div className="pxm-r">
                <span>Refund</span>
                <div className="pxm-slide">
                  <input
                    type="range"
                    min={10}
                    max={100}
                    step={5}
                    value={cover}
                    onChange={(e) => setCover(+e.target.value)}
                    aria-label="Refund, share of the loss"
                    aria-valuetext={`${cover}% of the loss`}
                    style={{ "--v": `${((cover - 10) / 90) * 100}%` } as React.CSSProperties}
                  />
                  <output className="num">{cover}%</output>
                </div>
              </div>
            </div>
            <p className="pxm-why num">
              Covers {cover}% of the {money(loss)} you&apos;d lose there
              {chance !== null && ` · ${(chance * 100).toFixed(chance < 0.01 ? 2 : 1)}% chance it happens`}
            </p>
            <button type="button" className="abtn abtn-lg pxm-protect" onClick={() => setDone(true)} disabled={fee === null}>
              {fee === null ? "Pricing…" : `Get cover for ${money(fee)}`}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** Dollars that stay readable for small positions: $0.42, $12.80, $1.2K. */
function money(n: number) {
  if (n >= 10_000) return usdCompact(n);
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 3 : 2 }).format(n);
}

/** Hourly log-return volatility from a price series. */
function hourlyVol(ys: number[] | null): number | null {
  if (!ys || ys.length < 10) return null;
  const r = ys.slice(1).map((v, i) => Math.log(v / ys[i]!));
  const m = r.reduce((a, b) => a + b, 0) / r.length;
  const v = r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1);
  return Math.max(Math.sqrt(v), 1e-4);
}

/** Chance a driftless random walk touches a level `d` (log distance) away: 2·(1 − Φ(d / s)). */
function touchChance(d: number, s: number): number {
  const z = d / s;
  // Abramowitz–Stegun erf approximation.
  const t = 1 / (1 + 0.3275911 * (z / Math.SQRT2));
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-(z * z) / 2);
  return Math.min(1, Math.max(0, 1 - erf));
}
