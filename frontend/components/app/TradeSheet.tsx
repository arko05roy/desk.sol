"use client";

import { CAPS, type MomentView, type Quote, type Side } from "@desk/shared";
import { DeskApiError } from "@desk/sdk";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api, errorText } from "@/lib/api";
import { moveBps, pct, price, toUsd, usd, usdBase, usdShort, weekday, shortDate, dateTime } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import { fromBase64, sendTransaction } from "@/lib/rpc";
import { useWallet } from "@/lib/wallet";
import { protectionFor, shortName } from "./moment-ui";

const ATTEST = "desk.attest";
type Step = "build" | "sign" | "send" | "record";
const STEPS: { id: Step; label: string }[] = [
  { id: "build", label: "Preparing your trade" },
  { id: "sign", label: "Approve in your wallet" },
  { id: "send", label: "Sending to Solana" },
  { id: "record", label: "Recording it" },
];

/** Wallet and RPC errors, in plain words. Nothing is charged unless the transaction lands. */
function failText(e: unknown): string {
  if (e instanceof DeskApiError) return e.message;
  const msg = String((e as Error)?.message ?? e).toLowerCase();
  if (msg.includes("reject") || msg.includes("denied") || msg.includes("cancel")) return "You cancelled in your wallet. Nothing was charged.";
  if (msg.includes("prior credit") || msg.includes("insufficient funds for fee") || msg.includes("insufficient lamports"))
    return "Your wallet needs a little SOL for network fees. Add funds and try again.";
  if (msg.includes("blockhash")) return "That took too long to sign. Nothing was charged. Try again?";
  return "That didn't go through. Nothing was charged. Try again?";
}

export function TradeSheet({ m }: { m: MomentView }) {
  const w = useWallet();
  const router = useRouter();
  const now = useNow(1000);
  const [side, setSide] = useState<Side | null>(null);
  const [preset, setPreset] = useState<number | null>(50);
  const [custom, setCustom] = useState("");
  const [rawQuote, setQuote] = useState<Quote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [qErr, setQErr] = useState<string | null>(null);
  const [phase, setPhase] = useState<"pick" | "confirm" | "working">("pick");
  const [step, setStep] = useState<Step>("build");
  const [fail, setFail] = useState<string | null>(null);
  // Only rendered after a click (confirm step), so reading storage here can't mismatch hydration.
  const [attest, setAttest] = useState(() => typeof window !== "undefined" && localStorage.getItem(ATTEST) === "1");
  const seq = useRef(0);

  const amount = preset ?? Number(custom);
  const amountErr =
    preset === null && custom !== ""
      ? !Number.isFinite(amount) || amount < CAPS.minMaxLossUsd
        ? `The smallest max loss is ${usdShort(CAPS.minMaxLossUsd)}.`
        : amount > CAPS.maxLossPerTradeUsd
          ? `The largest max loss on the test network is ${usdShort(CAPS.maxLossPerTradeUsd)}.`
          : null
      : null;
  const valid = side !== null && Number.isFinite(amount) && amount >= CAPS.minMaxLossUsd && amount <= CAPS.maxLossPerTradeUsd;
  // A quote only counts for the inputs it was made for.
  const quote = valid && rawQuote && rawQuote.side === side && Math.abs(toUsd(rawQuote.maxLoss) - amount) < 0.01 ? rawQuote : null;

  async function fetchQuote(): Promise<Quote | null> {
    if (!valid || !side) return null;
    const my = ++seq.current;
    setQuoting(true);
    try {
      const q = await api.quote({ momentId: m.id, side, maxLossUsd: amount });
      if (my !== seq.current) return null;
      setQuote(q);
      setQErr(null);
      return q;
    } catch (e) {
      if (my === seq.current) {
        setQErr(errorText(e, "Couldn't get a price. Try again in a moment."));
        setQuote(null);
      }
      return null;
    } finally {
      if (my === seq.current) setQuoting(false);
    }
  }

  // New inputs: new quote (debounced for typing).
  useEffect(() => {
    if (phase !== "pick") return;
    if (!valid) {
      seq.current++; // drop any answer still in flight
      return;
    }
    const t = setTimeout(fetchQuote, preset === null ? 400 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [side, amount, valid, phase, m.id]);

  // Quotes live 15 s: refresh when one expires while the sheet is showing it.
  const expiresIn = quote ? new Date(quote.expiresAt).getTime() - now : 0;
  useEffect(() => {
    if (phase !== "pick" || !quote) return;
    const t = setTimeout(() => {
      if (document.visibilityState === "visible") void fetchQuote();
    }, Math.max(0, new Date(quote.expiresAt).getTime() - Date.now()));
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quote, phase]);

  async function take() {
    if (!w.address || !side) return;
    setFail(null);
    setPhase("working");
    try {
      setStep("build");
      // One build per quote, and it has to still be valid: re-quote if it's about to lapse.
      let q = quote;
      if (!q || new Date(q.expiresAt).getTime() - Date.now() < 4000) q = await fetchQuote();
      if (!q) throw new Error("quote");
      if (!q.tradable) throw new DeskApiError(409, reasonOf(q, m));
      const built = await api.buildTrade({ quoteId: q.id, user: w.address });
      setStep("sign");
      const signed = await w.signTransaction(fromBase64(built.tx));
      setStep("send");
      const sig = await sendTransaction(signed);
      setStep("record");
      await api.submitted(built.tradeId, sig).catch(() => null); // the live screen reads chain state anyway
      router.push(`/app/t/${built.tradeId}`);
    } catch (e) {
      setFail(failText(e));
      setPhase("confirm");
      setQuote(null);
      void fetchQuote();
    }
  }

  const prot = side ? protectionFor(m, side) : null;
  const threshold = prot ? (prot.thresholdBps / 100).toFixed(2) : m.expectedMoveBps ? (m.expectedMoveBps / 100).toFixed(2) : null;
  const short = shortName(m.name);
  const resultsWord = new Date(m.eventTs).getTime() - now < 6 * 86_400_000 ? `${weekday(m.eventTs)}'s results` : `the results on ${shortDate(m.eventTs)}`;

  /* ── Confirm and progress ── */
  if (phase !== "pick" && side) {
    const ml = quote ? toUsd(quote.maxLoss) : amount;
    return (
      <aside className="sheet" aria-label="Confirm your trade">
        <div className="sheet-in">
          <h2>Check and sign</h2>
          <p className="confirm-copy">
            You&apos;re taking {short} {side === "UP" ? "up" : "down"}. Your max loss is <span className="num ml">{usd(ml)}</span>. This trade closes itself after {resultsWord}.
          </p>
          {phase === "working" ? (
            <ol className="steps" aria-live="polite">
              {STEPS.map((s, i) => {
                const at = STEPS.findIndex((x) => x.id === step);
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
                <button type="button" className="abtn abtn-go abtn-lg take" disabled={!attest || !w.address || !quote?.tradable} onClick={take}>
                  Sign · Max loss <span className="num">{usd(ml)}</span>
                </button>
                <button type="button" className="abtn abtn-line abtn-lg" onClick={() => (setPhase("pick"), setFail(null))}>
                  Back
                </button>
              </div>
              <p className="fine2">Your wallet shows one transaction. It opens the position and buys the protection together, or does neither.</p>
            </>
          )}
        </div>
      </aside>
    );
  }

  /* ── Pick ── */
  const ml = quote ? toUsd(quote.maxLoss) : amount;
  let cta: { label: string; disabled: boolean; onClick?: () => void };
  if (!side) cta = { label: "Pick Up or Down", disabled: true };
  else if (!valid) cta = { label: "Set a max loss", disabled: true };
  else if (!w.address) cta = { label: "Connect a wallet to trade", disabled: false, onClick: () => w.setPickerOpen(true) };
  else if (qErr) cta = { label: "No price right now", disabled: true };
  else if (!quote) cta = { label: "Getting a price…", disabled: true };
  else if (!quote.tradable) cta = { label: "Not open for trading", disabled: true };
  else cta = { label: "", disabled: false, onClick: () => (setFail(null), setPhase("confirm")) };

  return (
    <aside className="sheet" aria-label="Take a side">
      <div className="sheet-in">
        <h2>Take a side</h2>
        <div className="sides" role="group" aria-label="Side">
          <button type="button" className="side side-up" aria-pressed={side === "UP"} onClick={() => setSide("UP")}>
            ↑ Up
            <small>{short} moves up</small>
          </button>
          <button type="button" className="side side-down" aria-pressed={side === "DOWN"} onClick={() => setSide("DOWN")}>
            ↓ Down
            <small>{short} moves down</small>
          </button>
        </div>

        <div className="field">
          <div className="field-row">
            <span className="label" id="ml-label">
              Max loss
            </span>
            <span className="fine2">The most you can lose. Fixed before you sign.</span>
          </div>
          <div className="presets" role="group" aria-labelledby="ml-label">
            {CAPS.maxLossPresetsUsd.map((p) => (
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
                  aria-label="Custom max loss in dollars"
                  aria-describedby={amountErr ? "ml-err" : undefined}
                  aria-invalid={!!amountErr}
                  placeholder={`${CAPS.minMaxLossUsd} to ${CAPS.maxLossPerTradeUsd}`}
                  value={custom}
                  onChange={(e) => setCustom(e.target.value.replace(/[^\d.]/g, ""))}
                />
              </label>
              {amountErr && (
                <span className="field-err" id="ml-err">
                  {amountErr}
                </span>
              )}
            </>
          )}
        </div>

        <div className="quote" aria-live="polite" aria-busy={quoting}>
          <div className="qrow">
            <span className="k">
              If you&apos;re right
              <span>Estimate at a {moveBps(m.expectedMoveBps).replace("±", "")} move your way</span>
            </span>
            <span className="num v up">{quote ? `up to ${usdBase(quote.upsideEst)}` : side && valid && !qErr ? <span className="sk" style={{ width: 110, height: 22 }} /> : "n/a"}</span>
          </div>
          <div className="qrow qrow-ml">
            <span className="k">Max loss</span>
            <span className="num v ml">{usd(ml)}</span>
          </div>
        </div>

        {qErr && <p className="note note-warn">{qErr}</p>}
        {quote && !quote.tradable && <p className="note note-info">{reasonOf(quote, m)} The numbers above are a preview.</p>}

        {quote && (
          <details className="details">
            <summary>What&apos;s in the trade</summary>
            <dl className="dl">
              <div>
                <dt>Position size</dt>
                <dd className="num">{usdBase(quote.notional)}</dd>
              </div>
              <div>
                <dt>Protection pays</dt>
                <dd className="num">up to {usdBase(quote.yesOut)}</dd>
              </div>
              <span className="note-line">
                If {m.ticker} ends the window {threshold ? `${threshold}% or more` : "far"} {side === "UP" ? "below" : "above"} where it started. It costs {usdBase(quote.premium)} of your max loss
                {quote.indicative ? ", priced at its planned opening level" : ""}.
              </span>
              <div>
                <dt>Position holds to</dt>
                <dd className="num">
                  {price(quote.liqPrice)} <span className="dim">({pct(((quote.liqPrice - quote.markPrice) / quote.markPrice) * 100)})</span>
                </dd>
              </div>
              <div>
                <dt>Fees, estimated</dt>
                <dd className="num">{usdBase(quote.feesEst)}</dd>
              </div>
              <div>
                <dt>{m.ticker} price used</dt>
                <dd className="num">{price(quote.markPrice)}</dd>
              </div>
            </dl>
          </details>
        )}

        <button type="button" className="abtn abtn-go abtn-lg abtn-block take" disabled={cta.disabled} onClick={cta.onClick}>
          {cta.label || (
            <>
              Take the trade · Max loss <span className="num">{usdShort(Math.round(ml * 100) / 100)}</span>
            </>
          )}
        </button>
        <div className="qmeta">
          <span>Closes itself after the results. You never lose more than your max loss.</span>
          {quote?.tradable && expiresIn > 0 && <span className="num">{Math.ceil(expiresIn / 1000)}s</span>}
        </div>
      </div>
    </aside>
  );
}

/** Quote reasons carry UTC; the window open is the only time in them, so show it locally. */
function reasonOf(q: Quote, m?: MomentView) {
  if (m && q.reason?.startsWith("Trading opens")) return `Trading opens ${dateTime(m.windowOpenTs)}.`;
  return q.reason ?? "This moment isn't open for trading yet.";
}
