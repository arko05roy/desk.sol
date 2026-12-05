"use client";

import type { HourView } from "@desk/shared";
import Link from "next/link";
import { countdown, pct, price } from "@/lib/format";
import { useHours, useNow } from "@/lib/hooks";
import { Ticker } from "./moment-ui";
import { assetName, cents, clock, currentHour, EVENTS_ENABLED, hourRange, hourState, HourPill } from "./hour-ui";

/**
 * Home (PRD v2 §8): one row per symbol for this hour (live price, the hour's open, Up/Down
 * prices, time left to trade) and a strip of the next six hours with their session labels.
 */
export function Timeline() {
  const { data, error, loading, reload } = useHours();
  const now = useNow();
  const symbols = [...new Set((data ?? []).map((h) => h.symbol))].sort();
  const hourEnd = Math.ceil((now + 1) / 3_600_000) * 3_600_000;

  return (
    <div className="awrap page-top">
      <div className="ptitle hl-title">
        <div>
          <h1>This hour</h1>
          <p className="dim">Pick an asset, take Up or Down. Every hour settles on the hour.</p>
        </div>
        <div className="hl-clock">
          <span className="label">Hour ends in</span>
          <span className="num v" aria-live="off">
            {countdown(hourEnd - now).slice(3)}
          </span>
        </div>
      </div>

      {error && !data && (
        <div className="empty" role="alert">
          <h2>The timeline didn&apos;t load.</h2>
          <p>{error}</p>
          <button type="button" className="abtn" onClick={reload}>
            Try again
          </button>
        </div>
      )}
      {loading && <TimelineSkeleton />}
      {data && symbols.length === 0 && (
        <div className="empty">
          <h2>No hours on the timeline yet.</h2>
          <p>The next hour opens at {clock(hourEnd)}. Check back then.</p>
        </div>
      )}
      {data && symbols.length > 0 && (
        <div className="hl">
          {symbols.map((s) => (
            <SymbolRow key={s} symbol={s} hours={data} now={now} />
          ))}
        </div>
      )}

      {EVENTS_ENABLED && (
        <p className="fine2" style={{ marginTop: 28 }}>
          Earnings moments are still on.{" "}
          <Link className="textlink" href="/app/earnings">
            See this week&apos;s earnings
          </Link>
        </p>
      )}
    </div>
  );
}

function SymbolRow({ symbol, hours, now }: { symbol: string; hours: HourView[]; now: number }) {
  const h = currentHour(hours, symbol, now);
  const upcoming = hours
    .filter((x) => x.symbol === symbol && new Date(x.hourStart).getTime() > now)
    .sort((a, b) => a.hourStart.localeCompare(b.hourStart))
    .slice(0, 6);
  const name = assetName(symbol);
  if (!h)
    return (
      <section className="hl-row" aria-label={name}>
        <div className="hl-main hl-main-idle">
          <span className="mrow-main">
            <Ticker symbol={symbol} />
            <span className="mrow-name">
              <b>{name}</b>
              <span>{symbol}</span>
            </span>
          </span>
          <span className="why">{upcoming[0] ? `Next hour opens at ${clock(upcoming[0].hourStart)}.` : "No hour scheduled."}</span>
        </div>
        <Strip hours={upcoming} />
      </section>
    );

  const s = hourState(h, now);
  const px = h.price?.value ?? null;
  const vsOpen = px !== null && h.openPrice ? ((px - h.openPrice) / h.openPrice) * 100 : null;
  const label = h.busyLabel ?? h.sessionLabel;
  return (
    <section className="hl-row" aria-label={`${name}, ${hourRange(h)}`}>
      <Link className="hl-main" href={`/app/h/${h.id}`}>
        <span className="mrow-main">
          <Ticker symbol={symbol} />
          <span className="mrow-name">
            <b>{name}</b>
            <span className="num">
              {symbol} · {hourRange(h)}
            </span>
          </span>
        </span>
        <span className="hl-cell">
          <span className="label">Now</span>
          <span className="num v">{px !== null ? price(px) : "n/a"}</span>
          <span className={`num s ${vsOpen === null ? "" : vsOpen > 0 ? "up" : vsOpen < 0 ? "down" : ""}`}>
            {vsOpen !== null ? `${pct(vsOpen, 2)} vs open` : " "}
          </span>
        </span>
        <span className="hl-cell">
          <span className="label">Open</span>
          <span className="num v">{h.openPrice !== null ? price(h.openPrice) : "n/a"}</span>
          <span className="s">This hour&apos;s line</span>
        </span>
        <span className="hl-cell hl-sides">
          <span className="hl-side up">
            <span className="label">Up</span>
            <span className="num v">{cents(h.upPrice)}</span>
          </span>
          <span className="hl-side down">
            <span className="label">Down</span>
            <span className="num v">{cents(h.downPrice)}</span>
          </span>
        </span>
        <span className="mrow-status">
          <HourPill s={s} />
          {s.why && <span className="why">{s.why}</span>}
          {label && <span className="why hl-label">{label}</span>}
        </span>
        <span className="mrow-go" aria-hidden="true">
          ›
        </span>
      </Link>
      <Strip hours={upcoming} />
    </section>
  );
}

/** Next hours: time, plus a label when the market is closed, reopening or busy. */
function Strip({ hours }: { hours: HourView[] }) {
  if (!hours.length) return null;
  return (
    <ol className="hl-strip" aria-label="Next hours">
      {hours.map((h) => {
        const note = h.busyLabel ?? (h.session === "REOPEN" ? "Reopens" : h.session === "CLOSED" ? "Market closed" : null);
        return (
          <li key={h.id} data-session={h.session}>
            <span className="num">{clock(h.hourStart)}</span>
            <span className="hl-strip-note">{h.status === "SKIPPED" ? "No market" : (note ?? "Open")}</span>
          </li>
        );
      })}
    </ol>
  );
}

export function TimelineSkeleton() {
  return (
    <div className="hl" role="status" aria-label="Loading the timeline">
      {[0, 1, 2].map((i) => (
        <div className="hl-row" key={i}>
          <div className="hl-main" style={{ pointerEvents: "none" }}>
            <span className="mrow-main">
              <span className="sk" style={{ width: 40, height: 40 }} />
              <span className="mrow-name">
                <span className="sk" style={{ width: 120, height: 16 }} />
                <span className="sk" style={{ width: 90, height: 12, marginTop: 4 }} />
              </span>
            </span>
            <span className="sk hl-cell" style={{ width: 90, height: 36 }} />
            <span className="sk hl-cell" style={{ width: 90, height: 36 }} />
            <span className="sk hl-cell" style={{ width: 120, height: 36 }} />
            <span className="sk mrow-status" style={{ width: 180, height: 22 }} />
          </div>
          <span className="sk" style={{ height: 34, marginTop: 8 }} />
        </div>
      ))}
    </div>
  );
}

export function TimelinePageSkeleton() {
  return (
    <div className="awrap page-top">
      <div className="ptitle">
        <span className="sk" style={{ width: 180, height: 40 }} />
      </div>
      <TimelineSkeleton />
    </div>
  );
}
