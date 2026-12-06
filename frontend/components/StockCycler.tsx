"use client";

import { useEffect, useState } from "react";
import { brandColor } from "./app/moment-ui";

const STOCKS: [symbol: string, name: string][] = [
  ["ANT", "Anthropic"],
  ["GOOGL", "Google"],
  ["NFLX", "Netflix"],
  ["NVDA", "Nvidia"],
  ["SPCX", "SpaceX"],
  ["TSLA", "Tesla"],
  ["META", "Meta"],
  ["AAPL", "Apple"],
  ["AMZN", "Amazon"],
  ["MSFT", "Microsoft"],
  ["AMD", "AMD"],
  ["ARM", "Arm"],
  ["AVGO", "Broadcom"],
  ["BABA", "Alibaba"],
  ["CBRS", "Cerebras"],
  ["COIN", "Coinbase"],
  ["CRM", "Salesforce"],
  ["CRWD", "CrowdStrike"],
  ["CRWV", "CoreWeave"],
  ["CSCO", "Cisco"],
  ["DELL", "Dell"],
  ["HOOD", "Robinhood"],
  ["IBM", "IBM"],
  ["INTC", "Intel"],
  ["LLY", "Eli Lilly"],
  ["MSTR", "Strategy"],
  ["MU", "Micron"],
  ["NBIS", "Nebius"],
  ["NET", "Cloudflare"],
  ["ORCL", "Oracle"],
  ["PANW", "Palo Alto"],
  ["PLTR", "Palantir"],
  ["QCOM", "Qualcomm"],
  ["SKHY", "SK hynix"],
  ["SNDK", "SanDisk"],
  ["SNOW", "Snowflake"],
  ["TSM", "TSMC"],
];

/** Hero word that morphs through stock names, each with its logo chip. */
export function StockCycler() {
  const [i, setI] = useState(0);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = setInterval(() => setI((n) => (n + 1) % STOCKS.length), 2000);
    return () => clearInterval(id);
  }, []);

  const [sym, name] = STOCKS[i];
  const c = brandColor(sym) === "#4f9ca6" ? "#111111" : brandColor(sym);
  return (
    <span className="cycler" aria-hidden="true">
      <span key={sym} className="coin-word cycler-item">
        <span className="coin" style={{ ["--c" as string]: c, ["--src" as string]: `url(/logos/${sym}.svg)` }} />
        {name}
      </span>
    </span>
  );
}
