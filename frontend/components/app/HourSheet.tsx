"use client";

import { HOUR_DEFAULTS, type HourDetail, type HourlyQuote, type RefundedQuote, type RefundedRefusal, type Side } from "@desk/shared";
import { DeskApiError } from "@desk/sdk";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api, errorText } from "@/lib/api";
import { failText } from "@/lib/fail";
import { pct, price, toUsd, usd, usdBase, usdShort } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import { fromBase64, sendTransaction } from "@/lib/rpc";
import { useWallet } from "@/lib/wallet";
import { ATTEST, Glass } from "./TradeSheet";
import { assetName, cents, clock, localReason } from "./hour-ui";

type Tab = "hourly" | "refunded";
type AnyQuote = HourlyQuote | RefundedQuote | RefundedRefusal;
type Held = { tab: Tab; side: Side; amount: number; q: AnyQuote };
type Step = "prepare" | "build" | "sign" | "send" | "record";

const LIMITS: Record<Tab, { min: number; presets: readonly number[]; initial: number }> = {
  hourly: { min: 1, presets: HOUR_DEFAULTS.hourlyAmountPresetsUsd, initial: 20 },
  refunded: { min: 10, presets: HOUR_DEFAULTS.refundedAmountPresetsUsd, initial: 50 },
};
const MAX = HOUR_DEFAULTS.maxHourAmountUsd;

const isRefunded = (q: AnyQuote): q is RefundedQuote => "leverage" in q;
const isRefusal = (q: AnyQuote): q is RefundedRefusal => !("id" in q);
const expiresAt = (q: AnyQuote) => ("expiresAt" in q ? new Date(q.expiresAt).getTime() : 0);

/**
 * The trade sheet for one hour (PRD v2 §8): "Hourly" (Up/Down, the amount is all you can
 * lose) and "With leverage" (a refunded trade: leverage set by the desk so liquidation sits
 * at the hour's refund level, and the refund amount shown before signing).
 */
export function HourSheet({ h, px }: { h: HourDetail; px: number | null }) {
  const w = useWallet();
  const router = useRouter();
  const now = useNow(1000);
  const [tab, setTab] = useState<Tab>("hourly");
  const [side, setSide] = useState<Side | null>(null);
  const [preset, setPreset] = useState<number | null>(LIMITS.hourly.initial);
  const [custom, setCustom] = useState("");
  const [held, setHeld] = useState<Held | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [qErr, setQErr] = useState<string | null>(null);
  const [phase, setPhase] = useState<"pick" | "confirm" | "working">("pick");
  const [step, setStep] = useState<Step>("build");
  const [fail, setFail] = useState<string | null>(null);
  const [attest, setAttest] = useState(() => typeof window !== "undefined" && localStorage.getItem(ATTEST) === "1");
  const seq = useRef(0);

  const name = assetName(h.symbol);
  const lim = LIMITS[tab];
  const amount = preset ?? Number(custom);
  const amountErr =
    preset === null && custom !== ""
      ? !Number.isFinite(amount) || amount < lim.min
        ? `The smallest amount here is ${usdShort(lim.min)}.`
        : amount > MAX
          ? `The largest amount on the test network is ${usdShort(MAX)}.`
          : null
      : null;
  const valid = side !== null && Number.isFinite(amount) && amount >= lim.min && amount <= MAX;
  // A quote only counts for the inputs it was made for.
  const q = valid && held && held.tab === tab && held.side === side && Math.abs(held.amount - amount) < 0.01 ? held.q : null;
  const downLevel = h.touch.find((t) => t.dir === "down")?.level ?? null;
  const upLevel = h.touch.find((t) => t.dir === "up")?.level ?? null;

  async function fetchQuote(): Promise<AnyQuote | null> {
    if (!valid || !side) return null;
    const my = ++seq.current;
    const req = { hourId: h.id, side, amountUsd: amount };
    setQuoting(true);
    try {
      const next = tab === "hourly" ? await api.hourlyQuote(req) : await api.refundedQuote(req);
      if (my !== seq.current) return null;
      setHeld({ tab, side, amount, q: next });
      setQErr(null);
      return next;
    } catch (e) {
      if (my === seq.current) {
        setQErr(errorText(e, "Couldn't get a price. Try again in a moment."));
        setHeld(null);
      }
      return null;
    } finally {
      if (my === seq.current) setQuoting(false);
    }
  }

  useEffect(() => {
    if (phase !== "pick") return;
    if (!valid) {
      seq.current++;
      return;
    }
    const t = setTimeout(fetchQuote, preset === null ? 400 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, side, amount, valid, phase, h.id]);

  // Refresh a quote when it lapses while on screen.
  useEffect(() => {
    if (phase !== "pick" || !q || isRefusal(q)) return;
    const t = setTimeout(() => {
      if (document.visibilityState === "visible") void fetchQuote();
    }, Math.max(0, expiresAt(q) - Date.now()));
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, phase]);

  function switchTab(t: Tab) {
    if (t === tab) return;
    setTab(t);
    setPreset(LIMITS[t].initial);
    setCustom("");
    setHeld(null);
    setQErr(null);
  }

  async function take() {
    if (!w.address || !side) return;
    setFail(null);
    setPhase("working");
    try {
      let cur = q;
      if (tab === "refunded" && cur && isRefunded(cur) && !cur.prepared) {
        setStep("prepare");
        await api.prepareRefunded({ hourId: h.id, side });
        cur = null; // re-price against the market that now exists
      }
      setStep("build");
      if (!cur || expiresAt(cur) - Date.now() < 4000) cur = await fetchQuote();
      if (!cur) throw new Error("quote");
      if (isRefusal(cur) || !cur.tradable) throw new DeskApiError(409, localReason(cur.reason) ?? "Not open for trading right now.");
      const built =
        tab === "hourly" ? await api.buildHourly({ quoteId: cur.id, user: w.address }) : await api.buildRefunded({ quoteId: cur.id, user: w.address });
      setStep("sign");
      const signed = await w.signTransaction(fromBase64(built.tx));
      setStep("send");
      const sig = await sendTransaction(signed);
      setStep("record");
      await api.positionSubmitted(built.positionId, sig).catch(() => null); // the live screen reads chain state anyway
      router.push(`/app/p/${built.positionId}`);
    } catch (e) {
      setFail(failText(e));
      setPhase("confirm");
      setHeld(null);
      void fetchQuote();
    }
  }

  const sideWord = side === "UP" ? "up" : "down";
  const steps: { id: Step; label: string }[] = [
    ...(tab === "refunded" && q && isRefunded(q) && !q.prepared ? [{ id: "prepare" as const, label: "Setting up this hour's refund" }] : []),
    { id: "build", label: "Preparing your trade" },
    { id: "sign", label: "Approve in your wallet" },
    { id: "send", label: "Sending to Solana" },
    { id: "record", label: "Recording it" },
  ];

  /* ── Confirm and progress ── */
  if (phase !== "pick" && side) {
    const copy =
      q && !isRefusal(q) ? (
        isRefunded(q) ? (
          <>
            {name} {sideWord} at <span className="num">{q.leverage.toFixed(1)}×</span>, <span className="num">{usd(amount)}</span>. If you&apos;re liquidated,{" "}
            <span className="num sig">{usdBase(q.refund)}</span> comes back. Refund cost: <span className="num">{usdBase(q.refundCost)}</span>.
          </>
        ) : (
          <>
            You&apos;re taking {name} {sideWord} for this hour. <span className="num">{usd(amount)}</span> in,{" "}
            <span className="num up">{usdBase(q.ifRight)}</span> back if you&apos;re right. Settles at {clock(h.endTs)}.
          </>
        )
      ) : (
        <>Getting a fresh price…</>
      );
    return (
      <Glass symbol={h.symbol} px={px} title="Check and sign" sub={`${h.symbol} · ${side === "UP" ? "Up" : "Down"} · ${usd(amount)}`}>
        <p className="confirm-copy">{copy}</p>
        {phase === "working" ? (
          <ol className="steps" aria-live="polite">
            {steps.map((s, i) => {
              const at = steps.findIndex((x) => x.id === step);
              return (
                <li key={s.id} data-s={i < at ? "done" : i === at ? "now" : "next"}>
                  {s.label}
                </li>
              );
            })}
          </ol>
        ) : (
          <>
            <label className="check">
              <input
                type="checkbox"
                checked={attest}
                onChange={(e) => {
                  setAttest(e.target.checked);
                  localStorage.setItem(ATTEST, e.target.checked ? "1" : "0");
                }}
              />
              <span>I&apos;m not in the US, the UK or Canada, and I can trade from where I am.</span>
            </label>
            {fail && (
              <p className="note note-bad" role="alert">
                {fail}
              </p>
            )}
            <div className="row-btns">
              <button type="button" className="abtn abtn-signal abtn-lg take" disabled={!attest || !w.address || !q || isRefusal(q) || !q.tradable} onClick={take}>
                Sign · <span className="num">{usd(amount)}</span>
              </button>
              <button type="button" className="abtn abtn-line abtn-lg" onClick={() => (setPhase("pick"), setFail(null))}>
                Back
              </button>
            </div>
            <p className="fine2">
              {tab === "hourly"
                ? "Your wallet shows one transaction. What you put in is the most you can lose."
                : "Your wallet shows one transaction. It opens the position and buys the refund together, or does neither."}
            </p>
          </>
        )}
      </Glass>
    );
  }

  /* ── Pick ── */
  let cta: { label: string; disabled: boolean; onClick?: () => void };
  if (!side) cta = { label: "Pick Up or Down", disabled: true };
  else if (!valid) cta = { label: "Set an amount", disabled: true };
  else if (!w.address) cta = { label: "Connect a wallet to trade", disabled: false, onClick: () => w.setPickerOpen(true) };
  else if (qErr) cta = { label: "No price right now", disabled: true };
  else if (!q) cta = { label: "Getting a price…", disabled: true };
  else if (isRefusal(q) || !q.tradable) cta = { label: "Not open for trading", disabled: true };
  else cta = { label: "", disabled: false, onClick: () => (setFail(null), setPhase("confirm")) };
  const ttl = q && !isRefusal(q) && q.tradable ? expiresAt(q) - now : 0;

  return (
    <Glass symbol={h.symbol} px={px} title="Take a side" sub={`${name} · this hour · settles ${clock(h.endTs)}`}>
      <div className="htabs" role="tablist" aria-label="Kind of trade">
        <button type="button" role="tab" aria-selected={tab === "hourly"} onClick={() => switchTab("hourly")}>
          Hourly
        </button>
        <button type="button" role="tab" aria-selected={tab === "refunded"} onClick={() => switchTab("refunded")}>
          With leverage
        </button>
      </div>

      <div className="sides" role="group" aria-label="Side">
        <button type="button" className="side side-up" aria-pressed={side === "UP"} onClick={() => setSide("UP")}>
          ↑ Up
          <small>
            {tab === "hourly"
              ? `Ends the hour above ${h.openPrice !== null ? price(h.openPrice) : "the open"}`
              : `Refund if it falls to ${downLevel !== null ? price(downLevel) : "the level"}`}
          </small>
        </button>
        <button type="button" className="side side-down" aria-pressed={side === "DOWN"} onClick={() => setSide("DOWN")}>
          ↓ Down
          <small>
            {tab === "hourly"
              ? `Ends the hour at or below ${h.openPrice !== null ? price(h.openPrice) : "the open"}`
              : `Refund if it rises to ${upLevel !== null ? price(upLevel) : "the level"}`}
          </small>
        </button>
      </div>

      <div className="field">
        <div className="field-row">
          <span className="label" id="amt-label">
            Amount
          </span>
          <span className="fine2">{tab === "hourly" ? "What you put in is the most you can lose." : "What you put in. The refund comes on top if you're liquidated."}</span>
        </div>
        <div className="presets" role="group" aria-labelledby="amt-label">
          {lim.presets.map((p) => (
            <button key={p} type="button" className="preset" aria-pressed={preset === p} onClick={() => (setPreset(p), setCustom(""))}>
              ${p}
            </button>
          ))}
          <button type="button" className="preset" aria-pressed={preset === null} onClick={() => setPreset(null)}>
            Other
          </button>
        </div>
        {preset === null && (
          <>
            <label className="money-in">
              <span aria-hidden="true">$</span>
              <input
                autoFocus
                inputMode="decimal"
                aria-label="Custom amount in dollars"
                aria-describedby={amountErr ? "amt-err" : undefined}
                aria-invalid={!!amountErr}
                placeholder={`${lim.min} to ${MAX}`}
                value={custom}
                onChange={(e) => setCustom(e.target.value.replace(/[^\d.]/g, ""))}
              />
            </label>
            {amountErr && (
              <span className="field-err" id="amt-err">
                {amountErr}
              </span>
            )}
          </>
        )}
      </div>

      <div className="quote" aria-live="polite" aria-busy={quoting}>
        {tab === "hourly" ? (
          <HourlyRows q={q && !isRefunded(q) && !isRefusal(q) ? q : null} side={side} amount={amount} loading={valid && !qErr && !q} />
        ) : (
          <RefundedRows q={q && isRefunded(q) ? q : null} side={side} amount={amount} loading={valid && !qErr && !q} />
        )}
      </div>

      {qErr && <p className="note note-warn">{qErr}</p>}
      {q && isRefusal(q) && <p className="note note-info">{localReason(q.reason)}</p>}
      {q && !isRefusal(q) && !q.tradable && <p className="note note-info">{localReason(q.reason)} The numbers above are a preview.</p>}
      {tab === "refunded" && (
        <p className="note note-info">
          Refunded trades for this hour close at {clock(h.refundCutoffTs)}. The refund pays if any posted {h.symbol} price this hour reaches the level.
        </p>
      )}

      {q && !isRefusal(q) && (
        <details className="details">
          <summary>What&apos;s in the trade</summary>
          {isRefunded(q) ? (
            <dl className="dl">
              <div>
                <dt>Position size</dt>
                <dd className="num">{usdBase(q.notional)}</dd>
              </div>
              <div>
                <dt>Refund level</dt>
                <dd className="num">{price(q.level)}</dd>
              </div>
              <span className="note-line">
                Leverage is set so your liquidation price sits at or just past the refund level. If {h.symbol} reaches it, you&apos;re liquidated and the refund
                lands after the hour ends.
              </span>
              <div>
                <dt>Fees, estimated</dt>
                <dd className="num">{usdBase(q.feesEst)}</dd>
              </div>
              <div>
                <dt>{h.symbol} price used</dt>
                <dd className="num">{price(q.markPrice)}</dd>
              </div>
            </dl>
          ) : (
            <dl className="dl">
              <div>
                <dt>Price</dt>
                <dd className="num">{cents(q.price)} per $1 back</dd>
              </div>
              <div>
                <dt>Fee</dt>
                <dd className="num">{usdBase(q.pmFee)}</dd>
              </div>
              <div>
                <dt>Settles</dt>
                <dd className="num">{clock(h.endTs)}</dd>
              </div>
            </dl>
          )}
        </details>
      )}

      <button type="button" className="abtn abtn-signal abtn-lg abtn-block take" disabled={cta.disabled} onClick={cta.onClick}>
        {cta.label || (
          <>
            Take {side === "UP" ? "Up" : "Down"}
            {q && isRefunded(q) ? ` at ${q.leverage.toFixed(1)}×` : ""} · <span className="num">{usdShort(Math.round(amount * 100) / 100)}</span>
          </>
        )}
      </button>
      <div className="qmeta">
        <span>{tab === "hourly" ? `Settles at ${clock(h.endTs)} on the published rule.` : "Closes at the end of the hour if it isn't liquidated first."}</span>
        {ttl > 0 && <span className="num">{Math.ceil(ttl / 1000)}s</span>}
      </div>
    </Glass>
  );
}

function HourlyRows({ q, side, amount, loading }: { q: HourlyQuote | null; side: Side | null; amount: number; loading: boolean }) {
  return (
    <>
      <div className="qrow">
        <span className="k">
          If you&apos;re right
          <span>{q ? `${cents(q.price)} per $1 back` : "Paid at the end of the hour"}</span>
        </span>
        <span className={`num v${side ? " up" : " v-hint"}`}>
          {q ? usdBase(q.ifRight) : !side ? "Pick a side" : loading ? <span className="sk" style={{ width: 90, height: 22 }} /> : "n/a"}
        </span>
      </div>
      <div className="qrow">
        <span className="k">You put in</span>
        <span className="num v">{usd(q ? toUsd(q.amount) : Number.isFinite(amount) ? amount : 0)}</span>
      </div>
    </>
  );
}

function RefundedRows({ q, side, amount, loading }: { q: RefundedQuote | null; side: Side | null; amount: number; loading: boolean }) {
  const sk = (w: number) => (loading ? <span className="sk" style={{ width: w, height: 22 }} /> : "n/a");
  return (
    <>
      <div className="qrow">
        <span className="k">
          Refund if liquidated
          <span>{q ? `Refund cost ${usdBase(q.refundCost)}${q.prepared ? "" : ", priced at its opening level"}` : "Shown before you sign"}</span>
        </span>
        <span className={`num v${side ? " sig" : " v-hint"}`}>{q ? usdBase(q.refund) : !side ? "Pick a side" : sk(90)}</span>
      </div>
      <div className="qrow">
        <span className="k">Leverage</span>
        <span className="num v">{q ? `${q.leverage.toFixed(1)}×` : side ? sk(60) : "n/a"}</span>
      </div>
      <div className="qrow">
        <span className="k">
          Liquidation price
          {q && <span className="num">{pct(((q.liqPrice - q.markPrice) / q.markPrice) * 100, 2)} from now</span>}
        </span>
        <span className="num v">{q ? price(q.liqPrice) : side ? sk(80) : "n/a"}</span>
      </div>
      <div className="qrow">
        <span className="k">Paid at open</span>
        <span className="num v">{q ? usdBase(q.debit) : usd(Number.isFinite(amount) ? amount : 0)}</span>
      </div>
    </>
  );
}
