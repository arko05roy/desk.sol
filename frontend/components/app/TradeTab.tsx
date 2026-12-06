"use client";

import {
  HOUR_DEFAULTS,
  type PerpMarket,
  type PerpQuote,
  type PerpTradeView,
  type PositionView,
  type RefundedQuote,
  type RefundedRefusal,
  type RefundWindow,
  type Side,
} from "@desk/shared";
import { DeskApiError, type CoverQuote, type CoverView } from "@desk/sdk";
import { PhoenixPanel } from "./PhoenixPanel";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { api, errorText, explorerTx } from "@/lib/api";
import { failText } from "@/lib/fail";
import { fmtTokens, pct, price, signedUsd, toUsd, usd, usdBase, usdShort } from "@/lib/format";
import {
  useEarn,
  useNow,
  usePerpMarkets,
  usePerpTrades,
  usePositions,
  useStocks,
} from "@/lib/hooks";
import { fromBase64, sendTransaction } from "@/lib/rpc";
import { useWallet } from "@/lib/wallet";
import { brandColor, Ticker } from "./moment-ui";
import { assetName, clock, localReason } from "./hour-ui";
import { ATTEST, Glass } from "./TradeSheet";

/**
 * Trade tab (PRD V8.4): perps on every listed market, Up or Down, with a "Refund if
 * liquidated" switch. Off: you pick leverage, it's a plain perp. On: the desk sets leverage so
 * liquidation sits at a refund level, and the refund is priced before you sign.
 */

type AnyQuote = PerpQuote | RefundedQuote | RefundedRefusal;
type Held = { key: string; q: AnyQuote };
type Step = "window" | "prepare" | "build" | "sign" | "send" | "record";

const PLAIN = { min: 1, max: 1_000, presets: [10, 25, 50, 100] as const, initial: 25 };
const REFUND = {
  min: 10,
  max: HOUR_DEFAULTS.maxHourAmountUsd,
  presets: HOUR_DEFAULTS.refundedAmountPresetsUsd,
  initial: 50,
};
const CLASS_LABEL: Record<PerpMarket["assetClass"], string> = {
  equities: "Stocks",
  commodities: "Commodities",
  fx: "FX",
};

const isPlain = (q: AnyQuote): q is PerpQuote => "openFee" in q;
const isRefunded = (q: AnyQuote): q is RefundedQuote => "refund" in q;
const isRefusal = (q: AnyQuote): q is RefundedRefusal => !("id" in q) && !("openFee" in q);
const tradable = (q: AnyQuote | null) => !!q && !isRefusal(q) && q.tradable;

export function TradeTab() {
  const params = useSearchParams();
  const { data, error, loading, reload } = usePerpMarkets();
  const markets = useMemo(() => data?.markets ?? [], [data]);
  const [symbol, setSymbol] = useState<string>(() => params.get("s")?.toUpperCase() ?? "NVDA");
  const m = markets.find((x) => x.symbol === symbol) ?? null;

  return (
    <div className="awrap page-top">
      <div className="ptitle">
        <div>
          <h1>Trade</h1>
          <p className="dim">
            Go Up or Down on any listed stock, commodity or currency. Turn on the refund and
            liquidation pays you back.
          </p>
        </div>
      </div>
      {error && !data && (
        <div className="empty" role="alert">
          <h2>Markets didn&apos;t load.</h2>
          <p>{error}</p>
          <button type="button" className="abtn" onClick={reload}>
            Try again
          </button>
        </div>
      )}
      {(loading || data) && (
        <div className="mgrid tt-grid">
          <div>
            <MarketList markets={markets} loading={loading} symbol={symbol} onPick={setSymbol} />
            <Positions markets={markets} />
          </div>
          {m ? (
            <Ticket key={m.symbol} m={m} />
          ) : (
            <span className="sk" style={{ height: 520, borderRadius: 16 }} />
          )}
        </div>
      )}
    </div>
  );
}

// ─── market list ─────────────────────────────────────────────────────────────────────────

function MarketList({
  markets,
  loading,
  symbol,
  onPick,
}: {
  markets: PerpMarket[];
  loading: boolean;
  symbol: string;
  onPick: (s: string) => void;
}) {
  const w = useWallet();
  const stocks = useStocks(w.address);
  const earn = useEarn(w.address);
  // PRD-stocks §6: every row shows what you hold of its test token, and a Buy link.
  const held = useMemo(
    () => new Map((stocks.data?.stocks ?? []).map((x) => [x.symbol, BigInt(x.held ?? "0")])),
    [stocks.data],
  );
  const earning = useMemo(
    () => new Set((earn.data?.vaults ?? []).filter((v) => v.you).map((v) => v.symbol)),
    [earn.data],
  );
  const [q, setQ] = useState("");
  const [cls, setCls] = useState<PerpMarket["assetClass"] | "all">("all");
  const shown = markets.filter(
    (m) =>
      (cls === "all" || m.assetClass === cls) &&
      (!q ||
        m.symbol.includes(q.toUpperCase()) ||
        assetName(m.symbol).toLowerCase().includes(q.toLowerCase())),
  );
  return (
    <section className="tt-markets" aria-label="Markets">
      <div className="tt-filter">
        <input
          className="tt-search"
          type="search"
          placeholder="Search 59 markets"
          aria-label="Search markets"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <div className="htabs" role="tablist" aria-label="Asset class">
          {(["all", "equities", "commodities", "fx"] as const).map((c) => (
            <button
              key={c}
              type="button"
              role="tab"
              aria-selected={cls === c}
              onClick={() => setCls(c)}
            >
              {c === "all" ? "All" : CLASS_LABEL[c]}
            </button>
          ))}
        </div>
      </div>
      <ul className="tt-list" role="listbox" aria-label="Pick a market">
        {loading &&
          [0, 1, 2, 3, 4, 5].map((i) => (
            <li key={i} className="tt-row" aria-hidden="true">
              <span className="sk" style={{ width: "100%", height: 36 }} />
            </li>
          ))}
        {shown.map((m) => (
          <li key={m.symbol}>
            <button
              type="button"
              role="option"
              aria-selected={m.symbol === symbol}
              className="tt-row"
              onClick={() => onPick(m.symbol)}
              style={{ "--brand": brandColor(m.symbol) } as CSSProperties}
            >
              <Ticker symbol={m.symbol} />
              <span className="mrow-name">
                <b>{assetName(m.symbol)}</b>
                <span className="num">{m.symbol}</span>
              </span>
              <span className="num tt-px">{m.price !== null ? price(m.price) : "n/a"}</span>
              <span className="num tt-lev">up to {m.maxLeverage}×</span>
              {!m.fresh && <span className="pill pill-wait">Paused</span>}
              {((held.get(m.symbol) ?? BigInt(0)) > BigInt(0) || earning.has(m.symbol)) && (
                <span className="tt-hold num">
                  {(held.get(m.symbol) ?? BigInt(0)) > BigInt(0)
                    ? `You hold ${fmtTokens(held.get(m.symbol))} ${m.symbol}x`
                    : ""}
                  {earning.has(m.symbol)
                    ? `${(held.get(m.symbol) ?? BigInt(0)) > BigInt(0) ? " · " : ""}Earning`
                    : ""}
                </span>
              )}
            </button>
            <Link
              className="tt-buy"
              href={`/app/stocks?s=${m.symbol}`}
              aria-label={`Buy ${m.symbol}x`}
            >
              Buy
            </Link>
          </li>
        ))}
        {!loading && shown.length === 0 && <li className="tt-none">No market matches “{q}”.</li>}
      </ul>
    </section>
  );
}

// ─── ticket ──────────────────────────────────────────────────────────────────────────────

function Ticket({ m }: { m: PerpMarket }) {
  const w = useWallet();
  const router = useRouter();
  const now = useNow(1000);
  const [side, setSide] = useState<Side | null>(null);
  const [refundOn, setRefundOn] = useState(false);
  const payWith: string | null = null; // pay-with-stock is paused (2026-12-06)
  const lim = refundOn ? REFUND : PLAIN;
  const [preset, setPreset] = useState<number | null>(PLAIN.initial);
  const [custom, setCustom] = useState("");
  const [lev, setLev] = useState(() => Math.min(5, m.maxLeverage));
  const [win, setWin] = useState<RefundWindow | null>(null);
  const [held, setHeld] = useState<Held | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [qErr, setQErr] = useState<string | null>(null);
  const [phase, setPhase] = useState<"pick" | "confirm" | "working" | "done">("pick");
  const [step, setStep] = useState<Step>("build");
  const [fail, setFail] = useState<string | null>(null);
  const [doneTx, setDoneTx] = useState<string | null>(null);
  const [attest, setAttest] = useState(
    () => typeof window !== "undefined" && localStorage.getItem(ATTEST) === "1",
  );
  const seq = useRef(0);

  const amount = preset ?? Number(custom);
  const amountErr =
    preset === null && custom !== ""
      ? !Number.isFinite(amount) || amount < lim.min
        ? `The smallest amount here is ${usdShort(lim.min)}.`
        : amount > lim.max
          ? `The largest amount on the test network is ${usdShort(lim.max)}.`
          : null
      : null;
  const valid = side !== null && Number.isFinite(amount) && amount >= lim.min && amount <= lim.max;
  const key = `${refundOn ? "R" : "P"}:${side}:${amount}:${refundOn ? "" : lev}`;
  const q = valid && held?.key === key ? held.q : null;

  async function windowFor(): Promise<RefundWindow> {
    if (win && new Date(win.refundCutoffTs).getTime() > Date.now() + 5_000) return win;
    const next = await api.refundWindow(m.symbol);
    setWin(next);
    return next;
  }

  async function fetchQuote(): Promise<AnyQuote | null> {
    if (!valid || !side) return null;
    const my = ++seq.current;
    setQuoting(true);
    try {
      const next = refundOn
        ? await api.refundedQuote({ hourId: (await windowFor()).hourId, side, amountUsd: amount })
        : await api.perpQuote({ symbol: m.symbol, side, marginUsd: amount, leverage: lev });
      if (my !== seq.current) return null;
      setHeld({ key, q: next });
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
    const t = setTimeout(fetchQuote, preset === null || !refundOn ? 350 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, valid, phase]);

  // Plain quotes don't expire on the server; refresh both every 10 s so the numbers stay live.
  useEffect(() => {
    if (phase !== "pick" || !q) return;
    const t = setTimeout(() => document.visibilityState === "visible" && void fetchQuote(), 10_000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, phase]);

  function toggleRefund(on: boolean) {
    setRefundOn(on);
    setPreset((on ? REFUND : PLAIN).initial);
    setCustom("");
    setHeld(null);
    setQErr(null);
  }

  async function take() {
    if (!w.address || !side) return;
    setFail(null);
    setPhase("working");
    try {
      if (refundOn) {
        setStep("window");
        const wd = await windowFor();
        let cur = q && isRefunded(q) ? q : null;
        if (!cur || !cur.prepared) {
          setStep("prepare");
          await api.prepareRefunded({ hourId: wd.hourId, side });
          cur = null; // re-price against the market that now exists
        }
        setStep("build");
        if (!cur || new Date(cur.expiresAt).getTime() - Date.now() < 4000) {
          const fresh = await api.refundedQuote({ hourId: wd.hourId, side, amountUsd: amount });
          if (!isRefunded(fresh) || !fresh.tradable)
            throw new DeskApiError(
              409,
              localReason(fresh.reason) ?? "Not open for trading right now.",
            );
          cur = fresh;
        }
        const built = await api.buildRefunded({
          quoteId: cur.id,
          user: w.address,
          ...(payWith ? { payWith } : {}),
        });
        if (built.preTx) {
          // The token sale didn't fit in the trade's transaction: it goes first.
          setStep("sign");
          await sendTransaction(await w.signTransaction(fromBase64(built.preTx)));
        }
        setStep("sign");
        const signed = await w.signTransaction(fromBase64(built.tx));
        setStep("send");
        const sig = await sendTransaction(signed);
        setStep("record");
        await api.positionSubmitted(built.positionId, sig).catch(() => null);
        router.push(`/app/p/${built.positionId}`);
        return;
      }
      setStep("build");
      const built = await api.buildPerp({
        symbol: m.symbol,
        side,
        marginUsd: amount,
        leverage: lev,
        user: w.address,
      });
      setStep("sign");
      const signed = await w.signTransaction(fromBase64(built.tx));
      setStep("send");
      const sig = await sendTransaction(signed);
      setStep("record");
      await api.perpSubmitted(built.tradeId, sig).catch(() => null);
      setDoneTx(sig);
      setPhase("done");
    } catch (e) {
      setFail(failText(e));
      setPhase("confirm");
      setHeld(null);
      void fetchQuote();
    }
  }

  const sideWord = side === "UP" ? "Up" : "Down";
  const name = assetName(m.symbol);

  if (phase === "done") {
    return (
      <Glass
        symbol={m.symbol}
        px={m.price}
        title="You're in"
        sub={`${m.symbol} · ${sideWord} · ${lev}×`}
      >
        <p className="confirm-copy">
          {name} {sideWord.toLowerCase()} at <span className="num">{lev}×</span> with{" "}
          <span className="num">{usd(amount)}</span>. It&apos;s under Open positions on this page,
          with a Close button.
        </p>
        {doneTx && (
          <p className="fine2">
            <a href={explorerTx(doneTx)} target="_blank" rel="noreferrer">
              View the transaction
            </a>
          </p>
        )}
        <button
          type="button"
          className="abtn abtn-line abtn-lg abtn-block"
          onClick={() => (setPhase("pick"), setHeld(null), setDoneTx(null))}
        >
          New trade
        </button>
      </Glass>
    );
  }

  if (phase !== "pick" && side) {
    const steps: { id: Step; label: string }[] = [
      ...(refundOn
        ? [
            { id: "window" as const, label: "Opening this window's refund" },
            { id: "prepare" as const, label: "Pricing your refund" },
          ]
        : []),
      { id: "build", label: "Preparing your trade" },
      { id: "sign", label: "Approve in your wallet" },
      { id: "send", label: "Sending to Solana" },
      { id: "record", label: "Recording it" },
    ];
    const copy = !q ? (
      <>Getting a fresh price…</>
    ) : isRefunded(q) ? (
      <>
        {name} {sideWord.toLowerCase()} at <span className="num">{q.leverage.toFixed(1)}×</span>,{" "}
        <span className="num">{usd(amount)}</span>. If you&apos;re liquidated,{" "}
        <span className="num sig">{usdBase(q.refund)}</span> comes back. Refund cost:{" "}
        <span className="num">{usdBase(q.refundCost)}</span>.
      </>
    ) : isPlain(q) ? (
      <>
        {name} {sideWord.toLowerCase()} at <span className="num">{q.leverage}×</span>:{" "}
        <span className="num">{usdBase(q.margin)}</span> margin, position size{" "}
        <span className="num">{usdBase(q.notional)}</span>. Liquidated at{" "}
        <span className="num">{price(q.liqPrice)}</span>, and then the margin is gone.
      </>
    ) : (
      <>{localReason(q.reason)}</>
    );
    return (
      <Glass
        symbol={m.symbol}
        px={m.price}
        title="Check and sign"
        sub={`${m.symbol} · ${sideWord} · ${usd(amount)}`}
      >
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
              <span>
                I&apos;m not in the US, the UK or Canada, and I can trade from where I am.
              </span>
            </label>
            {fail && (
              <p className="note note-bad" role="alert">
                {fail}
              </p>
            )}
            <div className="row-btns">
              <button
                type="button"
                className="abtn abtn-signal abtn-lg take"
                disabled={!attest || !w.address || !tradable(q)}
                onClick={take}
              >
                Sign ·{" "}
                <span className="num">{q && !isRefusal(q) ? usdBase(q.debit) : usd(amount)}</span>
              </button>
              <button
                type="button"
                className="abtn abtn-line abtn-lg"
                onClick={() => (setPhase("pick"), setFail(null))}
              >
                Back
              </button>
            </div>
            <p className="fine2">
              {refundOn
                ? "Your wallet shows one transaction. It opens the position and buys the refund together, or does neither."
                : "Your wallet shows one transaction. You can close the position any time from this page."}
            </p>
          </>
        )}
      </Glass>
    );
  }

  let cta: { label: string; disabled: boolean; onClick?: () => void };
  if (!side) cta = { label: "Pick Up or Down", disabled: true };
  else if (!valid) cta = { label: "Set an amount", disabled: true };
  else if (!w.address)
    cta = {
      label: "Connect a wallet to trade",
      disabled: false,
      onClick: () => w.setPickerOpen(true),
    };
  else if (qErr) cta = { label: "No price right now", disabled: true };
  else if (!q) cta = { label: "Getting a price…", disabled: true };
  else if (!tradable(q)) cta = { label: "Not open for trading", disabled: true };
  else cta = { label: "", disabled: false, onClick: () => (setFail(null), setPhase("confirm")) };
  const sk = (wd: number) =>
    valid && !qErr && !q ? <span className="sk" style={{ width: wd, height: 22 }} /> : "n/a";

  return (
    <Glass
      symbol={m.symbol}
      px={m.price}
      title={name}
      sub={`${m.symbol} · ${CLASS_LABEL[m.assetClass]} · up to ${m.maxLeverage}×`}
    >
      <div className="sides" role="group" aria-label="Side">
        <button
          type="button"
          className="side side-up"
          aria-pressed={side === "UP"}
          onClick={() => setSide("UP")}
        >
          ↑ Up
          <small>You gain if {m.symbol} rises</small>
        </button>
        <button
          type="button"
          className="side side-down"
          aria-pressed={side === "DOWN"}
          onClick={() => setSide("DOWN")}
        >
          ↓ Down
          <small>You gain if {m.symbol} falls</small>
        </button>
      </div>

      <label className="tt-switch">
        <input
          type="checkbox"
          role="switch"
          checked={refundOn}
          onChange={(e) => toggleRefund(e.target.checked)}
        />
        <span className="tt-switch-ui" aria-hidden="true" />
        <span>
          <b>Refund if liquidated</b>
          <small>
            {refundOn
              ? "Leverage is set so liquidation sits at the refund level."
              : "Off: a plain position. Liquidation loses the margin."}
          </small>
        </span>
      </label>

      <div className="field">
        <div className="field-row">
          <span className="label" id="tt-amt">
            {refundOn ? "Amount" : "Margin"}
          </span>
          <span className="fine2">
            {refundOn
              ? "What you put in. The refund comes on top if you're liquidated."
              : "What you put in. The most you can lose, plus the fee."}
          </span>
        </div>
        <div className="presets" role="group" aria-labelledby="tt-amt">
          {lim.presets.map((p) => (
            <button
              key={p}
              type="button"
              className="preset"
              aria-pressed={preset === p}
              onClick={() => (setPreset(p), setCustom(""))}
            >
              ${p}
            </button>
          ))}
          <button
            type="button"
            className="preset"
            aria-pressed={preset === null}
            onClick={() => setPreset(null)}
          >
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
                aria-invalid={!!amountErr}
                placeholder={`${lim.min} to ${lim.max}`}
                value={custom}
                onChange={(e) => setCustom(e.target.value.replace(/[^\d.]/g, ""))}
              />
            </label>
            {amountErr && <span className="field-err">{amountErr}</span>}
          </>
        )}
      </div>

      {!refundOn && (
        <div className="field">
          <div className="field-row">
            <label className="label" htmlFor="tt-lev">
              Leverage
            </label>
            <span className="num tt-levv">{lev}×</span>
          </div>
          <input
            id="tt-lev"
            className="tt-range"
            type="range"
            min={1}
            max={m.maxLeverage}
            step={1}
            value={lev}
            onChange={(e) => setLev(Number(e.target.value))}
            aria-valuetext={`${lev} times`}
          />
          <div className="tt-range-ends num">
            <span>1×</span>
            <span>{m.maxLeverage}×</span>
          </div>
        </div>
      )}

      <div className="quote" aria-live="polite" aria-busy={quoting}>
        {refundOn ? (
          <>
            <div className="qrow">
              <span className="k">
                Refund if liquidated
                <span>
                  {q && isRefunded(q)
                    ? `Refund cost ${usdBase(q.refundCost)}`
                    : "Shown before you sign"}
                </span>
              </span>
              <span className={`num v${side ? " sig" : " v-hint"}`}>
                {q && isRefunded(q) ? usdBase(q.refund) : !side ? "Pick a side" : sk(90)}
              </span>
            </div>
            <div className="qrow">
              <span className="k">Leverage, set by the desk</span>
              <span className="num v">
                {q && isRefunded(q) ? `${q.leverage.toFixed(1)}×` : side ? sk(60) : "n/a"}
              </span>
            </div>
          </>
        ) : (
          <div className="qrow">
            <span className="k">
              Position size
              <span>
                {q && isPlain(q) ? `Fee ${usdBase(q.openFee)} to open` : "Margin × leverage"}
              </span>
            </span>
            <span className="num v">
              {q && isPlain(q) ? usdBase(q.notional) : side ? sk(90) : "n/a"}
            </span>
          </div>
        )}
        <div className="qrow">
          <span className="k">
            Liquidation price
            {q && !isRefusal(q) && q.markPrice > 0 && (
              <span className="num">
                {pct(((q.liqPrice - q.markPrice) / q.markPrice) * 100, 2)} from now
              </span>
            )}
          </span>
          <span className="num v">
            {q && !isRefusal(q) ? price(q.liqPrice) : side ? sk(80) : "n/a"}
          </span>
        </div>
        <div className="qrow">
          <span className="k">Paid at open</span>
          <span className="num v">
            {q && !isRefusal(q) ? usdBase(q.debit) : usd(Number.isFinite(amount) ? amount : 0)}
          </span>
        </div>
      </div>

      {qErr && <p className="note note-warn">{qErr}</p>}
      {q && isRefusal(q) && <p className="note note-info">{localReason(q.reason)}</p>}
      {q && !isRefusal(q) && !q.tradable && (
        <p className="note note-info">{localReason(q.reason)} The numbers above are a preview.</p>
      )}
      {refundOn && win && (
        <p className="note note-info">
          This refund window runs to {clock(win.endTs)}. The trade closes by {clock(win.closeBy)} if
          it&apos;s still open, and the refund pays if any posted {m.symbol} price before then
          reaches the level{q && isRefunded(q) ? ` (${price(q.level)})` : ""}.
        </p>
      )}

      <button
        type="button"
        className="abtn abtn-signal abtn-lg abtn-block take"
        disabled={cta.disabled}
        onClick={cta.onClick}
      >
        {cta.label || (
          <>
            {sideWord} {q && isRefunded(q) ? `at ${q.leverage.toFixed(1)}×` : `at ${lev}×`} ·{" "}
            <span className="num">{usdShort(Math.round(amount * 100) / 100)}</span>
          </>
        )}
      </button>
      <div className="qmeta">
        <span>
          {refundOn
            ? "Refunded trades close at the end of their window."
            : "Stays open until you close it or it's liquidated."}
        </span>
        {q && isRefunded(q) && new Date(q.expiresAt).getTime() > now && (
          <span className="num">{Math.ceil((new Date(q.expiresAt).getTime() - now) / 1000)}s</span>
        )}
      </div>
    </Glass>
  );
}

// ─── open positions ──────────────────────────────────────────────────────────────────────

function Positions({ markets }: { markets: PerpMarket[] }) {
  const w = useWallet();
  const perps = usePerpTrades(w.address);
  const refunded = usePositions(w.address);
  const [busy, setBusy] = useState<string | null>(null);
  const [fail, setFail] = useState<{ id: string; text: string } | null>(null);
  const [covers, setCovers] = useState<CoverView[]>([]);
  const [offer, setOffer] = useState<CoverQuote | null>(null);
  useEffect(() => {
    if (!w.address) return;
    api.covers(w.address).then((r) => setCovers(r.covers)).catch(() => {});
  }, [w.address, busy]);
  if (!w.address) return null;
  const coverOf = new Map(covers.filter((c) => c.state === "OPEN").map((c) => [c.position, c]));

  async function quoteCover(id: string) {
    setBusy(id);
    setFail(null);
    try {
      const q = await api.coverQuote(id);
      if (!q.protectable) setFail({ id, text: q.reason ?? "This position can't be protected right now." });
      else setOffer(q);
    } catch (e) {
      setFail({ id, text: failText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function protect(q: CoverQuote) {
    if (!w.address || !q.quoteId) return;
    setBusy(q.tradeId);
    setFail(null);
    try {
      const { tx } = await api.buildCover(q.quoteId, w.address);
      await sendTransaction(await w.signTransaction(fromBase64(tx)));
      setOffer(null);
    } catch (e) {
      setFail({ id: q.tradeId, text: failText(e) });
    } finally {
      setBusy(null);
    }
  }
  const px = new Map(markets.map((m) => [m.symbol, m.price]));
  const livePerps = (perps.data ?? []).filter((t) => t.state === "LIVE" || t.state === "SIGNED");
  const liveRefunded = (refunded.data ?? []).filter(
    (p) => p.kind === "REFUNDED" && (p.state === "LIVE" || p.state === "SIGNED"),
  );
  const recent = (perps.data ?? [])
    .filter((t) => t.state === "CLOSED" || t.state === "LIQUIDATED")
    .slice(0, 5);

  async function close(kind: "perp" | "refunded", id: string) {
    if (!w.address) return;
    setBusy(id);
    setFail(null);
    try {
      const { tx } =
        kind === "perp"
          ? await api.closePerp(id, w.address)
          : await api.closePosition(id, w.address);
      const signed = await w.signTransaction(fromBase64(tx));
      const sig = await sendTransaction(signed);
      if (kind === "perp") await api.perpClosed(id, sig).catch(() => null);
      perps.reload();
      refunded.reload();
    } catch (e) {
      setFail({ id, text: failText(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="tt-pos" aria-label="Open positions">
      <h2 className="tbl-h">Open positions</h2>
      {livePerps.length === 0 && liveRefunded.length === 0 && (
        <p className="dim">Nothing open. Pick a market and a side to start.</p>
      )}
      <ul className="tt-pos-list">
        {livePerps.map((t) => (
          <PerpRow
            key={t.id}
            t={t}
            mark={px.get(t.symbol) ?? t.markPrice}
            busy={busy === t.id}
            onClose={() => close("perp", t.id)}
            fail={fail?.id === t.id ? fail.text : null}
            cover={coverOf.get(t.position) ?? null}
            offer={offer?.tradeId === t.id ? offer : null}
            onProtect={() => (offer?.tradeId === t.id ? protect(offer) : quoteCover(t.id))}
            onCancel={() => setOffer(null)}
          />
        ))}
        {liveRefunded.map((p) => (
          <RefundedRow
            key={p.id}
            p={p}
            busy={busy === p.id}
            onClose={() => close("refunded", p.id)}
            fail={fail?.id === p.id ? fail.text : null}
          />
        ))}
      </ul>
      {recent.length > 0 && (
        <>
          <h2 className="tbl-h">Recently closed</h2>
          <ul className="tt-pos-list">
            {recent.map((t) => (
              <li key={t.id} className="tt-pos-row">
                <span className="mrow-name">
                  <b>
                    {t.symbol} {t.side === "UP" ? "Up" : "Down"} {t.leverage}×
                  </b>
                  <span>{t.state === "LIQUIDATED" ? "Liquidated" : "Closed"}</span>
                </span>
                <span className={`num v ${t.pnl && Number(t.pnl) < 0 ? "down" : "up"}`}>
                  {t.pnl ? signedUsd(toUsd(t.pnl)) : "n/a"}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="fine2">
        Refunded trades also show in <Link href="/app/trades">Your trades</Link>.
      </p>
      <PhoenixPanel wallet={w.address} />
    </section>
  );
}

function PerpRow({
  t,
  mark,
  busy,
  onClose,
  fail,
  cover,
  offer,
  onProtect,
  onCancel,
}: {
  t: PerpTradeView;
  mark: number | null;
  busy: boolean;
  onClose: () => void;
  fail: string | null;
  cover: CoverView | null;
  offer: CoverQuote | null;
  onProtect: () => void;
  onCancel: () => void;
}) {
  const pnl = t.pnl ? toUsd(t.pnl) : null;
  return (
    <li className="tt-pos-row">
      <Ticker symbol={t.symbol} />
      <span className="mrow-name">
        <b>
          {t.symbol} {t.side === "UP" ? "Up" : "Down"} {t.leverage}×{" "}
          {cover && <span className="pill pill-live">Protected</span>}
        </b>
        <span className="num">
          {cover && <>pays {usdBase(cover.refund)} if {price(cover.level)} is hit · </>}
          {usdBase(t.margin)} margin · entry{" "}
          {t.entryPrice !== null ? price(t.entryPrice) : "confirming"} · liq{" "}
          {t.liqPrice !== null ? price(t.liqPrice) : "n/a"}
        </span>
      </span>
      <span className="tt-pos-v">
        <span className="label">Now {mark !== null ? price(mark) : ""}</span>
        <span className={`num v ${pnl === null ? "" : pnl < 0 ? "down" : "up"}`}>
          {pnl !== null ? signedUsd(pnl) : "n/a"}
        </span>
      </span>
      <button
        type="button"
        className="abtn abtn-line"
        disabled={busy || t.state !== "LIVE"}
        onClick={onClose}
      >
        {busy ? "Closing…" : "Close"}
      </button>
      {!cover && t.state === "LIVE" && (
        <button type="button" className="abtn abtn-signal" disabled={busy} onClick={onProtect}>
          {busy ? "Pricing…" : offer ? `Pay ${usdBase(offer.premium!)}` : "Protect"}
        </button>
      )}
      {offer && (
        <p className="note note-info tt-pos-fail">
          Pay {usdBase(offer.premium!)} now. If {t.symbol} touches {price(offer.level)} before{" "}
          {clock(offer.windowEnd)}, you get {usdBase(offer.refund!)}, liquidated or not. Your
          position stays yours.{" "}
          <button type="button" className="textlink" onClick={onCancel}>
            Not now
          </button>
        </p>
      )}
      {fail && (
        <p className="note note-bad tt-pos-fail" role="alert">
          {fail}
        </p>
      )}
    </li>
  );
}

function RefundedRow({
  p,
  busy,
  onClose,
  fail,
}: {
  p: PositionView;
  busy: boolean;
  onClose: () => void;
  fail: string | null;
}) {
  return (
    <li className="tt-pos-row">
      <Ticker symbol={p.symbol} />
      <span className="mrow-name">
        <b>
          <Link href={`/app/p/${p.id}`}>
            {p.symbol} {p.side === "UP" ? "Up" : "Down"}{" "}
            {p.leverage ? `${p.leverage.toFixed(1)}×` : ""}
          </Link>{" "}
          <span className="pill pill-live">Refund on</span>
        </b>
        <span className="num">
          {usdBase(p.amount)} in · refund {usdBase(p.tokens)} if liquidated · liq{" "}
          {p.liqPrice !== null ? price(p.liqPrice) : "n/a"}
        </span>
      </span>
      <span className="tt-pos-v">
        <span className="label">Level</span>
        <span className="num v">{p.level !== null ? price(p.level) : "n/a"}</span>
      </span>
      <button
        type="button"
        className="abtn abtn-line"
        disabled={busy || p.state !== "LIVE"}
        onClick={onClose}
      >
        {busy ? "Closing…" : "Close"}
      </button>
      {fail && (
        <p className="note note-bad tt-pos-fail" role="alert">
          {fail}
        </p>
      )}
    </li>
  );
}

export function TradeTabSkeleton() {
  return (
    <div className="awrap page-top" role="status" aria-label="Loading markets">
      <div className="ptitle">
        <span className="sk" style={{ width: 160, height: 40 }} />
      </div>
      <div className="mgrid tt-grid">
        <span className="sk" style={{ height: 480, borderRadius: 10 }} />
        <span className="sk" style={{ height: 520, borderRadius: 16 }} />
      </div>
    </div>
  );
}
