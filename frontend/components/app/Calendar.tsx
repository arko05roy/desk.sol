"use client";

import type { MomentView } from "@desk/shared";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { ShaderImage, type ShaderHandle } from "@/components/ShaderImage";
import { reducedMotion } from "@/components/motion";
import { countdown, moveBps, price, shortDate, timingText, when, localTime } from "@/lib/format";
import { useMoments, useNow } from "@/lib/hooks";
import { momentState, shortName, StatePill, Ticker } from "./moment-ui";

const DAY = 86_400_000;
const mondayOf = (t: number) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime() - ((d.getDay() + 6) % 7) * DAY;
};
const dayKey = (iso: string) => new Date(iso).toDateString();

/** The moment the home screen leads with: trading now, else the next confirmed one. */
function pickNext(ms: MomentView[]): MomentView | null {
  const active = ms.filter((m) => m.status === "OPEN" || m.status === "LIVE" || m.status === "UPCOMING");
  return active.find((m) => m.tradable) ?? active.find((m) => m.dateConfirmed && m.expectedMoveBps !== null) ?? active[0] ?? null;
}

export function Calendar() {
  const { data, error, loading, reload } = useMoments();
  const now = useNow();

  const today = new Date(now).toDateString();
  const weeks = useMemo(() => {
    if (!data) return [];
    const thisMon = mondayOf(now);
    const by = new Map<number, MomentView[]>();
    by.set(thisMon, []);
    for (const m of data) {
      const k = mondayOf(new Date(m.eventTs).getTime());
      if (k < thisMon) continue;
      by.set(k, [...(by.get(k) ?? []), m]);
    }
    return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([mon, ms]) => ({ mon, ms }));
    // Re-group only when the data or the day changes, not every second.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, today]);

  const next = data ? pickNext(data) : null;

  return (
    <div className="awrap page-top">
      <h1 className="sr-only">This week&apos;s moments</h1>
      {loading ? <NextSkeleton /> : next ? <NextMoment m={next} now={now} /> : null}

      <div className="cal">
        {error && !data && (
          <div className="empty" role="alert">
            <h2>The calendar didn&apos;t load.</h2>
            <p>{error}</p>
            <button type="button" className="abtn" onClick={reload}>
              Try again
            </button>
          </div>
        )}
        {loading && <CalSkeleton />}
        {data && data.length === 0 && (
          <div className="empty">
            <h2>Nothing on the calendar yet.</h2>
            <p>Earnings dates appear here as companies confirm them. Check back soon.</p>
          </div>
        )}
        {data &&
          data.length > 0 &&
          weeks.map(({ mon, ms }) => <Week key={mon} mon={mon} ms={ms} now={now} later={data.find((m) => new Date(m.eventTs).getTime() >= mon + 7 * DAY) ?? null} />)}
      </div>
    </div>
  );
}

function weekTitle(mon: number, now: number) {
  const thisMon = mondayOf(now);
  if (mon === thisMon) return "This week";
  if (mon === thisMon + 7 * DAY) return "Next week";
  return `Week of ${new Date(mon).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`;
}

function Week({ mon, ms, now, later }: { mon: number; ms: MomentView[]; now: number; later: MomentView | null }) {
  const days = useMemo(() => {
    const g = new Map<string, MomentView[]>();
    for (const m of ms) g.set(dayKey(m.eventTs), [...(g.get(dayKey(m.eventTs)) ?? []), m]);
    return [...g.values()];
  }, [ms]);
  const end = new Date(mon + 6 * DAY);
  const range = `${new Date(mon).getDate()}–${end.getDate()} ${end.toLocaleDateString("en-GB", { month: "short" })}`;
  const title = weekTitle(mon, now);
  return (
    <section aria-label={title}>
      <div className="wk-head">
        <h2>{title}</h2>
        <span className="num dim">{range}</span>
      </div>
      {days.length === 0 ? (
        <div className="wk-empty">
          {later ? (
            <>
              <span>
                Nothing reporting this week. {shortName(later.name)} reports {when(later.eventTs, now)}.
              </span>
              <Link className="textlink" href={`/app/m/${later.id}`}>
                See {later.ticker}
              </Link>
            </>
          ) : (
            <span>Nothing reporting this week.</span>
          )}
        </div>
      ) : (
        days.map((d) => (
          <div className="day" key={d[0]!.eventTs}>
            <div className="day-date">
              <span className="dow">{new Date(d[0]!.eventTs).toLocaleDateString("en-GB", { weekday: "short" })}</span>
              <span className="dn">{new Date(d[0]!.eventTs).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</span>
            </div>
            <div className="day-rows">
              {d.map((m) => (
                <MomentRow key={m.id} m={m} now={now} />
              ))}
            </div>
          </div>
        ))
      )}
    </section>
  );
}

function MomentRow({ m, now }: { m: MomentView; now: number }) {
  const [rule, setRule] = useState(false);
  const s = momentState(m, now);
  const ruleId = `rule-${m.id}`;
  return (
    <div className="mrow-wrap">
      <div className="mrow">
        <Link className="mrow-link" href={`/app/m/${m.id}`} aria-label={`${m.name}, ${s.label}`}>
          <span className="mrow-main">
            <Ticker symbol={m.ticker} />
            <span className="mrow-name">
              <b>{m.name}</b>
              <span>
                {m.ticker} · {timingText(m.timing)}
                {m.timing !== "UNKNOWN" ? `, ${localTime(m.eventTs)}` : ""}
              </span>
            </span>
          </span>
          <span className="mrow-cell mrow-move">
            <span className="label">Expected</span>
            <span className="num v">{moveBps(m.expectedMoveBps)}</span>
          </span>
          <span className="mrow-cell mrow-price">
            <span className="label">Price</span>
            <span className="num v">{m.price ? price(m.price.value) : "n/a"}</span>
          </span>
          <span className="mrow-status">
            <StatePill s={s} />
            {s.why && <span className="why">{s.why}</span>}
          </span>
        </Link>
        <span className="mrow-end">
          <button type="button" className="abtn abtn-quiet rule-btn" aria-expanded={rule} aria-controls={ruleId} onClick={() => setRule((r) => !r)}>
            Rule
          </button>
          <span className="mrow-go" aria-hidden="true">
            ›
          </span>
        </span>
      </div>
      {rule && (
        <div className="mrule" id={ruleId}>
          <p>{m.ruleText}</p>
          <p className="fine2">Published before trading opens and never changed after.</p>
        </div>
      )}
    </div>
  );
}

/** The one echo of the landing page: the door photo resolves out of a dot matrix. */
function NextMoment({ m, now }: { m: MomentView; now: number }) {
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

  const results = new Date(m.eventTs).getTime();
  const close = new Date(m.windowCloseTs).getTime();
  const live = m.status === "LIVE";
  const s = momentState(m, now);
  return (
    <section className="next" aria-label="Next moment">
      <ShaderImage ref={shader} src="/brand/hero.png" mode={1} focus={[0.5, 0.8]} minTop={0.54} initial={reducedMotion() ? 1 : 0} />
      <div className="next-in">
        <div className="next-top">
          <span className="label" style={{ color: "rgb(245 246 238 / 0.8)" }}>
            {live ? "Live now" : "Next moment"}
          </span>
          <StatePill s={s} />
        </div>
        <h2 className="next-h">
          {shortName(m.name)} reports {when(m.eventTs, now)} {timingText(m.timing)}.
        </h2>
        <div className="next-foot">
          <div className="next-stats">
            <div>
              <span className="label">{live ? "Closes in" : "Results in"}</span>
              <span className="num v next-cd" aria-live="off">
                {countdown((live ? close : results) - now)}
              </span>
            </div>
            <div>
              <span className="label">Expected move</span>
              <span className="num v">{moveBps(m.expectedMoveBps)}</span>
            </div>
            <div>
              <span className="label">{m.ticker} now</span>
              <span className="num v">{m.price ? price(m.price.value) : "n/a"}</span>
            </div>
          </div>
          <Link href={`/app/m/${m.id}`} className="abtn abtn-lg">
            {m.tradable ? "Take a side" : `See ${m.ticker}`} <span className="arr" aria-hidden="true">→</span>
          </Link>
        </div>
      </div>
      <span className="sr-only">{shortDate(m.eventTs)}</span>
    </section>
  );
}

export function CalendarSkeleton() {
  return (
    <div className="awrap page-top">
      <NextSkeleton />
      <div className="cal">
        <CalSkeleton />
      </div>
    </div>
  );
}

function NextSkeleton() {
  return <div className="next next-sk" aria-hidden="true" />;
}

function CalSkeleton() {
  return (
    <div aria-label="Loading the calendar" role="status">
      <div className="wk-head">
        <span className="sk" style={{ width: 140, height: 28 }} />
      </div>
      {[0, 1, 2, 3].map((i) => (
        <div className="day" key={i}>
          <div className="day-date">
            <span className="sk" style={{ width: 36, height: 12 }} />
            <span className="sk" style={{ width: 64, height: 22, marginTop: 6 }} />
          </div>
          <div className="mrow" style={{ padding: "16px 0" }}>
            <span className="mrow-main" style={{ padding: 0 }}>
              <span className="sk" style={{ width: 40, height: 40 }} />
              <span className="mrow-name">
                <span className="sk" style={{ width: 180, height: 16 }} />
                <span className="sk" style={{ width: 120, height: 12, marginTop: 4 }} />
              </span>
            </span>
            <span className="sk mrow-move" style={{ width: 60, height: 28 }} />
            <span className="sk mrow-price" style={{ width: 80, height: 28 }} />
            <span className="sk mrow-status" style={{ width: 200, height: 22 }} />
            <span className="mrow-end" />
          </div>
        </div>
      ))}
    </div>
  );
}
