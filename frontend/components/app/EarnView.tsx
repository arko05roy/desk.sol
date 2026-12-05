"use client";

import type { EarnAction, EarnBuildResponse, EarnVault, StockRow } from "@desk/shared";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { api, errorText, explorerTx } from "@/lib/api";
import { failText } from "@/lib/fail";
import { apr, fmtTokens, price, signedUsd, toUsd, usd, usdBase } from "@/lib/format";
import { useEarn } from "@/lib/hooks";
import { fromBase64, sendTransaction } from "@/lib/rpc";
import { useWallet } from "@/lib/wallet";
import { Dialog } from "./Dialog";
import { assetName } from "./hour-ui";
import { brandColor, Ticker } from "./moment-ui";
import { ATTEST } from "./TradeSheet";

/**
 * Earn (PRD-stocks §2.2): put a held test token in its symbol's holder vault. The vault
 * shorts the same amount on the sim, so the holder keeps no price exposure while earning,
 * and earns the funding a short collects, plus (S3) the refund costs traders pay.
 */

const ZERO = BigInt(0);
const PCTS = [25, 50, 100] as const;
type Step = "build" | "sign" | "send";

export function EarnView({
  symbol,
  stocks,
  onPick,
  onChanged,
}: {
  symbol: string;
  stocks: StockRow[];
  onPick: (s: string) => void;
  onChanged: () => void;
}) {
  const w = useWallet();
  const earn = useEarn(w.address);
  const vaults = useMemo(() => earn.data?.vaults ?? [], [earn.data]);
  const v = vaults.find((x) => x.symbol === symbol) ?? null;
  const s = stocks.find((x) => x.symbol === symbol) ?? null;
  const t = earn.data?.totals;

  if (earn.error && !earn.data) {
    return (
      <div className="empty" role="alert">
        <h2>Earn didn&apos;t load.</h2>
        <p>{earn.error}</p>
        <button type="button" className="abtn" onClick={earn.reload}>
          Try again
        </button>
      </div>
    );
  }

  return (
    <>
      <p className="ev-pitch">
        Your stock earns while it backs refunds. You keep the stock. Earnings: funding from shorting
        it on Phoenix, plus refund costs. If many traders are refunded at once, you can earn less,
        or lose some.
      </p>
      <div className="ev-stats" aria-label="All vaults">
        <Stat k="In Earn" v={t ? usdBase(t.depositsUsd) : null} />
        <Stat
          k="Funding earned"
          v={t ? signedUsd(toUsd(t.fundingTotal)) : null}
          tone={t && BigInt(t.fundingTotal) < ZERO ? "down" : "up"}
        />
        <Stat k="Refund costs earned" v={t ? usdBase(t.refundFeesTotal) : null} />
        <Stat k="Refunds paid" v={t ? usdBase(t.refundsPaidTotal) : null} />
        <Stat
          k="Net so far"
          v={t ? signedUsd(toUsd(t.net)) : null}
          tone={t && BigInt(t.net) < ZERO ? "down" : "up"}
        />
      </div>

      <div className="ev-grid">
        {v && s ? (
          <EarnCard
            key={v.symbol}
            v={v}
            s={s}
            vaults={vaults}
            stocks={stocks}
            onPick={onPick}
            onDone={() => (earn.reload(), onChanged())}
          />
        ) : (
          <span className="sk sw-card" style={{ height: 420 }} />
        )}
        {v ? (
          <VaultPanel v={v} />
        ) : (
          <span className="sk" style={{ height: 420, borderRadius: 16 }} />
        )}
      </div>

      <VaultTable
        vaults={vaults}
        stocks={stocks}
        loading={earn.loading && !earn.data}
        current={symbol}
        onPick={onPick}
      />
    </>
  );
}

function Stat({ k, v, tone }: { k: string; v: string | null; tone?: "up" | "down" | null }) {
  return (
    <div className="ev-stat">
      <span className="label">{k}</span>
      {v === null ? (
        <span className="sk" style={{ width: 80, height: 26 }} />
      ) : (
        <span className={`num ev-stat-v ${tone ?? ""}`}>{v}</span>
      )}
    </div>
  );
}

// ─── deposit / withdraw card ─────────────────────────────────────────────────────────────

function EarnCard({
  v,
  s,
  vaults,
  stocks,
  onPick,
  onDone,
}: {
  v: EarnVault;
  s: StockRow;
  vaults: EarnVault[];
  stocks: StockRow[];
  onPick: (s: string) => void;
  onDone: () => void;
}) {
  const w = useWallet();
  const earning = v.you !== null;
  const have = BigInt(s.held ?? "0");
  const [action, setAction] = useState<EarnAction>(
    have > ZERO || !earning ? "DEPOSIT" : "WITHDRAW",
  );
  const [pct, setPct] = useState<number>(100);
  const [preview, setPreview] = useState<{ key: string; r: EarnBuildResponse } | null>(null);
  const [pErr, setPErr] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [review, setReview] = useState(false);
  const seq = useRef(0);

  const tokens = action === "DEPOSIT" ? (have * BigInt(pct)) / BigInt(100) : ZERO;
  const valid = !!w.address && (action === "DEPOSIT" ? tokens > ZERO : earning);
  const key = `${action}:${pct}:${s.held}:${v.you?.shares ?? ""}`;
  const r = valid && preview?.key === key ? preview.r : null;
  const req = () =>
    action === "DEPOSIT"
      ? { symbol: v.symbol, action, tokens: tokens.toString(), user: w.address! }
      : { symbol: v.symbol, action, pct, user: w.address! };

  useEffect(() => {
    if (!valid) return;
    const my = ++seq.current;
    const t = setTimeout(async () => {
      try {
        const next = await api.buildEarn({ ...req(), preview: true });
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

  let cta: { label: string; disabled: boolean; onClick?: () => void };
  if (!w.address)
    cta = { label: "Connect wallet", disabled: false, onClick: () => w.setPickerOpen(true) };
  else if (action === "DEPOSIT" && have === ZERO)
    cta = { label: `Buy ${s.ticker} first`, disabled: true };
  else if (action === "WITHDRAW" && !earning)
    cta = { label: `No ${s.ticker} earning`, disabled: true };
  else if (pErr) cta = { label: "No price right now", disabled: true };
  else if (!r) cta = { label: "Getting a price…", disabled: true };
  else if (!r.tradable) cta = { label: r.reason ?? "Not right now", disabled: true };
  else
    cta = {
      label: action === "DEPOSIT" ? `Earn with ${fmtTokens(tokens)} ${s.ticker}` : "Withdraw",
      disabled: false,
      onClick: () => setReview(true),
    };

  return (
    <section className="sw-card" aria-label="Earn">
      <div className="sw-head">
        <div className="sw-tabs" role="tablist" aria-label="Earn or withdraw">
          <button
            type="button"
            role="tab"
            aria-selected={action === "DEPOSIT"}
            onClick={() => (setAction("DEPOSIT"), setPct(100))}
          >
            Earn
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={action === "WITHDRAW"}
            onClick={() => (setAction("WITHDRAW"), setPct(100))}
          >
            Withdraw
          </button>
        </div>
        <span className="sw-chip num" title="Phoenix funding on this market right now, annualised">
          Funding now {apr(v.fundingNowApr)}
        </span>
      </div>

      <div className="sw-box">
        <div className="sw-row">
          <span className="sw-k">{action === "DEPOSIT" ? "Put to Earn" : "Take out"}</span>
          <span className="sw-k num">
            {action === "DEPOSIT"
              ? `You hold ${fmtTokens(have)}`
              : v.you
                ? `Earning ${usdBase(v.you.value)}`
                : "Nothing earning"}
          </span>
        </div>
        <div className="sw-row">
          <span className="sw-amt num">
            {action === "DEPOSIT"
              ? fmtTokens(tokens)
              : r
                ? usdBase(r.value)
                : v.you
                  ? usd((toUsd(v.you.value) * pct) / 100)
                  : "$0"}
          </span>
          <button
            type="button"
            className="sw-pill"
            onClick={() => setPicker(true)}
            aria-label={`Change vault, now ${s.ticker}`}
            style={{ "--brand": brandColor(s.symbol) } as CSSProperties}
          >
            <Ticker symbol={s.symbol} />
            {s.ticker}
            <span className="sw-chev" aria-hidden="true">
              ▾
            </span>
          </button>
        </div>
        <div className="sw-presets">
          {PCTS.map((p) => (
            <button
              key={p}
              type="button"
              className="sw-preset num"
              aria-pressed={pct === p}
              onClick={() => setPct(p)}
            >
              {p === 100 ? "All" : `${p}%`}
            </button>
          ))}
        </div>
      </div>

      <div className="ev-preview" aria-live="polite">
        {action === "DEPOSIT" ? (
          <>
            <Row k="Worth now" v={r ? usdBase(r.value) : null} />
            <Row k="While earning" v="Price moves hedged" />
            <Row k="Earns" v={`Funding ${apr(v.fundingNowApr)} now`} />
          </>
        ) : (
          <>
            <Row k="You get back" v={r ? `${fmtTokens(r.tokens)} ${s.ticker}` : null} />
            <Row k="Plus" v={r ? usdBase(r.usdc) : null} />
            <Row
              k="Earned so far"
              v={v.you ? signedUsd(toUsd(v.you.earned)) : "n/a"}
              tone={v.you && BigInt(v.you.earned) < ZERO ? "down" : "up"}
            />
          </>
        )}
      </div>
      {pErr && <p className="note note-warn">{pErr}</p>}

      <button
        type="button"
        className="abtn abtn-signal abtn-lg abtn-block sw-cta"
        disabled={cta.disabled}
        onClick={cta.onClick}
      >
        {cta.label}
      </button>
      <p className="fine2 sw-fine">
        {action === "DEPOSIT"
          ? "While earning, your token's price moves are hedged: the vault shorts the same amount. Withdraw any time."
          : "Your own tokens come back first. Earnings come as USDC; a loss comes out of the tokens."}
      </p>

      <VaultPicker
        open={picker}
        onClose={() => setPicker(false)}
        vaults={vaults}
        stocks={stocks}
        current={v.symbol}
        onPick={(x) => (setPicker(false), onPick(x))}
      />
      {review && r && (
        <EarnReview
          v={v}
          s={s}
          action={action}
          r={r}
          req={req}
          onClose={() => setReview(false)}
          onDone={() => {
            setPreview(null);
            onDone();
          }}
        />
      )}
    </section>
  );
}

function Row({ k, v, tone }: { k: string; v: string | null; tone?: "up" | "down" | null }) {
  return (
    <div className="ev-row">
      <span className="dim">{k}</span>
      {v === null ? (
        <span className="sk" style={{ width: 80, height: 18 }} />
      ) : (
        <span className={`num ${tone ?? ""}`}>{v}</span>
      )}
    </div>
  );
}

function VaultPicker({
  open,
  onClose,
  vaults,
  stocks,
  current,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  vaults: EarnVault[];
  stocks: StockRow[];
  current: string;
  onPick: (s: string) => void;
}) {
  const [q, setQ] = useState("");
  const held = new Map(stocks.map((x) => [x.symbol, BigInt(x.held ?? "0")]));
  const needle = q.trim().toLowerCase();
  const rank = (x: EarnVault) => (x.you ? 2 : 0) + ((held.get(x.symbol) ?? ZERO) > ZERO ? 1 : 0);
  const shown = vaults
    .filter(
      (x) =>
        !needle ||
        x.symbol.toLowerCase().includes(needle) ||
        assetName(x.symbol).toLowerCase().includes(needle),
    )
    .sort((a, b) => rank(b) - rank(a) || a.symbol.localeCompare(b.symbol));
  return (
    <Dialog open={open} onClose={onClose} title="Select a vault">
      <input
        className="tt-search"
        type="search"
        placeholder={`Search ${vaults.length} vaults`}
        aria-label="Search vaults"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        autoFocus
      />
      <ul className="sw-list" role="listbox" aria-label="Vaults">
        {shown.map((x) => {
          const h = held.get(x.symbol) ?? ZERO;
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
                  <span className="num">
                    {x.ticker} · funding {apr(x.fundingNowApr)}
                  </span>
                </span>
                <span className="sw-item-r num">
                  <span>
                    {x.you ? usdBase(x.you.value) : h > ZERO ? `${fmtTokens(h)} held` : ""}
                  </span>
                  {x.you && <small>earning</small>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}

function EarnReview({
  v,
  s,
  action,
  r: r0,
  req,
  onClose,
  onDone,
}: {
  v: EarnVault;
  s: StockRow;
  action: EarnAction;
  r: EarnBuildResponse;
  req: () => { symbol: string; action: EarnAction; tokens?: string; pct?: number; user: string };
  onClose: () => void;
  onDone: () => void;
}) {
  const w = useWallet();
  const [r, setR] = useState(r0);
  const [phase, setPhase] = useState<"review" | "working" | "done">("review");
  const [step, setStep] = useState<Step>("build");
  const [fail, setFail] = useState<string | null>(null);
  const [tx, setTx] = useState<string | null>(null);
  const [attest, setAttest] = useState(
    () => typeof window !== "undefined" && localStorage.getItem(ATTEST) === "1",
  );

  async function sign() {
    setFail(null);
    setPhase("working");
    try {
      setStep("build");
      const built = await api.buildEarn(req());
      if (!built.tx) throw new Error(built.reason ?? "Not right now.");
      setR(built);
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

  const steps: { id: Step; label: string }[] = [
    { id: "build", label: "Preparing it" },
    { id: "sign", label: "Approve in your wallet" },
    { id: "send", label: "Sending to Solana" },
  ];
  const deposit = action === "DEPOSIT";
  return (
    <Dialog
      open
      onClose={phase === "working" ? () => {} : onClose}
      title={
        phase === "done"
          ? deposit
            ? `Your ${s.ticker} is earning`
            : "Withdrawn"
          : deposit
            ? "Review: Earn"
            : "Review: Withdraw"
      }
    >
      <div className="sw-review">
        {deposit ? (
          <>
            <div className="sw-rv-line">
              <span className="sw-k">Put to Earn</span>
              <span className="sw-rv-amt num">
                {fmtTokens(r.tokens)} {s.ticker}
              </span>
            </div>
            <div className="sw-rv-line">
              <span className="sw-k">Worth now</span>
              <span className="sw-rv-amt num sig">{usdBase(r.value)}</span>
            </div>
          </>
        ) : (
          <>
            <div className="sw-rv-line">
              <span className="sw-k">You get</span>
              <span className="sw-rv-amt num sig">
                {fmtTokens(r.tokens)} {s.ticker}
              </span>
            </div>
            <div className="sw-rv-line">
              <span className="sw-k">Plus</span>
              <span className="sw-rv-amt num">{usdBase(r.usdc)}</span>
            </div>
          </>
        )}
      </div>
      {phase !== "done" && (
        <p className="fine2">
          {deposit
            ? `While earning, ${s.ticker}'s price moves are hedged: the vault shorts the same amount on the perp sim within a minute. Funding on ${v.symbol} is ${apr(v.fundingNowApr)} right now and can turn negative.`
            : "Your own tokens come back first; earnings come as USDC. The vault shrinks its short on the next tick."}
        </p>
      )}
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
            disabled={!attest}
            onClick={sign}
          >
            Confirm
          </button>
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

// ─── vault screen ────────────────────────────────────────────────────────────────────────

function VaultPanel({ v }: { v: EarnVault }) {
  const drift = v.hedgeDriftBps;
  const hedged = BigInt(v.tokens) === ZERO ? null : drift <= 200;
  return (
    <section className="ev-panel" aria-label={`${v.ticker} vault`}>
      <div className="ev-panel-h">
        <Ticker symbol={v.symbol} />
        <div>
          <h2>{v.ticker} vault</h2>
          <span className="dim">Who pays the refund: these holders.</span>
        </div>
        {hedged !== null && (
          <span className={`pill ${hedged ? "pill-live" : "pill-wait"}`}>
            {hedged ? "Hedged" : "Rebalancing"}
          </span>
        )}
      </div>
      <dl className="ev-dl">
        <Item k="Deposits" v={`${fmtTokens(v.tokens)} ${v.ticker}`} sub={usdBase(v.tokensUsd)} />
        <Item
          k="Hedge (short on the sim)"
          v={BigInt(v.shortNotional) > ZERO ? usdBase(v.shortNotional) : "none"}
          sub={
            v.shortEntry !== null
              ? `entry ${price(v.shortEntry)} · ${(drift / 100).toFixed(1)}% off`
              : undefined
          }
        />
        <Item k="USDC buffer" v={usdBase(v.buffer)} sub="margin + refund liquidity" />
        <Item k="In refund markets" v={usdBase(v.seededOut)} sub="backing open refunds now" />
        <Item
          k="Funding earned"
          v={signedUsd(toUsd(v.fundingTotal))}
          tone={BigInt(v.fundingTotal) < ZERO ? "down" : "up"}
          sub={`now ${apr(v.fundingNowApr)}`}
        />
        <Item k="Refund costs earned" v={usdBase(v.refundFeesTotal)} />
        <Item k="Refunds paid" v={usdBase(v.refundsPaidTotal)} />
        <Item k="Hedge fees" v={usdBase(v.feesTotal)} />
        <Item
          k="Net so far"
          v={signedUsd(toUsd(v.net))}
          tone={BigInt(v.net) < ZERO ? "down" : "up"}
        />
        <Item
          k="APY so far"
          v={v.apySoFar !== null ? apr(v.apySoFar) : "too early"}
          sub={`since ${new Date(v.createdAt).toLocaleDateString()}`}
        />
        <Item
          k="Backtest APY (90 days)"
          v={v.backtestApy !== null ? `${(v.backtestApy * 100).toFixed(1)}%` : "n/a"}
          sub="past data, not a promise"
        />
      </dl>
      {v.backtestApy !== null && (
        <p className="fine2">
          Backtest: the last 90 days of Phoenix data, on $5,000 deposited. Funding the short earned,
          plus refund costs minus refunds paid (one $10 refund per side every 4 hours, priced as
          today), minus hedge fees. Past results don&apos;t predict future ones; you can earn less
          or lose some.
        </p>
      )}
      {v.you && (
        <div className="ev-you">
          <span className="label">You</span>
          <span className="num">
            {usdBase(v.you.value)} earning · {signedUsd(toUsd(v.you.earned))} so far
          </span>
        </div>
      )}
      <p className="fine2">
        Funding on devnet is the Phoenix rate applied to the vault&apos;s short and paid by the desk
        each hour, since the perp sim has no funding. On mainnet it comes from Phoenix.
      </p>
    </section>
  );
}

function Item({ k, v, sub, tone }: { k: string; v: string; sub?: string; tone?: "up" | "down" }) {
  return (
    <div>
      <dt>{k}</dt>
      <dd className={`num ${tone ?? ""}`}>
        {v}
        {sub && <small>{sub}</small>}
      </dd>
    </div>
  );
}

function VaultTable({
  vaults,
  stocks,
  loading,
  current,
  onPick,
}: {
  vaults: EarnVault[];
  stocks: StockRow[];
  loading: boolean;
  current: string;
  onPick: (s: string) => void;
}) {
  const held = new Map(stocks.map((x) => [x.symbol, BigInt(x.held ?? "0")]));
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = vaults.filter(
    (x) =>
      !needle ||
      x.symbol.toLowerCase().includes(needle) ||
      assetName(x.symbol).toLowerCase().includes(needle),
  );
  return (
    <section className="sw-sec" aria-label="All vaults">
      <div className="sw-sec-h">
        <h2 className="tbl-h">All vaults</h2>
        <input
          className="tt-search"
          type="search"
          placeholder={`Search ${vaults.length || 59}`}
          aria-label="Search vaults"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <div className="sw-table" role="table" aria-label="Vaults">
        <div className="sw-tr sw-th" role="row">
          <span role="columnheader">Vault</span>
          <span role="columnheader">Deposits</span>
          <span role="columnheader">Funding now</span>
          <span role="columnheader">You</span>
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
        {shown.map((x) => {
          const h = held.get(x.symbol) ?? ZERO;
          return (
            <div
              key={x.symbol}
              className={`sw-tr${x.symbol === current ? " ev-cur" : ""}`}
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
                {BigInt(x.tokensUsd) > ZERO ? usdBase(x.tokensUsd) : <span className="dim">–</span>}
              </span>
              <span
                role="cell"
                className={`num ${x.fundingNowApr !== null && x.fundingNowApr < 0 ? "down" : ""}`}
              >
                {apr(x.fundingNowApr)}
              </span>
              <span role="cell" className="num">
                {x.you ? (
                  usdBase(x.you.value)
                ) : h > ZERO ? (
                  <span className="dim">{fmtTokens(h)} held</span>
                ) : (
                  <span className="dim">–</span>
                )}
              </span>
              <span role="cell">
                <button
                  type="button"
                  className="abtn abtn-line sw-buy"
                  onClick={() => (
                    onPick(x.symbol),
                    window.scrollTo({ top: 0, behavior: "smooth" })
                  )}
                >
                  {x.you ? "Manage" : "Earn"}
                </button>
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
