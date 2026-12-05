"use client";

import type { MomentView, TradeView } from "@desk/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { shortDate, signedUsd, toUsd, usdBase, when } from "@/lib/format";
import { useMoments, useNow, useTrades } from "@/lib/hooks";
import { useWallet } from "@/lib/wallet";
import { shortName, Ticker } from "./moment-ui";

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
  const moments = useMoments();
  const now = useNow(30_000);
  const router = useRouter();
  const byId = new Map<string, MomentView>((moments.data ?? []).map((m) => [m.id, m]));
  const next = moments.data?.find((m) => (m.status === "UPCOMING" || m.status === "OPEN") && m.dateConfirmed);

  const settled = (trades.data ?? []).filter((t) => t.state === "SETTLED");
  const net = settled.reduce((s, t) => s + toUsd(t.realizedPnl), 0);
  const open = (trades.data ?? []).filter((t) => ["OPEN", "LIVE", "CLOSING", "SIGNED"].includes(t.state)).length;

  const nextLine = next ? (
    <Link className="abtn abtn-go" href={`/app/m/${next.id}`}>
      {shortName(next.name)} reports {when(next.eventTs, now)} <span className="arr" aria-hidden="true">→</span>
    </Link>
  ) : (
    <Link className="abtn" href="/app">
      See this week
    </Link>
  );

  return (
    <div className="awrap">
      <div className="ptitle">
        <h1>Your trades</h1>
        {trades.data && trades.data.length > 0 && (
          <div className="tsum">
            <div>
              <span className="label">Open</span>
              <span className="num v">{open}</span>
            </div>
            <div>
              <span className="label">Settled</span>
              <span className="num v">{settled.length}</span>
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
          <button type="button" className="abtn abtn-go" onClick={() => w.setPickerOpen(true)}>
            Connect wallet
          </button>
        </div>
      ) : trades.loading ? (
        <TableSkeleton />
      ) : trades.error && !trades.data ? (
        <div className="empty" role="alert">
          <h2>Your trades didn&apos;t load.</h2>
          <p>{trades.error}</p>
          <button type="button" className="abtn" onClick={trades.reload}>
            Try again
          </button>
        </div>
      ) : !trades.data?.length ? (
        <div className="empty">
          <h2>No trades yet.</h2>
          <p>Pick a moment, pick a side and set your max loss. It closes itself after the results.</p>
          {nextLine}
        </div>
      ) : (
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
              {trades.data.map((t) => {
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
          {next && (
            <p className="fine2" style={{ marginTop: 20 }}>
              Next: {shortName(next.name)} reports {when(next.eventTs, now)}.{" "}
              <Link className="textlink" href={`/app/m/${next.id}`}>
                Take a side
              </Link>
            </p>
          )}
        </div>
      )}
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
