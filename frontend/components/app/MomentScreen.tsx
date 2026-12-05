"use client";

import type { MomentDetail } from "@desk/shared";
import Link from "next/link";
import { useParams } from "next/navigation";
import { explorerTx } from "@/lib/api";
import { dateTime, moveBps, price, shortDate, timingText, when } from "@/lib/format";
import { useLive, useMoment, useNow } from "@/lib/hooks";
import { momentState, shortName, StatePill, Ticker } from "./moment-ui";
import { parseReactions, Reactions } from "./Reactions";
import { TradeSheet } from "./TradeSheet";

export function MomentScreen() {
  const { id } = useParams<{ id: string }>();
  const { data: m, error, loading, reload } = useMoment(id ?? null);
  const now = useNow();
  const live = useLive(m?.ticker ?? null, m?.id ?? null);

  if (loading) return <MomentSkeleton />;
  if (!m)
    return (
      <div className="awrap">
        <div className="state-big" role="alert">
          <h1>We couldn&apos;t load this moment.</h1>
          <p>{error ?? "It may have been cancelled."}</p>
          <div className="row-btns">
            <button type="button" className="abtn" onClick={reload}>
              Try again
            </button>
            <Link className="abtn abtn-line" href="/app">
              Back to this week
            </Link>
          </div>
        </div>
      </div>
    );

  const last = live.ticks.at(-1);
  const px = last?.price ?? m.price?.value ?? null;
  const fresh = last ? now - last.t < 60_000 : !!m.price?.fresh;
  const s = momentState(m, now);
  const rx = parseReactions(m.expectedMoveEvidence);

  return (
    <div className="awrap">
      <Link href="/app" className="back">
        <span aria-hidden="true">←</span> This week
      </Link>
      <header className="mhead">
        <Ticker symbol={m.ticker} large />
        <div>
          <h1>
            {shortName(m.name)} reports {when(m.eventTs, now)} {timingText(m.timing)}.
          </h1>
          <div className="mhead-meta">
            <span>
              {m.name} · <span className="num">{m.ticker}</span>
            </span>
            <span className="num">{dateTime(m.eventTs)}</span>
            <StatePill s={s} />
            {!m.dateConfirmed && <span className="pill pill-warn">Date not confirmed</span>}
          </div>
        </div>
        <div className="mhead-price">
          <span className="label">{m.ticker} now</span>
          <span className="num v">{px !== null ? price(px) : "n/a"}</span>
          <span className="src">
            <i className={`live-dot${fresh ? "" : " stale"}`} aria-hidden="true" />
            {fresh ? "Phoenix mark price, live" : "Price paused"}
          </span>
        </div>
      </header>

      <div className="mgrid">
        <div>
          {s.why && s.tone !== "open" && <p className="note note-info" style={{ marginBottom: 20 }}>{s.why}</p>}
          <div className="facts">
            <div>
              <span className="label">Expected move</span>
              <span className="num v">{moveBps(m.expectedMoveBps)}</span>
              <span className="s">From its last {rx.length || "few"} reports</span>
            </div>
            <div>
              <span className="label">Trading opens</span>
              <span className="num v">{shortDate(m.windowOpenTs)}</span>
              <span className="s num">{new Date(m.windowOpenTs).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</span>
            </div>
            <div>
              <span className="label">Results</span>
              <span className="num v">{shortDate(m.eventTs)}</span>
              <span className="s">{timingText(m.timing)}</span>
            </div>
            <div>
              <span className="label">Closes itself</span>
              <span className="num v">{shortDate(m.windowCloseTs)}</span>
              <span className="s num">{new Date(m.windowCloseTs).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</span>
            </div>
          </div>

          {rx.length > 0 && (
            <section className="block" aria-labelledby="rx-title">
              <div className="block-head">
                <h2 id="rx-title">How {m.ticker} moved after its last {rx.length} reports</h2>
              </div>
              <Reactions data={rx} expectedBps={m.expectedMoveBps} ticker={m.ticker} />
            </section>
          )}

          <section className="block" aria-labelledby="rule-title">
            <h2 id="rule-title">The rule</h2>
            <p className="rule-text">{m.ruleText}</p>
            <p className="fine2">Published before trading opens and never changed after. We resolve protection by this rule and publish the evidence.</p>
            {m.protection.some((p) => p.resolution) && (
              <ul className="srcs">
                {m.protection.map((p) => (
                  <li key={p.market}>
                    <span>{p.direction === "GAP_UP" ? "Gap up" : "Gap down"}</span>
                    <span>
                      {p.resolution === "YES" ? "Paid out" : p.resolution === "NO" ? "Didn't pay" : "Waiting"}
                      {p.resolutionTx && (
                        <>
                          {" · "}
                          <a className="textlink" href={explorerTx(p.resolutionTx)} target="_blank" rel="noreferrer">
                            Transaction
                          </a>
                        </>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <Sources m={m} />
        </div>

        <TradeSheet m={m} />
      </div>
    </div>
  );
}

function Sources({ m }: { m: MomentDetail }) {
  const src = (m.sources ?? {}) as { nasdaq?: { date?: string } | null; phoenix?: { date?: string } | null };
  const d = (x?: string) => (x ? new Date(`${x}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) : "Not listed");
  return (
    <section className="block" aria-labelledby="src-title">
      <h2 id="src-title">Where the date comes from</h2>
      <ul className="srcs">
        <li>
          <span className="dim">Company announcement</span>
          <span>
            {m.dateConfirmed ? (
              m.confirmation?.source ? (
                <a className="textlink" href={m.confirmation.source} target="_blank" rel="noreferrer">
                  {m.confirmation.headline ?? "Confirmed"}
                </a>
              ) : (
                "Confirmed"
              )
            ) : (
              "Not announced yet"
            )}
          </span>
        </li>
        <li>
          <span className="dim">Nasdaq calendar</span>
          <span className="num">{d(src.nasdaq?.date)}</span>
        </li>
        <li>
          <span className="dim">Phoenix</span>
          <span className="num">{d(src.phoenix?.date)}</span>
        </li>
      </ul>
      {!m.dateConfirmed && <p className="fine2">Trading opens only once the company confirms the date.</p>}
    </section>
  );
}

export function MomentSkeleton() {
  return (
    <div className="awrap" role="status" aria-label="Loading this moment">
      <span className="back">
        <span className="sk" style={{ width: 90, height: 14 }} />
      </span>
      <div className="mhead">
        <span className="sk" style={{ width: 56, height: 56, borderRadius: 10 }} />
        <div>
          <span className="sk" style={{ width: "min(520px, 70%)", height: 40 }} />
          <span className="sk" style={{ width: 260, height: 16, marginTop: 12 }} />
        </div>
        <span className="sk" style={{ width: 130, height: 40 }} />
      </div>
      <div className="mgrid">
        <div>
          <span className="sk" style={{ height: 96 }} />
          <span className="sk" style={{ height: 230, marginTop: 36 }} />
        </div>
        <span className="sk" style={{ height: 520, borderRadius: 12 }} />
      </div>
    </div>
  );
}
