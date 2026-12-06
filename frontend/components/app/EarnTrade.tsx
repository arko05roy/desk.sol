"use client";

/**
 * Trade from Earn: your Earn balance is your margin. Pledged shares stay in the vault (and
 * keep earning); the vault lends the margin. Profit goes to your wallet; a loss is paid in
 * pledged shares, never more than the loan. desk_vault `margin.rs`.
 */
import type { EarnVault, MarginBuildResponse, MarginTradeView, StockRow } from "@desk/shared";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { api, errorText, explorerTx } from "@/lib/api";
import { failText } from "@/lib/fail";
import { price, signedUsd, toUsd, usd, usdBase } from "@/lib/format";
import { useResource } from "@/lib/hooks";
import { fromBase64, sendTransaction } from "@/lib/rpc";
import { useWallet } from "@/lib/wallet";
import { toast } from "./Toast";

const MAX_LEV = 10;
const LEVS = [1, 2, 5, 10] as const;
const TICKS = [25, 50, 75, 100] as const;
/** Mirrors MARGIN_LTV_BPS; the server's preview is the real check. */
const LTV = 0.85;

export function EarnTrade({ v, s, onDone }: { v: EarnVault; s: StockRow; onDone: () => void }) {
  const w = useWallet();
  const [side, setSide] = useState<"UP" | "DOWN">("UP");
  const [lev, setLev] = useState<number>(5);
  const [pct, setPct] = useState<number>(50);
  const [preview, setPreview] = useState<{ key: string; r: MarginBuildResponse } | null>(null);
  const [pErr, setPErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [fail, setFail] = useState<string | null>(null);
  const seq = useRef(0);
  const trades = useResource(w.address ? `margin:${w.address}` : null, () => api.marginTrades(w.address!), 10_000);
  const mine = (trades.data?.trades ?? []).filter((t) => t.symbol === v.symbol);

  // Rough max for the slider (fees ignored, 2% under); the server returns the exact one.
  const earnUsd = v.you ? toUsd(v.you.value) : 0;
  const approxMax = preview?.r.maxMargin ? toUsd(preview.r.maxMargin) : earnUsd * LTV * 0.98;
  const marginUsd = Math.floor(approxMax * pct) / 100;
  const margin = BigInt(Math.floor(marginUsd * 1e6));
  const valid = !!w.address && !!v.you && margin > BigInt(0);
  const key = `${side}:${lev}:${margin}:${v.you?.shares ?? ""}`;
  const r = valid && preview?.key === key ? preview.r : null;
  const req = () => ({ symbol: v.symbol, user: w.address!, side, margin: margin.toString(), leverage: lev });

  useEffect(() => {
    if (!valid) return;
    const my = ++seq.current;
    const t = setTimeout(async () => {
      try {
        const next = await api.buildMargin({ ...req(), preview: true });
        if (my === seq.current) {
          setPreview({ key, r: next });
          setPErr(null);
        }
      } catch (e) {
        if (my === seq.current) {
          setPErr(errorText(e, "Couldn't price that. Try again in a moment."));
          setPreview(null);
        }
      }
    }, 200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, valid]);

  async function sign(build: () => Promise<{ tx: string | null; reason?: string | null }>, id: string, done: (sig: string) => void) {
    setFail(null);
    setBusy(id);
    try {
      const built = await build();
      if (!built.tx) throw new Error(built.reason ?? "Not right now.");
      const signed = await w.signTransaction(fromBase64(built.tx));
      const sig = await sendTransaction(signed);
      done(sig);
      setPreview(null);
      trades.reload();
      onDone();
    } catch (e) {
      setFail(failText(e));
    } finally {
      setBusy(null);
    }
  }

  const open = () =>
    sign(
      () => api.buildMargin(req()),
      "open",
      (sig) =>
        toast({
          title: `${side === "UP" ? "Long" : "Short"} ${v.symbol} ${lev}x open`,
          body: `${usdBase(r?.margin)} margin, backed by ${usdBase(r?.pledgeValue)} of your Earn balance. It keeps earning.`,
          href: explorerTx(sig),
          link: "View transaction",
        }),
    );
  const close = (t: MarginTradeView) =>
    sign(
      () => api.closeMargin({ user: w.address!, trade: t.address }),
      t.address,
      (sig) =>
        toast({
          title: t.live ? "Trade closed" : "Settled",
          body: t.live
            ? BigInt(t.pnl) >= BigInt(0)
              ? `About ${usdBase(t.pnl)} profit to your wallet. Your shares are back in Earn.`
              : `The loss was paid from your pledged shares. The rest are back in Earn.`
            : "The liquidated trade is settled. Your remaining shares are back in Earn.",
          href: explorerTx(sig),
          link: "View transaction",
        }),
    );

  let cta: { label: string; disabled: boolean; onClick?: () => void };
  if (!w.address) cta = { label: "Connect wallet", disabled: false, onClick: () => w.setPickerOpen(true) };
  else if (!v.you) cta = { label: `Put ${s.ticker} to Earn first`, disabled: true };
  else if (busy === "open") cta = { label: "Approve in your wallet…", disabled: true };
  else if (pErr) cta = { label: "No price right now", disabled: true };
  else if (!r) cta = { label: "Getting a price…", disabled: true };
  else if (!r.tradable) cta = { label: r.reason ?? "Not right now", disabled: true };
  else cta = { label: `${side === "UP" ? "Long" : "Short"} ${v.symbol} ${lev}x`, disabled: false, onClick: open };

  return (
    <>
      <div className="sides" role="group" aria-label="Long or short">
        <button type="button" className="side side-up" aria-pressed={side === "UP"} onClick={() => setSide("UP")}>
          Long
          <small>Up from here</small>
        </button>
        <button type="button" className="side side-down" aria-pressed={side === "DOWN"} onClick={() => setSide("DOWN")}>
          Short
          <small>Down from here</small>
        </button>
      </div>

      <div className="field">
        <div className="field-row">
          <span className="label" id="et-lev">
            Leverage
          </span>
        </div>
        <div className="ev-slide" style={{ "--p": `${((lev - 1) / (MAX_LEV - 1)) * 100}%` } as CSSProperties}>
          <span className="num ev-pct">{lev}x</span>
          <input
            className="ev-range"
            type="range"
            min={1}
            max={MAX_LEV}
            step={1}
            value={lev}
            onChange={(e) => setLev(Number(e.target.value))}
            aria-labelledby="et-lev"
            aria-valuetext={`${lev} times`}
          />
          <div className="ev-ticks num">
            {LEVS.map((l) => (
              <button key={l} type="button" aria-pressed={lev === l} onClick={() => setLev(l)}>
                {l}x
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="field">
        <div className="field-row">
          <span className="label" id="et-amt">
            Margin
          </span>
          <span className="fine2 num">Earn balance {v.you ? usdBase(v.you.value) : usd(0)}</span>
        </div>
        <div className="ev-slide" style={{ "--p": `${pct}%` } as CSSProperties}>
          <span className="num ev-pct">{usd(marginUsd)}</span>
          <input
            className="ev-range"
            type="range"
            min={0}
            max={100}
            step={1}
            value={pct}
            onChange={(e) => setPct(Number(e.target.value))}
            aria-labelledby="et-amt"
            aria-valuetext={`${usd(marginUsd)} margin`}
          />
          <div className="ev-ticks num">
            {TICKS.map((t) => (
              <button key={t} type="button" aria-pressed={pct === t} onClick={() => setPct(t)}>
                {t === 100 ? "Max" : `${t}%`}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="quote" aria-live="polite">
        <div className="qrow qrow-ml">
          <span className="k">
            Position
            <span>{r ? `${usdBase(r.margin)} margin, lent by the vault` : "Margin lent by the vault"}</span>
          </span>
          <span className="num v">{r ? usdBase(r.notional) : usd(marginUsd * lev)}</span>
        </div>
        <div className="qrow">
          <span className="k">
            Liquidation price
            <span>{r?.entry ? `Entry ${price(r.entry)}` : "At today's price"}</span>
          </span>
          <span className="num v">{r?.liqPrice ? price(r.liqPrice) : "–"}</span>
        </div>
        <div className="qrow">
          <span className="k">
            Locked from Earn
            <span>Still earning funding while locked</span>
          </span>
          <span className="num v">{r ? usdBase(r.pledgeValue) : "–"}</span>
        </div>
        <div className="qrow">
          <span className="k">
            Most you can lose
            <span>Paid in Earn shares, never more</span>
          </span>
          <span className="num v down">{r ? usdBase(r.maxLoss) : "–"}</span>
        </div>
      </div>
      {(pErr || fail) && <p className="note note-warn">{fail ?? pErr}</p>}

      <button type="button" className="abtn abtn-signal abtn-lg abtn-block take" disabled={cta.disabled} onClick={cta.onClick}>
        {cta.label}
      </button>
      <p className="fine2">
        No USDC needed. The vault lends up to 85% of what you lock. Profit goes to your wallet; your shares go back to Earn when you close.
      </p>

      {mine.length > 0 && (
        <div className="et-open" aria-label="Your trades from Earn">
          <span className="label">Open from Earn</span>
          {mine.map((t) => {
            const pnl = BigInt(t.pnl);
            return (
              <div key={t.address} className="et-row">
                <div>
                  <b className={t.side === "UP" ? "up" : "down"}>
                    {t.side === "UP" ? "Long" : "Short"} {t.leverage}x
                  </b>
                  <small className="num">
                    {usdBase(t.margin)} · entry {price(t.entry)}
                    {t.liqPrice ? ` · liq ${price(t.liqPrice)}` : ""}
                  </small>
                </div>
                <span className={`num ${pnl < BigInt(0) ? "down" : "up"}`}>{t.live ? signedUsd(toUsd(t.pnl)) : "Liquidated"}</span>
                <button type="button" className="abtn" disabled={busy !== null} onClick={() => close(t)}>
                  {busy === t.address ? "…" : t.live ? "Close" : "Settle"}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
