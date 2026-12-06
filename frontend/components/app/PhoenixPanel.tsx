"use client";

import type { PhoenixPositionView } from "@desk/sdk";
import { useState } from "react";
import { api, errorText } from "@/lib/api";
import { price } from "@/lib/format";
import { Ticker } from "./moment-ui";

/**
 * Read-only: a wallet's real Phoenix mainnet positions with their liquidation prices.
 * Protecting them goes live with mainnet routing; on devnet, cover works on desk.sol positions.
 */
export function PhoenixPanel({ wallet }: { wallet: string | null }) {
  const [typed, setAddr] = useState<string | null>(null);
  const addr = typed ?? wallet ?? "";
  const [rows, setRows] = useState<PhoenixPositionView[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function load() {
    if (!addr) return;
    setLoading(true);
    setErr(null);
    try {
      setRows((await api.phoenixPositions(addr.trim())).positions);
    } catch (e) {
      setRows(null);
      setErr(errorText(e, "Couldn't read Phoenix right now."));
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="tt-phx" aria-label="Your Phoenix positions">
      <h2 className="tbl-h">Already trading on Phoenix?</h2>
      <p className="dim">
        Paste a wallet to see its live Phoenix positions and where each one gets liquidated.
        Protecting them goes live with mainnet routing.
      </p>
      <form
        className="tt-phx-form"
        onSubmit={(e) => {
          e.preventDefault();
          void load();
        }}
      >
        <input
          className="num"
          value={addr}
          onChange={(e) => setAddr(e.target.value)}
          placeholder="Phoenix wallet address"
          aria-label="Phoenix wallet address"
          spellCheck={false}
        />
        <button type="submit" className="abtn abtn-line" disabled={!addr || loading}>
          {loading ? "Reading…" : "Show positions"}
        </button>
      </form>
      {err && <p className="note note-warn">{err}</p>}
      {rows && rows.length === 0 && <p className="dim">No open Phoenix positions on this wallet.</p>}
      {rows && rows.length > 0 && (
        <ul className="tt-pos-list">
          {rows.map((p) => (
            <li key={`${p.symbol}-${p.side}`} className="tt-pos-row">
              <Ticker symbol={p.symbol} />
              <span className="mrow-name">
                <b>
                  {p.symbol} {p.side === "UP" ? "Up" : "Down"} <span className="pill">Phoenix mainnet</span>
                </b>
                <span className="num">
                  entry {price(p.entryPrice)} · liq {p.liqPrice !== null ? price(p.liqPrice) : "n/a"}
                </span>
              </span>
              <button type="button" className="abtn abtn-line" disabled title={p.reason}>
                Protect · soon
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
