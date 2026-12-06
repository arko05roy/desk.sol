"use client";

import { SPOT_DEFAULTS, type StockQuote, type StockRow, type StockSide } from "@desk/shared";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { api, errorText, explorerTx } from "@/lib/api";
import { failText } from "@/lib/fail";
import { fmtTokens, price, usd, usdBase } from "@/lib/format";
import { useBalances, useStocks } from "@/lib/hooks";
import { fromBase64, sendTransaction } from "@/lib/rpc";
import { useWallet } from "@/lib/wallet";
import { Dialog } from "./Dialog";
import { EarnView } from "./EarnView";
import { assetName } from "./hour-ui";
import { brandColor, Ticker } from "./moment-ui";
import { ATTEST } from "./TradeSheet";

/**
 * Stocks tab (PRD-stocks §2.1): a swap card between USDC and the devnet test token of any of
 * the 59 Trade-tab markets, filled in one signature at the Phoenix mark ± spread. Below it:
 * what you hold and every market. Earn (the holder vault) arrives with S2.
 */

type Cls = StockRow["assetClass"];
type Step = "build" | "sign" | "send";
const CLASS_LABEL: Record<Cls, string> = {
  equities: "Stocks",
  commodities: "Commodities",
  fx: "FX",
};
const ZERO = BigInt(0);

/** "1.5" → 1_500_000n; null when not a number. */
function toBase(s: string): bigint | null {
  if (!/^\d*\.?\d*$/.test(s) || s === "" || s === ".") return null;
  const [i = "0", f = ""] = s.split(".");
  return BigInt(i || "0") * BigInt(1_000_000) + BigInt((f + "000000").slice(0, 6));
}

export function StocksTab() {
  const params = useSearchParams();
  const router = useRouter();
  const w = useWallet();
  const stocks = useStocks(w.address);
  const bal = useBalances(w.address);
  const list = useMemo(() => stocks.data?.stocks ?? [], [stocks.data]);
  const [symbol, setSymbol] = useState(
    () => (params.get("v") ?? params.get("s"))?.toUpperCase() ?? "NVDA",
  );
  const [open, setOpen] = useState(() => !!params.get("v"));
  function openVault(x: string | null) {
    if (x) setSymbol(x);
    setOpen(!!x);
    router.replace(x ? `/app/stocks?v=${x}` : "/app/stocks", { scroll: false });
    window.scrollTo({ top: 0 });
  }
  const [side, setSide] = useState<StockSide>(() =>
    params.get("side") === "sell" ? "SELL" : "BUY",
  );
  const s = list.find((x) => x.symbol === symbol) ?? null;
  const [view, setView] = useState<"trade" | "earn">(() =>
    params.get("view") === "buy" ? "trade" : "earn",
  );
  function go(next: "trade" | "earn") {
    setView(next);
    router.replace(`/app/stocks?s=${symbol}${next === "trade" ? "&view=buy" : ""}`, {
      scroll: false,
    });
  }

  function pick(next: string, nextSide?: StockSide) {
    setSymbol(next);
    if (nextSide) setSide(nextSide);
    router.replace(`/app/stocks?s=${next}&view=buy${nextSide === "SELL" ? "&side=sell" : ""}`, {
      scroll: false,
    });
    if (nextSide) window.scrollTo({ top: 0, behavior: "smooth" });
  }

  return (
    <div className="awrap page-top">
      <h1 className="sr-only">Earn</h1>
      {view === "trade" && (
      <div className="ev-top">
        <div className="sw-tabs ev-switch" role="tablist" aria-label="Earn or get test stock">
        <button type="button" role="tab" aria-selected={false} onClick={() => go("earn")}>
          Earn
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === "trade"}
          onClick={() => go("trade")}
        >
          Get test stock
          </button>
        </div>
      </div>
      )}

      {view === "earn" ? (
        <EarnView
          symbol={symbol}
          open={open}
          stocks={list}
          onOpen={openVault}
          onTestStock={() => go("trade")}
          onChanged={() => (stocks.reload(), bal.reload())}
        />
      ) : stocks.error && !stocks.data ? (
        <div className="empty" role="alert">
          <h2>Stocks didn&apos;t load.</h2>
          <p>{stocks.error}</p>
          <button type="button" className="abtn" onClick={stocks.reload}>
            Try again
          </button>
        </div>
      ) : (
        <>
          <div className="sw-stage">
            {s ? (
              <SwapCard
                key={s.symbol}
                s={s}
                list={list}
                side={side}
                setSide={setSide}
                usdc={bal.data?.usdc ?? null}
                spreadBps={stocks.data?.spreadBps ?? null}
                offHours={!!stocks.data?.offHours}
                onPick={(x) => pick(x)}
                onDone={() => (stocks.reload(), bal.reload())}
              />
            ) : (
              <span className="sk sw-card" style={{ height: 420 }} />
            )}
          </div>
          <Holdings list={list} onSell={(x) => pick(x, "SELL")} />
          <AllMarkets
            list={list}
            loading={stocks.loading && !stocks.data}
            onBuy={(x) => pick(x, "BUY")}
          />
        </>
      )}
    </div>
  );
}

// ─── swap card ───────────────────────────────────────────────────────────────────────────

function SwapCard(p: {
  s: StockRow;
  list: StockRow[];
  side: StockSide;
  setSide: (s: StockSide) => void;
  usdc: number | null;
  spreadBps: number | null;
  offHours: boolean;
  onPick: (symbol: string) => void;
  onDone: () => void;
}) {
  const { s, side } = p;
  const w = useWallet();
  const [input, setInput] = useState("");
  const [held, setHeld] = useState<{ key: string; q: StockQuote } | null>(null);
  const [qErr, setQErr] = useState<string | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [picker, setPicker] = useState(false);
  const [review, setReview] = useState(false);
  const seq = useRef(0);

  const have = BigInt(s.held ?? "0");
  const amt = side === "BUY" ? Number(input) : 0;
  const sellBase = side === "SELL" ? toBase(input) : null;
  const inputErr =
    input === ""
      ? null
      : side === "BUY"
        ? !Number.isFinite(amt) || amt < SPOT_DEFAULTS.minUsd
          ? `Minimum $${SPOT_DEFAULTS.minUsd}`
          : amt > SPOT_DEFAULTS.maxUsd
            ? `Test-network limit is $${SPOT_DEFAULTS.maxUsd.toLocaleString("en-US")}`
            : p.usdc !== null && amt > p.usdc
              ? "Not enough USDC"
              : null
        : sellBase === null || sellBase <= ZERO
          ? "Enter an amount"
          : sellBase > have
            ? `Not enough ${s.ticker}`
            : null;
  const valid = input !== "" && !inputErr;
  const key = `${side}:${input}`;
  const q = valid && held?.key === key ? held.q : null;
  const req = () =>
    side === "BUY"
      ? { symbol: s.symbol, side, amountUsd: amt }
      : { symbol: s.symbol, side, tokens: sellBase!.toString() };

  async function fetchQuote() {
    if (!valid) return null;
    const my = ++seq.current;
    setQuoting(true);
    try {
      const next = await api.stockQuote(req());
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
    if (!valid) {
      seq.current++;
      return;
    }
    const t = setTimeout(fetchQuote, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, valid]);

  useEffect(() => {
    if (!q || review) return;
    const t = setTimeout(() => document.visibilityState === "visible" && void fetchQuote(), 10_000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, review]);

  function flip() {
    p.setSide(side === "BUY" ? "SELL" : "BUY");
    setInput("");
    setHeld(null);
    setQErr(null);
  }

  // Indicative numbers from the list price while the quote loads.
  const px = s.price;
  const spread = (p.spreadBps ?? 0) / 10_000;
  const outPreview =
    q !== null
      ? side === "BUY"
        ? fmtTokens(q.tokens)
        : usdBase(q.usdc)
      : valid && px
        ? side === "BUY"
          ? (amt / (px * (1 + spread))).toLocaleString("en-US", { maximumFractionDigits: 6 })
          : usd((Number(sellBase) / 1e6) * px * (1 - spread))
        : "";
  const payWorth =
    side === "SELL" && valid && px
      ? usd((Number(sellBase) / 1e6) * px)
      : side === "BUY" && valid
        ? usd(amt)
        : "";
  const recvWorth = side === "BUY" && q && px ? usd((Number(q.tokens) / 1e6) * px) : "";

  const usdcPill = (
    <span className="sw-pill sw-pill-static">
      <span className="sw-usdc" aria-hidden="true">
        $
      </span>
      USDC
    </span>
  );
  const stockPill = (
    <button
      type="button"
      className="sw-pill"
      onClick={() => setPicker(true)}
      aria-label={`Change token, now ${s.ticker}`}
      style={{ "--brand": brandColor(s.symbol) } as CSSProperties}
    >
      <Ticker symbol={s.symbol} />
      {s.ticker}
      <span className="sw-chev" aria-hidden="true">
        ▾
      </span>
    </button>
  );

  let cta: { label: string; disabled: boolean; onClick?: () => void };
  if (!w.address)
    cta = { label: "Connect wallet", disabled: false, onClick: () => w.setPickerOpen(true) };
  else if (!s.active) cta = { label: `${s.ticker} isn't trading`, disabled: true };
  else if (input === "") cta = { label: "Enter an amount", disabled: true };
  else if (inputErr) cta = { label: inputErr, disabled: true };
  else if (qErr) cta = { label: "No price right now", disabled: true };
  else if (!q) cta = { label: "Getting a price…", disabled: true };
  else if (!q.tradable) cta = { label: q.reason ?? "Can't swap right now", disabled: true };
  else
    cta = {
      label: side === "BUY" ? `Buy ${s.ticker}` : `Sell ${s.ticker}`,
      disabled: false,
      onClick: () => setReview(true),
    };

  return (
    <section className="sw-card" aria-label="Swap">
      <div className="sw-head">
        <div className="sw-tabs" role="tablist" aria-label="Buy or sell">
          <button
            type="button"
            role="tab"
            aria-selected={side === "BUY"}
            onClick={() => side !== "BUY" && flip()}
          >
            Buy
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={side === "SELL"}
            onClick={() => side !== "SELL" && flip()}
          >
            Sell
          </button>
        </div>
        {p.spreadBps !== null && (
          <span
            className={`sw-chip num${p.offHours ? " sw-chip-warn" : ""}`}
            title={
              p.offHours
                ? "Weekend or off-hours: the price is Phoenix's order book"
                : "US session: the price is the market price"
            }
          >
            {p.offHours ? "Off-hours" : "Live"} · {(p.spreadBps / 100).toFixed(2)}% spread
          </span>
        )}
      </div>

      <div className="sw-box">
        <div className="sw-row">
          <span className="sw-k">You pay</span>
        </div>
        <div className="sw-row">
          <input
            className="sw-amt num"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            aria-label={side === "BUY" ? "USDC to pay" : `${s.ticker} to sell`}
            aria-invalid={!!inputErr}
            value={input}
            onChange={(e) => setInput(e.target.value.replace(",", ".").replace(/[^\d.]/g, ""))}
          />
          {side === "BUY" ? usdcPill : stockPill}
        </div>
        <div className="sw-row sw-sub num">
          <span>{payWorth}</span>
          {w.address && (
            <span>
              Balance{" "}
              {side === "BUY"
                ? p.usdc !== null
                  ? p.usdc.toLocaleString("en-US", { maximumFractionDigits: 2 })
                  : "…"
                : fmtTokens(have)}
              {side === "SELL" && have > ZERO && (
                <button
                  type="button"
                  className="sw-max"
                  onClick={() => setInput((Number(have) / 1e6).toString())}
                >
                  Max
                </button>
              )}
              {side === "BUY" && p.usdc !== null && p.usdc >= SPOT_DEFAULTS.minUsd && (
                <button
                  type="button"
                  className="sw-max"
                  onClick={() =>
                    setInput(Math.floor(Math.min(p.usdc!, SPOT_DEFAULTS.maxUsd) * 100) / 100 + "")
                  }
                >
                  Max
                </button>
              )}
            </span>
          )}
        </div>
        {side === "BUY" && input === "" && (
          <div className="sw-presets">
            {SPOT_DEFAULTS.presetsUsd.map((v) => (
              <button
                key={v}
                type="button"
                className="sw-preset num"
                onClick={() => setInput(String(v))}
              >
                ${v}
              </button>
            ))}
          </div>
        )}
      </div>

      <button
        type="button"
        className="sw-flip"
        onClick={flip}
        aria-label={side === "BUY" ? "Switch to selling" : "Switch to buying"}
      >
        ↓
      </button>

      <div className="sw-box sw-box-out">
        <div className="sw-row">
          <span className="sw-k">You receive</span>
        </div>
        <div className="sw-row">
          <span
            className={`sw-amt num${q ? "" : " sw-amt-dim"}`}
            aria-live="polite"
            aria-busy={quoting}
          >
            {outPreview || "0"}
          </span>
          {side === "BUY" ? stockPill : usdcPill}
        </div>
        <div className="sw-row sw-sub num">
          <span>{recvWorth}</span>
          {side === "BUY" && w.address && <span>Balance {fmtTokens(have)}</span>}
        </div>
      </div>

      {q && (
        <details className="sw-details">
          <summary>
            <span className="num">
              1 {s.ticker} = {price(q.fillPrice)}
            </span>
            <span className="dim">Details</span>
          </summary>
          <dl>
            <div>
              <dt>Phoenix price</dt>
              <dd className="num">{price(q.markPrice)}</dd>
            </div>
            <div>
              <dt>Spread</dt>
              <dd className="num">{(q.spreadBps / 100).toFixed(2)}%</dd>
            </div>
            <div>
              <dt>Minimum {side === "BUY" ? "received" : "paid out"}</dt>
              <dd className="num">
                {side === "BUY" ? `${fmtTokens(q.minOut)} ${s.ticker}` : usdBase(q.minOut)}
              </dd>
            </div>
            <div>
              <dt>Price source</dt>
              <dd>{q.offHours ? "Phoenix order book (off-hours)" : "Phoenix mark"}</dd>
            </div>
          </dl>
        </details>
      )}
      {qErr && <p className="note note-warn">{qErr}</p>}

      <button
        type="button"
        className="abtn abtn-signal abtn-lg abtn-block sw-cta"
        disabled={cta.disabled}
        onClick={cta.onClick}
      >
        {cta.label}
      </button>
      <p className="fine2 sw-fine">
        {s.ticker} is a test token on Solana devnet.{" "}
        {s.mainnet && s.mainnet !== "none"
          ? `On mainnet: ${s.mainnet}.`
          : s.mainnet === "none"
            ? "No real tokenized version exists yet."
            : "Not a real share."}
      </p>

      <TokenPicker
        open={picker}
        onClose={() => setPicker(false)}
        list={p.list}
        current={s.symbol}
        onPick={(x) => (setPicker(false), setInput(""), p.onPick(x))}
      />
      {review && q && (
        <Review
          s={s}
          side={side}
          q={q}
          req={req}
          onClose={() => setReview(false)}
          onDone={() => {
            setInput("");
            setHeld(null);
            p.onDone();
          }}
        />
      )}
    </section>
  );
}

// ─── token picker ────────────────────────────────────────────────────────────────────────

function TokenPicker({
  open,
  onClose,
  list,
  current,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  list: StockRow[];
  current: string;
  onPick: (s: string) => void;
}) {
  const [q, setQ] = useState("");
  const [cls, setCls] = useState<Cls | "all">("all");
  const needle = q.trim().toLowerCase();
  const shown = list
    .filter(
      (x) =>
        (cls === "all" || x.assetClass === cls) &&
        (!needle ||
          x.symbol.toLowerCase().includes(needle) ||
          assetName(x.symbol).toLowerCase().includes(needle)),
    )
    .sort(
      (a, b) =>
        Number(BigInt(b.held ?? "0") > ZERO) - Number(BigInt(a.held ?? "0") > ZERO) ||
        a.symbol.localeCompare(b.symbol),
    );
  return (
    <Dialog open={open} onClose={onClose} title="Select a token">
      <input
        className="tt-search"
        type="search"
        placeholder={`Search ${list.length} tokens`}
        aria-label="Search tokens"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        autoFocus
      />
      <div className="sw-cls" role="group" aria-label="Asset class">
        {(["all", "equities", "commodities", "fx"] as const).map((c) => (
          <button
            key={c}
            type="button"
            className="sw-preset"
            aria-pressed={cls === c}
            onClick={() => setCls(c)}
          >
            {c === "all" ? "All" : CLASS_LABEL[c]}
          </button>
        ))}
      </div>
      <ul className="sw-list" role="listbox" aria-label="Tokens">
        {shown.map((x) => {
          const h = BigInt(x.held ?? "0");
          return (
            <li key={x.symbol}>
              <button
                type="button"
                role="option"
                aria-selected={x.symbol === current}
                className="sw-item"
                onClick={() => onPick(x.symbol)}
              >
                <Ticker symbol={x.symbol} />
                <span className="mrow-name">
                  <b>{assetName(x.symbol)}</b>
                  <span className="num">{x.ticker}</span>
                </span>
                <span className="sw-item-r num">
                  <span>{x.price !== null ? price(x.price) : "n/a"}</span>
                  {h > ZERO && <small>{fmtTokens(h)} held</small>}
                </span>
              </button>
            </li>
          );
        })}
        {shown.length === 0 && <li className="tt-none">No token matches “{q}”.</li>}
      </ul>
    </Dialog>
  );
}

// ─── review and sign ─────────────────────────────────────────────────────────────────────

function Review({
  s,
  side,
  q: q0,
  req,
  onClose,
  onDone,
}: {
  s: StockRow;
  side: StockSide;
  q: StockQuote;
  req: () => { symbol: string; side: StockSide; amountUsd?: number; tokens?: string };
  onClose: () => void;
  onDone: () => void;
}) {
  const w = useWallet();
  const [q, setQ] = useState(q0);
  const [phase, setPhase] = useState<"review" | "working" | "done">("review");
  const [step, setStep] = useState<Step>("build");
  const [fail, setFail] = useState<string | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  const [attest, setAttest] = useState(
    () => typeof window !== "undefined" && localStorage.getItem(ATTEST) === "1",
  );

  async function sign() {
    if (!w.address) return;
    setFail(null);
    setPhase("working");
    try {
      setStep("build");
      const built = await api.buildStock({ ...req(), user: w.address });
      setQ(built.quote);
      setStep("sign");
      const signed = await w.signTransaction(fromBase64(built.tx));
      setStep("send");
      setTx(await sendTransaction(signed));
      setPhase("done");
      onDone();
    } catch (e) {
      setFail(failText(e));
      setPhase("review");
    }
  }

  const pay = side === "BUY" ? `${usdBase(q.usdc)}` : `${fmtTokens(q.tokens)} ${s.ticker}`;
  const get = side === "BUY" ? `${fmtTokens(q.tokens)} ${s.ticker}` : usdBase(q.usdc);
  const steps: { id: Step; label: string }[] = [
    { id: "build", label: "Preparing it" },
    { id: "sign", label: "Approve in your wallet" },
    { id: "send", label: "Sending to Solana" },
  ];

  return (
    <Dialog
      open
      onClose={phase === "working" ? () => {} : onClose}
      title={phase === "done" ? "Swap done" : "Review swap"}
    >
      <div className="sw-review">
        <div className="sw-rv-line">
          <span className="sw-k">{phase === "done" ? "You paid" : "You pay"}</span>
          <span className="sw-rv-amt num">{pay}</span>
        </div>
        <div className="sw-rv-line">
          <span className="sw-k">{phase === "done" ? "You got" : "You receive"}</span>
          <span className="sw-rv-amt num sig">{get}</span>
        </div>
      </div>
      {phase !== "done" && (
        <dl className="sw-dl">
          <div>
            <dt>Price</dt>
            <dd className="num">
              1 {s.ticker} = {price(q.fillPrice)}
            </dd>
          </div>
          <div>
            <dt>Spread</dt>
            <dd className="num">{(q.spreadBps / 100).toFixed(2)}%</dd>
          </div>
          <div>
            <dt>Minimum {side === "BUY" ? "received" : "paid out"}</dt>
            <dd className="num">
              {side === "BUY" ? `${fmtTokens(q.minOut)} ${s.ticker}` : usdBase(q.minOut)}
            </dd>
          </div>
        </dl>
      )}
      <p className="fine2 num">{q.priceLabel}</p>

      {phase === "working" && (
        <ol className="steps" aria-live="polite">
          {steps.map((x, i) => {
            const at = steps.findIndex((y) => y.id === step);
            return (
              <li key={x.id} data-s={i < at ? "done" : i === at ? "now" : "next"}>
                {x.label}
              </li>
            );
          })}
        </ol>
      )}

      {phase === "review" && (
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
          <button
            type="button"
            className="abtn abtn-signal abtn-lg abtn-block"
            disabled={!attest || !w.address}
            onClick={sign}
          >
            Confirm {side === "BUY" ? "buy" : "sell"}
          </button>
          <p className="fine2">
            One transaction. If the price moves more than 1% before it lands, it fails and nothing
            is charged.
          </p>
        </>
      )}

      {phase === "done" && (
        <>
          {tx && (
            <p className="fine2">
              <a href={explorerTx(tx)} target="_blank" rel="noreferrer">
                View the transaction
              </a>
            </p>
          )}
          <button type="button" className="abtn abtn-line abtn-lg abtn-block" onClick={onClose}>
            Close
          </button>
        </>
      )}
    </Dialog>
  );
}

// ─── your stocks + all markets ───────────────────────────────────────────────────────────

function Holdings({ list, onSell }: { list: StockRow[]; onSell: (s: string) => void }) {
  const w = useWallet();
  const mine = list.filter((x) => x.held && x.held !== "0");
  if (!w.address) return null;
  const total = mine.reduce((t, x) => t + (x.price ? (Number(x.held) / 1e6) * x.price : 0), 0);
  return (
    <section className="sw-sec" aria-label="Your stocks">
      <div className="sw-sec-h">
        <h2 className="tbl-h">Your stocks</h2>
        {mine.length > 0 && <span className="num dim">Worth {usd(total)}</span>}
      </div>
      {mine.length === 0 ? (
        <p className="dim">Nothing yet. What you buy shows here.</p>
      ) : (
        <ul className="tt-pos-list">
          {mine.map((x) => (
            <li key={x.symbol} className="tt-pos-row">
              <Ticker symbol={x.symbol} />
              <span className="mrow-name">
                <b>
                  {fmtTokens(x.held)} {x.ticker}
                </b>
                <span>{assetName(x.symbol)} · holding</span>
              </span>
              <span className="tt-pos-v">
                <span className="label">Worth now</span>
                <span className="num v">
                  {x.price !== null ? usd((Number(x.held) / 1e6) * x.price) : "n/a"}
                </span>
              </span>
              <button type="button" className="abtn abtn-line" onClick={() => onSell(x.symbol)}>
                Sell
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function AllMarkets({
  list,
  loading,
  onBuy,
}: {
  list: StockRow[];
  loading: boolean;
  onBuy: (s: string) => void;
}) {
  const [cls, setCls] = useState<Cls | "all">("all");
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = list.filter(
    (x) =>
      (cls === "all" || x.assetClass === cls) &&
      (!needle ||
        x.symbol.toLowerCase().includes(needle) ||
        assetName(x.symbol).toLowerCase().includes(needle)),
  );
  return (
    <section className="sw-sec" aria-label="All tokens">
      <div className="sw-sec-h">
        <h2 className="tbl-h">All tokens</h2>
        <div className="tt-filter sw-filter">
          <input
            className="tt-search"
            type="search"
            placeholder={`Search ${list.length || 59}`}
            aria-label="Search tokens"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <div className="htabs sw-htabs" role="tablist" aria-label="Asset class">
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
      </div>
      <div className="sw-table" role="table" aria-label="Tokens">
        <div className="sw-tr sw-th" role="row">
          <span role="columnheader">Token</span>
          <span role="columnheader">Price</span>
          <span role="columnheader">You hold</span>
          <span role="columnheader">On mainnet</span>
          <span role="columnheader">
            <span className="sr-only">Action</span>
          </span>
        </div>
        {loading &&
          [0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="sw-tr" aria-hidden="true">
              <span className="sk" style={{ height: 32, gridColumn: "1 / -1" }} />
            </div>
          ))}
        {shown.map((x) => (
          <div
            key={x.symbol}
            className="sw-tr"
            role="row"
            style={{ "--brand": brandColor(x.symbol) } as CSSProperties}
          >
            <span role="cell" className="sw-tok">
              <Ticker symbol={x.symbol} />
              <span className="mrow-name">
                <b>{assetName(x.symbol)}</b>
                <span className="num">{x.ticker}</span>
              </span>
            </span>
            <span role="cell" className="num">
              {x.price !== null ? price(x.price) : "n/a"}
              {!x.fresh && <span className="pill pill-wait">Paused</span>}
            </span>
            <span role="cell" className="num">
              {x.held && x.held !== "0" ? fmtTokens(x.held) : <span className="dim">–</span>}
            </span>
            <span role="cell" className="dim sw-mainnet">
              {x.mainnet === "none" ? "None yet" : (x.mainnet ?? "–")}
            </span>
            <span role="cell">
              <button
                type="button"
                className="abtn abtn-line sw-buy"
                onClick={() => onBuy(x.symbol)}
                disabled={!x.active}
              >
                Buy
              </button>
            </span>
          </div>
        ))}
        {!loading && shown.length === 0 && <p className="tt-none">No token matches “{q}”.</p>}
      </div>
    </section>
  );
}

export function StocksTabSkeleton() {
  return (
    <div className="awrap page-top" role="status" aria-label="Loading stocks">
      <div className="ptitle">
        <span className="sk" style={{ width: 160, height: 40 }} />
      </div>
      <div className="sw-stage">
        <span className="sk sw-card" style={{ height: 420 }} />
      </div>
    </div>
  );
}
