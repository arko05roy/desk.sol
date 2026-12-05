"use client";

import type { MomentView, PositionView, TradeView } from "@desk/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { shortDate, signedUsd, toUsd, usdBase, when } from "@/lib/format";
import { useMoments, useNow, usePositions, useTrades } from "@/lib/hooks";
import { useWallet } from "@/lib/wallet";
import { shortName, Ticker } from "./moment-ui";
import { assetName, hourRange, POSITION_STATE } from "./hour-ui";

const STATE: Record<TradeView["state"], [string, string]> = {
  QUOTED: ["Confirming", "pill-wait"],
  SIGNED: ["Confirming", "pill-wait"],
  OPEN: ["Open", "pill-open"],
  LIVE: ["Live", "pill-live"],
  CLOSING: ["Settling", "pill-wait"],
  SETTLED: ["Settled", "pill-wait"],
  FAILED_REFUNDED: ["Didn't go through", "pill-bad"],
};

export function TradesScreen() {
  const w = useWallet();
  const trades = useTrades(w.address);
  const positions = usePositions(w.address);
  const moments = useMoments();
  const now = useNow(30_000);
  const byId = new Map<string, MomentView>((moments.data ?? []).map((m) => [m.id, m]));
  const next = moments.data?.find((m) => (m.status === "UPCOMING" || m.status === "OPEN") && m.dateConfirmed);

  const ts = trades.data ?? [];
  const ps = positions.data ?? [];
  const settledT = ts.filter((t) => t.state === "SETTLED");
  const settledP = ps.filter((p) => p.state === "SETTLED");
  const net = settledT.reduce((s, t) => s + toUsd(t.realizedPnl), 0) + settledP.reduce((s, p) => s + toUsd(p.pnl), 0);
  const open =
    ts.filter((t) => ["OPEN", "LIVE", "CLOSING", "SIGNED"].includes(t.state)).length + ps.filter((p) => ["LIVE", "CLOSING", "SIGNED"].includes(p.state)).length;
  const any = ts.length + ps.length > 0;
  const loading = positions.loading || (trades.loading && !positions.data);
  const failed = positions.error && !positions.data;

  return (
    <div className="awrap">
      <div className="ptitle">
        <h1>Your trades</h1>
        {any && (
          <div className="tsum">
            <div>
              <span className="label">Open</span>
              <span className="num v">{open}</span>
            </div>
            <div>
              <span className="label">Settled</span>
              <span className="num v">{settledT.length + settledP.length}</span>
            </div>
            <div>
              <span className="label">Net result</span>
              <span className={`num v ${net > 0 ? "up" : net < 0 ? "down" : ""}`}>{signedUsd(net)}</span>
            </div>
          </div>
        )}
      </div>

      {!w.address ? (
        <div className="empty">
          <h2>Connect a wallet to see your trades.</h2>
          <p>Trades live in your own wallet. desk.sol reads them from Solana.</p>
          <button type="button" className="abtn abtn-signal" onClick={() => w.setPickerOpen(true)}>
            Connect wallet
          </button>
        </div>
      ) : loading ? (
        <TableSkeleton />
      ) : failed ? (
        <div className="empty" role="alert">
          <h2>Your trades didn&apos;t load.</h2>
          <p>{positions.error}</p>
          <button type="button" className="abtn" onClick={() => (positions.reload(), trades.reload())}>
            Try again
          </button>
        </div>
      ) : !any ? (
        <div className="empty">
          <h2>No trades yet.</h2>
          <p>Take a side on a company&apos;s earnings with a fixed max loss, or trade any listed asset Up or Down for the hour.</p>
          <div className="row-btns" style={{ justifyContent: "center" }}>
            {next ? (
              <Link className="abtn abtn-go" href={`/app/m/${next.id}`}>
                {shortName(next.name)} reports {when(next.eventTs, now)} <span className="arr" aria-hidden="true">→</span>
              </Link>
            ) : (
              <Link className="abtn abtn-go" href="/app">
                See this week
              </Link>
            )}
            <Link className="abtn abtn-signal" href="/app/hourly">
              Trade this hour <span className="arr" aria-hidden="true">→</span>
            </Link>
          </div>
        </div>
      ) : (
        <>
          {ps.length > 0 && <PositionsTable ps={ps} />}
          {ts.length > 0 && (
            <>
              {ps.length > 0 && <h2 className="tbl-h">Earnings trades</h2>}
              <TradesTable ts={ts} byId={byId} />
            </>
          )}
          {next && (
            <p className="fine2" style={{ marginTop: 20 }}>
              Next: {shortName(next.name)} reports {when(next.eventTs, now)}.{" "}
              <Link className="textlink" href={`/app/m/${next.id}`}>
                Take a side
              </Link>
            </p>
          )}
        </>
      )}
    </div>
  );
}

function PositionsTable({ ps }: { ps: PositionView[] }) {
  const router = useRouter();
  return (
    <div className="tbl-wrap">
      <table className="tbl">
        <thead>
          <tr>
            <th scope="col">Hour</th>
            <th scope="col">Side</th>
            <th scope="col">Status</th>
            <th scope="col" className="r">
              Amount
            </th>
            <th scope="col" className="r">
              Result
            </th>
            <th scope="col" className="r">
              Opened
            </th>
          </tr>
        </thead>
        <tbody>
          {ps.map((p) => {
            const [label, cls] = POSITION_STATE[p.state];
            const pnl = p.pnl !== null ? toUsd(p.pnl) : null;
            const start = p.hourId.slice(p.symbol.length + 1);
            const startIso = `${start.slice(0, 4)}-${start.slice(4, 6)}-${start.slice(6, 8)}T${start.slice(8, 10)}:${start.slice(10, 12) || "00"}:00Z`;
            const range = hourRange({ hourStart: startIso, endTs: new Date(new Date(startIso).getTime() + 3_600_000).toISOString() });
            return (
              <tr key={p.id} onClick={() => router.push(`/app/p/${p.id}`)}>
                <td>
                  <div className="tm">
                    <Ticker symbol={p.symbol} />
                    <div>
                      <Link href={`/app/p/${p.id}`}>{assetName(p.symbol)}</Link>
                      <span className="num">
                        {p.kind === "HOURLY" ? "Hourly" : `Refunded · ${p.leverage !== null ? `${p.leverage.toFixed(1)}×` : ""}`} · {range}
                      </span>
                    </div>
                  </div>
                </td>
                <td className={p.side === "UP" ? "up" : "down"}>{p.side === "UP" ? "↑ Up" : "↓ Down"}</td>
                <td>
                  <span className={`pill ${cls}`}>
                    <i aria-hidden="true" />
                    {p.kind === "REFUNDED" && p.refunded ? "Refunded" : label}
                  </span>
                </td>
                <td className="r num">{usdBase(p.amount)}</td>
                <td className={`r num ${pnl === null ? "dim" : pnl > 0 ? "up" : pnl < 0 ? "down" : ""}`}>{pnl === null ? "Pending" : signedUsd(pnl)}</td>
                <td className="r num dim">{shortDate(p.createdAt)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function TradesTable({ ts, byId }: { ts: TradeView[]; byId: Map<string, MomentView> }) {
  const router = useRouter();
  return (
    <div className="tbl-wrap">
      <table className="tbl">
        <thead>
          <tr>
            <th scope="col">Moment</th>
            <th scope="col">Side</th>
            <th scope="col">Status</th>
            <th scope="col" className="r">
              Max loss
            </th>
            <th scope="col" className="r">
              Result
            </th>
            <th scope="col" className="r">
              Opened
            </th>
          </tr>
        </thead>
        <tbody>
          {ts.map((t) => {
            const m = byId.get(t.momentId);
            const ticker = m?.ticker ?? t.momentId.split("-")[0]!;
            const [label, cls] = STATE[t.state];
            const pnl = t.realizedPnl !== null ? toUsd(t.realizedPnl) : null;
            return (
              <tr key={t.id} onClick={() => router.push(`/app/t/${t.id}`)}>
                <td>
                  <div className="tm">
                    <Ticker symbol={ticker} />
                    <div>
                      <Link href={`/app/t/${t.id}`}>{m ? shortName(m.name) : ticker}</Link>
                      <span>{m ? `Results ${shortDate(m.eventTs)}` : t.momentId}</span>
                    </div>
                  </div>
                </td>
                <td className={t.side === "UP" ? "up" : "down"}>{t.side === "UP" ? "↑ Up" : "↓ Down"}</td>
                <td>
                  <span className={`pill ${cls}`}>
                    <i aria-hidden="true" />
                    {label}
                  </span>
                </td>
                <td className="r num ml">{usdBase(t.maxLoss)}</td>
                <td className={`r num ${pnl === null ? "dim" : pnl > 0 ? "up" : pnl < 0 ? "down" : ""}`}>{pnl === null ? "Pending" : signedUsd(pnl)}</td>
                <td className="r num dim">{shortDate(t.createdAt)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function TableSkeleton() {
  return (
    <div role="status" aria-label="Loading your trades" style={{ paddingTop: 12 }}>
      {[0, 1, 2, 3, 4].map((i) => (
        <div key={i} style={{ display: "flex", gap: 16, alignItems: "center", padding: "14px 0", borderBottom: "1px solid var(--line)" }}>
          <span className="sk" style={{ width: 40, height: 40 }} />
          <span className="sk" style={{ width: 180, height: 16 }} />
          <span className="sk" style={{ width: 60, height: 16, marginLeft: "auto" }} />
          <span className="sk" style={{ width: 80, height: 16 }} />
          <span className="sk" style={{ width: 80, height: 16 }} />
        </div>
      ))}
    </div>
  );
}
