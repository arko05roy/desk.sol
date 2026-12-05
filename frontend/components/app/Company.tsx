"use client";

import { price } from "@/lib/format";
import type { Bar } from "./EarningsChart";

export type CompanyData = {
  profile: {
    sector: string | null;
    industry: string | null;
    marketCap: number | null;
    high52: number | null;
    low52: number | null;
    prevClose: number | null;
    target1y: number | null;
    description: string | null;
    url: string | null;
  };
  history: Bar[];
  news: { title: string; url: string; source: string; sourceUrl: string | null; at: string }[] | null;
};

const cap = (n: number) =>
  n >= 1e12 ? `$${(n / 1e12).toFixed(2)}T` : n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(0)}M` : `$${n.toLocaleString("en-US")}`;
const host = (u: string | null) => {
  try {
    return u ? new URL(u).hostname.replace(/^www\./, "") : null;
  } catch {
    return null;
  }
};

export function CompanyPanel({ name, ticker, data, loading, px }: { name: string; ticker: string; data?: CompanyData; loading: boolean; px: number | null }) {
  const p = data?.profile;
  return (
    <section className="co" aria-labelledby="co-title">
      <div className="block-head">
        <h2 id="co-title">About {name}</h2>
        {p?.url && (
          <a className="textlink fine2" href={p.url} target="_blank" rel="noreferrer">
            {host(p.url)} ↗
          </a>
        )}
      </div>
      {loading ? (
        <div style={{ display: "grid", gap: 8 }}>
          <span className="sk" style={{ height: 14 }} />
          <span className="sk" style={{ height: 14, width: "92%" }} />
          <span className="sk" style={{ height: 14, width: "70%" }} />
          <span className="sk" style={{ height: 120, marginTop: 14 }} />
        </div>
      ) : !p ? (
        <p className="dim">Company details aren&apos;t available right now.</p>
      ) : (
        <>
          {p.description && <p className="co-desc">{p.description}</p>}
          <dl className="co-stats">
            <div>
              <dt>Market cap</dt>
              <dd className="num">{p.marketCap ? cap(p.marketCap) : "n/a"}</dd>
            </div>
            <div>
              <dt>Sector</dt>
              <dd>{p.industry ?? p.sector ?? "n/a"}</dd>
            </div>
            <div>
              <dt>Previous close</dt>
              <dd className="num">{p.prevClose ? price(p.prevClose) : "n/a"}</dd>
            </div>
            <div>
              <dt>Analyst 1-year target</dt>
              <dd className="num">{p.target1y ? price(p.target1y) : "n/a"}</dd>
            </div>
          </dl>
          {p.low52 && p.high52 && <Range lo={p.low52} hi={p.high52} now={px ?? p.prevClose} ticker={ticker} />}
        </>
      )}
      <p className="fine2">Stats from Nasdaq.</p>
    </section>
  );
}

/** 52-week range: where today's price sits between the low and the high. */
function Range({ lo, hi, now, ticker }: { lo: number; hi: number; now: number | null; ticker: string }) {
  const at = now ? Math.min(1, Math.max(0, (now - lo) / (hi - lo))) : null;
  return (
    <div className="range" role="img" aria-label={`52-week range ${price(lo)} to ${price(hi)}${now ? `, ${ticker} now ${price(now)}` : ""}`}>
      <div className="range-top">
        <span className="label">52-week range</span>
        {at !== null && <span className="fine2">{Math.round(at * 100)}% of the way from the low</span>}
      </div>
      <div className="range-track" aria-hidden="true">
        <span className="range-fill" style={{ width: `${(at ?? 0) * 100}%` }} />
        {at !== null && <span className="range-pin" style={{ left: `${at * 100}%` }} />}
      </div>
      <div className="range-ends num" aria-hidden="true">
        <span>{price(lo)}</span>
        <span>{price(hi)}</span>
      </div>
    </div>
  );
}

const ago = (iso: string, now: number) => {
  const m = Math.max(1, Math.round((now - Date.parse(iso)) / 60_000));
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
};

export function News({ name, data, loading, now }: { name: string; data?: CompanyData; loading: boolean; now: number }) {
  const items = data?.news;
  return (
    <section className="news" aria-labelledby="news-title">
      <div className="block-head">
        <h2 id="news-title">{name} in the news</h2>
        <span className="fine2">Last 14 days</span>
      </div>
      {loading ? (
        <ul className="news-list" aria-hidden="true">
          {[0, 1, 2, 3, 4].map((i) => (
            <li key={i} className="news-sk">
              <span className="sk" style={{ width: 120, height: 12 }} />
              <span className="sk" style={{ height: 16, marginTop: 8 }} />
              <span className="sk" style={{ height: 16, width: "60%", marginTop: 6 }} />
            </li>
          ))}
        </ul>
      ) : !items ? (
        <p className="dim">News isn&apos;t available right now.</p>
      ) : items.length === 0 ? (
        <p className="dim">No coverage in the last two weeks.</p>
      ) : (
        <ul className="news-list">
          {items.map((n) => {
            const h = host(n.sourceUrl);
            return (
              <li key={n.url}>
                <a className="news-item" href={n.url} target="_blank" rel="noreferrer">
                  <span className="news-meta">
                    {h && (
                      // eslint-disable-next-line @next/next/no-img-element -- remote favicon, 16px
                      <img src={`https://www.google.com/s2/favicons?domain=${h}&sz=32`} alt="" width={16} height={16} loading="lazy" />
                    )}
                    <span>{n.source}</span>
                    <span className="dim num">{ago(n.at, now)}</span>
                  </span>
                  <span className="news-title">{n.title}</span>
                </a>
              </li>
            );
          })}
        </ul>
      )}
      <p className="fine2">Headlines via Google News. desk.sol doesn&apos;t write or endorse them.</p>
    </section>
  );
}
