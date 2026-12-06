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
import { toast, Toaster } from "./Toast";
import { assetName } from "./hour-ui";
import { brandColor, Ticker } from "./moment-ui";
import { ATTEST, Glass } from "./TradeSheet";
import { brandHi, brandTheme } from "@/lib/brand-theme";
import { ShaderImage, type ShaderHandle } from "@/components/ShaderImage";
import { reducedMotion } from "@/components/motion";
import { CandleChart } from "./CandleChart";
import { EarnTrade } from "./EarnTrade";
import { StockChart, historyOf } from "./StockChart";
import { FundingChart } from "./FundingChart";
import { News, type CompanyData } from "./Company";
import { newsTopic } from "./hour-ui";
import { useNow, useResource } from "@/lib/hooks";

const ZERO = BigInt(0);
const TICKS = [0, 25, 50, 75, 100] as const;
type Step = "build" | "sign" | "send";

/** Vault groups on the Earn list, in order. A symbol sits in the first group that names it. */
const GROUPS: { key: string; label: string; symbols: string[] }[] = [
  { key: "index", label: "Indexes", symbols: ["SPY", "QQQ", "SOXL", "TLT"] },
  { key: "chips", label: "Chips", symbols: ["NVDA", "AMD", "AVGO", "TSM", "INTC", "MU", "QCOM", "ARM", "AMAT", "ASML", "KLAC", "MRVL", "TXN", "SKHY", "SNDK", "CRDO"] },
  { key: "ai", label: "AI", symbols: ["ANT", "PLTR", "CRWV", "NBIS", "IREN", "META", "SPCX", "CBRS"] },
  { key: "cloud", label: "Cloud", symbols: ["MSFT", "AMZN", "GOOGL", "ORCL", "CRM", "SNOW", "NET", "CRWD", "PANW", "DELL", "CSCO", "IBM"] },
  { key: "commodities", label: "Commodities", symbols: ["GOLD", "SILVER", "COPPER", "WTIOIL"] },
  { key: "fx", label: "FX", symbols: ["EURUSD", "GBPUSD", "USDJPY"] },
];
type Sort = "funding" | "deposits" | "name";
const SORT_LABEL: Record<Sort, string> = { funding: "Funding APY", deposits: "Deposits", name: "Name" };

export function EarnView({
  symbol,
  open,
  stocks,
  onOpen,
  onTestStock,
  onChanged,
}: {
  symbol: string;
  /** Showing one vault's page (true) or the list of vaults. */
  open: boolean;
  stocks: StockRow[];
  onOpen: (s: string | null) => void;
  onTestStock: () => void;
  onChanged: () => void;
}) {
  const w = useWallet();
  const earn = useEarn(w.address);
  const vaults = useMemo(() => earn.data?.vaults ?? [], [earn.data]);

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

  if (open) {
    const v = vaults.find((x) => x.symbol === symbol) ?? null;
    const s = stocks.find((x) => x.symbol === symbol) ?? null;
    return (
      <>
      <Toaster />
      <VaultPage
        symbol={symbol}
        v={v}
        s={s}
        loaded={!!earn.data}
        vaults={vaults}
        stocks={stocks}
        onOpen={onOpen}
        onDone={() => (earn.reload(), onChanged())}
      />
      </>
    );
  }

  return (
    <VaultList
      vaults={vaults}
      stocks={stocks}
      totalUsd={earn.data ? earn.data.totals.depositsUsd : null}
      onOpen={onOpen}
      onTestStock={onTestStock}
    />
  );
}

// ─── banner ──────────────────────────────────────────────────────────────────────────────

/** The reader under the colour waves, resolving out of the dot matrix like the Trade lead card. */
function EarnBanner({ vaults, totalUsd }: { vaults: EarnVault[]; totalUsd: string | null }) {
  const shader = useRef<ShaderHandle>(null);
  useEffect(() => {
    if (reducedMotion()) return;
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / 2200);
      shader.current?.setProgress(1 - (1 - p) ** 3);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, []);
  const best = vaults.reduce<EarnVault | null>(
    (b, x) => (x.fundingNowApr !== null && (!b || x.fundingNowApr > (b.fundingNowApr ?? -Infinity)) ? x : b),
    null,
  );
  return (
    <section className="next el-hero" aria-label="Earn">
      <ShaderImage ref={shader} src="/brand/reader-wave.jpg" mode={1} focus={[0.5, 0.62]} initial={reducedMotion() ? 1 : 0} />
      <div className="next-in">
        <div />
        <div>
          <h1 className="next-h el-hero-h">Earn on the stocks you hold.</h1>
          <p className="el-hero-p">
            Deposit a stock token. The vault hedges its price on Phoenix, and you earn the funding
            plus the refund costs traders pay.
          </p>
        </div>
        <div className="next-foot">
          <div className="next-stats">
            <div>
              <span className="label">Total deposits</span>
              {totalUsd === null ? (
                <span className="sk el-hero-sk" style={{ width: 90, height: 28 }} />
              ) : (
                <span className="num v">{usdBase(totalUsd)}</span>
              )}
            </div>
            <div>
              <span className="label">Vaults</span>
              <span className="num v">{vaults.length || "–"}</span>
            </div>
            <div>
              <span className="label">Best funding now</span>
              <span className="num v">
                {best ? `${((best.fundingNowApr ?? 0) * 100).toFixed(1)}%` : "–"}
                {best && <small className="el-hero-tk">{best.ticker}</small>}
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

// ─── list of vaults ──────────────────────────────────────────────────────────────────────

function VaultList({
  vaults,
  stocks,
  totalUsd,
  onOpen,
  onTestStock,
}: {
  vaults: EarnVault[];
  stocks: StockRow[];
  totalUsd: string | null;
  onOpen: (s: string) => void;
  onTestStock: () => void;
}) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<Sort>("funding");
  const [sector, setSector] = useState<string>("all");
  const [groupBy, setGroupBy] = useState<"sector" | "none">("sector");
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const [onlyMine, setOnlyMine] = useState(false);
  const byStock = new Map(stocks.map((x) => [x.symbol, x]));
  const needle = q.trim().toLowerCase();
  const shown = vaults
    .filter((x) => !onlyMine || !!x.you || BigInt(byStock.get(x.symbol)?.held ?? "0") > ZERO)
    .filter((x) => sector === "all" || sectorOf(x.symbol) === sector)
    .filter(
      (x) =>
        !needle ||
        x.symbol.toLowerCase().includes(needle) ||
        assetName(x.symbol).toLowerCase().includes(needle),
    )
    .sort((a, b) =>
      sort === "name"
        ? assetName(a.symbol).localeCompare(assetName(b.symbol))
        : sort === "deposits"
          ? Number(BigInt(b.tokensUsd) - BigInt(a.tokensUsd))
          : (b.fundingNowApr ?? -Infinity) - (a.fundingNowApr ?? -Infinity),
    );
  // Vaults you're in come first, in their own group.
  const mine = shown.filter((x) => x.you);
  const groups: { key: string; label: string; items: EarnVault[] }[] = [];
  if (groupBy === "none") {
    if (shown.length) groups.push({ key: "all", label: "All vaults", items: shown });
  } else if (mine.length) groups.push({ key: "you", label: "Your vaults", items: mine });
  const rest = groupBy === "none" ? [] : shown.filter((x) => !x.you);
  const placed = new Set<string>();
  for (const g of GROUPS) {
    const items = rest.filter((x) => g.symbols.includes(x.symbol));
    items.forEach((x) => placed.add(x.symbol));
    if (items.length) groups.push({ key: g.key, label: g.label, items });
  }
  const other = rest.filter((x) => !placed.has(x.symbol));
  const carousel = layout === "grid" && groupBy === "sector";
  if (other.length) groups.push({ key: "other", label: "More stocks", items: other });
  const loading = totalUsd === null;

  return (
    <>
      <EarnBanner vaults={vaults} totalUsd={totalUsd} />

      <div className="el-bar">
        <div className="el-bar-l">
          <label className="el-pill">
            <Icon d="M4 7h16M7 12h10M10 17h4" />
            <select value={sector} onChange={(e) => setSector(e.target.value)} aria-label="Sector">
              <option value="all">Sectors</option>
              {[...GROUPS, { key: "other", label: "More stocks" }].map((g) => (
                <option key={g.key} value={g.key}>
                  {g.label}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="el-pill" aria-pressed={onlyMine} onClick={() => setOnlyMine((x) => !x)}>
            <Icon d="M4 7h16M7 12h10M10 17h4" />
            Mine
          </button>
          <button type="button" className="el-pill" onClick={onTestStock}>
            <Icon d="M12 5v14M5 12h14" />
            Get test stock
          </button>
        </div>
        <div className="el-bar-r">
          <label className="el-pill el-find">
            <Icon d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zm9 2-4.35-4.35" />
            <input
              type="search"
              placeholder="Filter assets"
              aria-label="Filter vaults"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
          <span className="el-sep" aria-hidden="true" />
          <label className="el-pill el-sel">
            <span className="dim">Group by:</span>
            <select value={groupBy} onChange={(e) => setGroupBy(e.target.value as "sector" | "none")}>
              <option value="sector">Sector</option>
              <option value="none">None</option>
            </select>
            <Icon d="m8 9 4-4 4 4M8 15l4 4 4-4" />
          </label>
          <label className="el-pill el-sel">
            <span className="dim">Sort by:</span>
            <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              {(Object.keys(SORT_LABEL) as Sort[]).map((k) => (
                <option key={k} value={k}>
                  {SORT_LABEL[k]}
                </option>
              ))}
            </select>
            <Icon d="m8 9 4-4 4 4M8 15l4 4 4-4" />
          </label>
          <div className="el-seg" role="group" aria-label="Layout">
            <button type="button" aria-pressed={layout === "grid"} aria-label="Cards" onClick={() => setLayout("grid")}>
              <Icon d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" />
            </button>
            <button type="button" aria-pressed={layout === "list"} aria-label="List" onClick={() => setLayout("list")}>
              <Icon d="M10 6h10M10 12h10M10 18h10M5 6h.01M5 12h.01M5 18h.01" />
            </button>
          </div>
        </div>
      </div>

      {loading && (
        <div className="el-grid">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <span key={i} className="sk el-card-sk" />
          ))}
        </div>
      )}
      {!loading && shown.length === 0 && (
        <p className="el-none dim">No vault matches “{q}”.</p>
      )}
      {groups.map((g) => (
        <section key={g.key} className="el-group" aria-label={g.label}>
          <h2 className="el-group-h">
            <span className="el-collage" aria-hidden="true">
              {g.items.slice(0, 3).map((x) => (
                <Ticker key={x.symbol} symbol={x.symbol} />
              ))}
            </span>
            {g.label}
            <span className="el-group-n">
              {g.items.length} {g.items.length === 1 ? "vault" : "vaults"}
            </span>
          </h2>
          <Rail carousel={carousel && g.items.length > 4} list={layout === "list"}>
            {g.items.map((x) => (
              <VaultCard key={x.symbol} v={x} held={BigInt(byStock.get(x.symbol)?.held ?? "0")} onOpen={onOpen} />
            ))}
          </Rail>
        </section>
      ))}
    </>
  );
}

const sectorOf = (sym: string) => GROUPS.find((g) => g.symbols.includes(sym))?.key ?? "other";

function Icon({ d }: { d: string }) {
  return (
    <svg className="el-ic" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

/** A group's cards: four across with side scroll and arrows, a wrapping grid, or a list. */
function Rail({ carousel, list, children }: { carousel: boolean; list: boolean; children: React.ReactNode }) {
  const el = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ start: true, end: false });
  const sync = () => {
    const n = el.current;
    if (n) setEdge({ start: n.scrollLeft < 4, end: n.scrollLeft + n.clientWidth > n.scrollWidth - 4 });
  };
  useEffect(sync, [children]);
  const by = (dir: number) => el.current?.scrollBy({ left: dir * el.current.clientWidth, behavior: "smooth" });
  if (!carousel) return <div className={list ? "el-list" : "el-grid"}>{children}</div>;
  return (
    <div className="el-rail-wrap">
      <div className="el-rail" ref={el} onScroll={sync}>
        {children}
      </div>
      <div className="el-arrows">
        <button type="button" className="el-arrow" aria-label="Previous" disabled={edge.start} onClick={() => by(-1)}>
          <Icon d="m15 6-6 6 6 6" />
        </button>
        <button type="button" className="el-arrow" aria-label="Next" disabled={edge.end} onClick={() => by(1)}>
          <Icon d="m9 6 6 6-6 6" />
        </button>
      </div>
    </div>
  );
}

function VaultCard({ v, held, onOpen }: { v: EarnVault; held: bigint; onOpen: (s: string) => void }) {
  const f = v.fundingNowApr;
  return (
    <button
      type="button"
      className="el-card"
      onClick={() => onOpen(v.symbol)}
      style={{ "--brand": brandColor(v.symbol) } as CSSProperties}
    >
      <span className="el-card-h">
        <Ticker symbol={v.symbol} />
        <span className="el-name">
          <b>{assetName(v.symbol)}</b>
          <span className="dim num">{v.ticker}</span>
        </span>
        <span className="el-go" aria-hidden="true">
          →
        </span>
      </span>
      <span className="el-apy">
        <span className="dim">Funding APY</span>
        <span className={`num el-apy-v ${f !== null && f < 0 ? "down" : ""}`}>
          {f === null ? "–" : `${(f * 100).toFixed(2)}%`}
        </span>
      </span>
      <span className="el-rows">
        <span>
          <span className="dim">Price</span>
          <span className="num">{v.price !== null ? price(v.price) : "n/a"}</span>
        </span>
        {BigInt(v.tokensUsd) > ZERO && (
          <span>
            <span className="dim">Deposits</span>
            <span className="num">{usdBase(v.tokensUsd)}</span>
          </span>
        )}
        <span>
          <span className="dim">{v.you ? "You" : held > ZERO ? "You hold" : "$1,000 earns"}</span>
          <span className={`num ${!v.you && held === ZERO && f !== null ? (f < 0 ? "down" : "up") : ""}`}>
            {v.you
              ? usdBase(v.you.value)
              : held > ZERO
                ? `${fmtTokens(held)} ${v.ticker}`
                : f !== null
                  ? `${f < 0 ? "-" : "+"}$${Math.abs(f * 1000).toFixed(0)}/yr`
                  : "n/a"}
          </span>
        </span>
      </span>
    </button>
  );
}

// ─── one vault ───────────────────────────────────────────────────────────────────────────

function VaultPage({
  symbol,
  v,
  s,
  loaded,
  vaults,
  stocks,
  onOpen,
  onDone,
}: {
  symbol: string;
  v: EarnVault | null;
  s: StockRow | null;
  loaded: boolean;
  vaults: EarnVault[];
  stocks: StockRow[];
  onOpen: (s: string | null) => void;
  onDone: () => void;
}) {
  const back = (
    <button type="button" className="back vp-back" onClick={() => onOpen(null)}>
      <span aria-hidden="true">←</span> Back
    </button>
  );
  if (loaded && !v)
    return (
      <>
        {back}
        <div className="empty">
          <h2>No {symbol} vault yet.</h2>
          <button type="button" className="abtn" onClick={() => onOpen(null)}>
            See all vaults
          </button>
        </div>
      </>
    );
  const drift = v?.hedgeDriftBps ?? 0;
  const hedged = !v || BigInt(v.tokens) === ZERO ? null : drift <= 200;
  return (
    <div className="sp brand-page vp" style={brandTheme(brandColor(symbol))}>
      <div className="sp-glow" aria-hidden="true" />
      {back}
      <header className="vp-head">
        <Ticker symbol={symbol} large />
        <div>
          <h1>
            {assetName(symbol)} <span className="dim">{symbol}x</span>
          </h1>
          <p className="dim">
            Holder vault · hedged on Phoenix
            {hedged !== null && (
              <span className={`pill ${hedged ? "pill-live" : "pill-wait"}`}>
                {hedged ? "Hedged" : "Rebalancing"}
              </span>
            )}
          </p>
        </div>
      </header>

      <div className="vp-stats">
        <Big k="Total deposits" v={v ? usdBase(v.tokensUsd) : null} sub={v ? `${fmtTokens(v.tokens)} ${v.ticker}` : null} />
        <Big
          k="Funding APY now"
          v={v ? (v.fundingNowApr === null ? "–" : `${(v.fundingNowApr * 100).toFixed(2)}%`) : null}
          sub="Phoenix, last 24h"
          tone={v && v.fundingNowApr !== null && v.fundingNowApr < 0 ? "down" : null}
        />
        <Big
          k="Net earned so far"
          v={v ? signedUsd(toUsd(v.net)) : null}
          sub={v ? `since ${new Date(v.createdAt).toLocaleDateString()}` : null}
          tone={v && BigInt(v.net) < ZERO ? "down" : v ? "up" : null}
        />
      </div>

      <div className="vp-body">
        <div className="vp-main">
          <section className="vp-card" aria-label={`${assetName(symbol)} price`}>
            <CandleChart
              symbol={symbol}
              brand={brandHi(brandColor(symbol))}
              live={null}
              fallback={<StockChart ticks={historyOf(symbol)} levels={[]} />}
            />
          </section>
          <div className="vp-split">
            <div className="vp-card">
              <FundingChart symbol={symbol} />
            </div>
            {v ? <VaultPanel v={v} /> : <span className="sk" style={{ height: 320 }} />}
          </div>
          <VaultNews symbol={symbol} />
        </div>
        <aside className="vp-side">
          {v && s ? (
            <EarnCard
              key={v.symbol}
              v={v}
              s={s}
              vaults={vaults}
              stocks={stocks}
              onPick={(x) => onOpen(x)}
              onDone={onDone}
            />
          ) : (
            <span className="sk sw-card" style={{ height: 420 }} />
          )}
        </aside>
      </div>
    </div>
  );
}

function VaultNews({ symbol }: { symbol: string }) {
  const name = assetName(symbol);
  const topic = newsTopic(symbol);
  const now = useNow(60_000);
  const co = useResource<CompanyData>(`co:${symbol}:${topic ?? ""}`, () =>
    fetch(
      `/api/company/${symbol}?name=${encodeURIComponent(name)}${topic ? `&topic=${encodeURIComponent(topic)}` : ""}`,
    ).then((r) => {
      if (!r.ok) throw new Error("company");
      return r.json() as Promise<CompanyData>;
    }),
  );
  return (
    <div className="vp-card vp-news">
      <News name={name} data={co.data ?? undefined} loading={co.loading} now={now} />
    </div>
  );
}

function Big({
  k,
  v,
  sub,
  tone,
}: {
  k: string;
  v: string | null;
  sub?: string | null;
  tone?: "up" | "down" | null;
}) {
  return (
    <div>
      <span className="dim">{k}</span>
      {v === null ? (
        <span className="sk" style={{ width: 110, height: 34 }} />
      ) : (
        <span className={`num vp-v ${tone ?? ""}`}>{v}</span>
      )}
      {sub && <span className="dim vp-sub">{sub}</span>}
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
  const [trade, setTrade] = useState(false);
  const [preview, setPreview] = useState<{ key: string; r: EarnBuildResponse } | null>(null);
  const [pErr, setPErr] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [review, setReview] = useState(false);
  const seq = useRef(0);

  const tokens = action === "DEPOSIT" ? (have * BigInt(pct)) / BigInt(100) : ZERO;
  const valid = !!w.address && pct > 0 && (action === "DEPOSIT" ? tokens > ZERO : earning);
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
  else if (pct === 0) cta = { label: "Pick an amount", disabled: true };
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
    <Glass
      symbol={v.symbol}
      px={s.price}
      title={trade ? `Trade ${v.symbol} from Earn` : action === "DEPOSIT" ? `Earn with ${s.ticker}` : `Withdraw ${s.ticker}`}
      sub={`${v.ticker} vault · funding ${apr(v.fundingNowApr)} now`}
    >
      <div className="sides sides-3" role="group" aria-label="Earn, withdraw or trade">
        <button
          type="button"
          className="side"
          aria-pressed={!trade && action === "DEPOSIT"}
          onClick={() => (setTrade(false), setAction("DEPOSIT"), setPct(100))}
        >
          Earn
          <small>Put {s.ticker} to work</small>
        </button>
        <button
          type="button"
          className="side"
          aria-pressed={!trade && action === "WITHDRAW"}
          onClick={() => (setTrade(false), setAction("WITHDRAW"), setPct(100))}
        >
          Withdraw
          <small>{v.you ? `${usdBase(v.you.value)} earning` : "Nothing earning yet"}</small>
        </button>
        <button type="button" className="side" aria-pressed={trade} onClick={() => setTrade(true)}>
          Trade
          <small>Long or short</small>
        </button>
      </div>

      {trade ? (
        <EarnTrade v={v} s={s} onDone={onDone} />
      ) : (
        <>

      <div className="field">
        <div className="field-row">
          <span className="label" id="ev-amt">
            {action === "DEPOSIT" ? "Amount" : "Take out"}
          </span>
          <span className="fine2 num">
            {action === "DEPOSIT" ? `You hold ${fmtTokens(have)} ${s.ticker}` : v.you ? `Earning ${usdBase(v.you.value)}` : "Nothing earning"}
          </span>
        </div>
        <div className="ev-slide" style={{ "--p": `${pct}%` } as CSSProperties}>
          <span className="num ev-pct">{pct}%</span>
          <input
            className="ev-range"
            type="range"
            min={0}
            max={100}
            step={1}
            value={pct}
            onChange={(e) => setPct(Number(e.target.value))}
            aria-labelledby="ev-amt"
            aria-valuetext={`${pct} percent`}
          />
          <div className="ev-ticks num">
            {TICKS.map((t) => (
              <button key={t} type="button" aria-pressed={pct === t} onClick={() => setPct(t)}>
                {t === 100 ? "All" : `${t}%`}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="quote" aria-live="polite">
        <div className="qrow qrow-ml">
          <span className="k">
            {action === "DEPOSIT" ? "You put in" : "You get back"}
            <span>{action === "DEPOSIT" ? (r ? `Worth ${usdBase(r.value)} now` : "Worth at today's price") : r ? `Plus ${usdBase(r.usdc)} in USDC` : "Tokens first, earnings in USDC"}</span>
          </span>
          <span className="num v">
            {action === "DEPOSIT"
              ? `${fmtTokens(tokens)} ${s.ticker}`
              : r
                ? `${fmtTokens(r.tokens)} ${s.ticker}`
                : v.you
                  ? usd((toUsd(v.you.value) * pct) / 100)
                  : "0"}
          </span>
        </div>
        {action === "DEPOSIT" ? (
          <>
            <div className="qrow">
              <span className="k">
                While earning
                <span>The vault shorts the same amount</span>
              </span>
              <span className="num v">Hedged</span>
            </div>
            <div className="qrow">
              <span className="k">
                Earns
                <span>Phoenix funding, plus refund costs</span>
              </span>
              <span className="num v">{apr(v.fundingNowApr)}</span>
            </div>
          </>
        ) : (
          <div className="qrow">
            <span className="k">Earned so far</span>
            <span className={`num v ${v.you && BigInt(v.you.earned) < ZERO ? "down" : "up"}`}>
              {v.you ? signedUsd(toUsd(v.you.earned)) : "n/a"}
            </span>
          </div>
        )}
      </div>
      {pErr && <p className="note note-warn">{pErr}</p>}

      <button
        type="button"
        className="abtn abtn-signal abtn-lg abtn-block take"
        disabled={cta.disabled}
        onClick={cta.onClick}
      >
        {cta.label}
      </button>
      <p className="fine2">
        {action === "DEPOSIT"
          ? "Withdraw any time. Heavy refund days can mean you earn less, or lose some."
          : "Your own tokens come back first. Earnings come as USDC; a loss comes out of the tokens."}
      </p>
        </>
      )}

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
    </Glass>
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
      const sig = await sendTransaction(signed);
      setTx(sig);
      setPhase("done");
      toast({
        title: deposit ? "Deposit successful" : "Withdrawal successful",
        body: deposit
          ? `${fmtTokens(built.tokens)} ${s.ticker} (${usdBase(built.value)}) is now earning.`
          : `${fmtTokens(built.tokens)} ${s.ticker} and ${usdBase(built.usdc)} sent to your wallet.`,
        href: explorerTx(sig),
        link: "View transaction",
      });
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
  return (
    <section className="ev-panel" aria-label={`${v.ticker} vault details`}>
      <h2 className="vp-h">How this vault earns</h2>
      {v.you && <YouBox v={v} />}
      <div className="ev-groups">
        <dl className="ev-dl">
          <h3 className="label">Holdings</h3>
          <Item k="Deposits" v={`${fmtTokens(v.tokens)} ${v.ticker}`} sub={usdBase(v.tokensUsd)} />
          <Item
            k="Hedge (short)"
            v={BigInt(v.shortNotional) > ZERO ? usdBase(v.shortNotional) : "none"}
            sub={
              v.shortEntry !== null
                ? `entry ${price(v.shortEntry)} · ${(drift / 100).toFixed(1)}% off`
                : undefined
            }
          />
          <Item k="USDC buffer" v={usdBase(v.buffer)} />
          <Item k="In refund markets" v={usdBase(v.seededOut)} />
        </dl>
        <dl className="ev-dl">
          <h3 className="label">Earnings</h3>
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
        </dl>
        <dl className="ev-dl">
          <h3 className="label">Returns</h3>
          <Item k="APY so far" v={v.apySoFar !== null ? apr(v.apySoFar) : "too early"} />
        </dl>
      </div>
    </section>
  );
}

function YouBox({ v }: { v: EarnVault }) {
  const you = v.you!;
  const earned = BigInt(you.earned);
  const total = Number(v.tokensUsd);
  const share = total > 0 ? (Number(you.value) / total) * 100 : 0;
  return (
    <div className="ev-you">
      <div className="ev-you-top">
        <span className="label">Your position</span>
        <span className="ev-you-live">
          <i aria-hidden /> Earning
        </span>
      </div>
      <div className="ev-you-main">
        <span className="ev-you-v num">{usdBase(you.value)}</span>
        <span className={`num ${earned < ZERO ? "down" : "up"}`}>
          {signedUsd(toUsd(you.earned))} earned
        </span>
      </div>
      <div className="ev-you-meta">
        <span>
          <small>Your tokens</small>
          <b className="num">
            {fmtTokens(you.tokenClaim)} {v.ticker}
          </b>
        </span>
        <span>
          <small>Share of vault</small>
          <b className="num">{share >= 99.95 ? "100" : share.toFixed(share < 1 ? 2 : 1)}%</b>
        </span>
        <span>
          <small>Rate now</small>
          <b className="num">{apr(v.fundingNowApr)}</b>
        </span>
      </div>
    </div>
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
