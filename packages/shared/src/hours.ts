/**
 * Hour ids and the published Hourly rule (PRD v2 §3.1.2). Shared by the hour-creator and
 * the API's timeline, so an upcoming hour shows the exact rule its market will carry.
 */
import type { AssetClass, HourSession } from "./sessions.js";

const iso = (s: number) => new Date(s * 1000).toISOString();
const ymdh = (s: number) => iso(s).slice(0, 13);

/** `{SYMBOL}-{YYYYMMDDHH}`; test-mode hours that don't start on the hour add `MM`. */
export function hourId(symbol: string, startS: number): string {
  const mm = iso(startS).slice(14, 16);
  return `${symbol}-${ymdh(startS).replace(/[-T]/g, "")}${mm === "00" ? "" : mm}`;
}

const SESSION_NAME: Record<AssetClass, string> = {
  equities: "US stock market",
  commodities: "futures market",
  fx: "FX market",
};

/** The published rule for an hour's Up/Down market (PRD v2 §3.1.2). */
export function hourRuleText(p: {
  symbol: string;
  assetClass: AssetClass;
  startS: number;
  endS: number;
  session: HourSession;
  boundBps: number;
}): string {
  const at = (s: number) => `${iso(s).slice(0, 19).replace("T", " ")} UTC`;
  const parts = [
    `Up if ${p.symbol}'s Phoenix mark price at ${at(p.endS)} is above its open price; otherwise Down. A tie is Down.`,
    `The open price is the Phoenix mark price posted on-chain in the transaction that opened this market, at or just after ${at(p.startS)}.`,
    "The closing price is the first relayed Phoenix mark price posted on-chain at or after the close, if posted within 60 seconds; otherwise the last one posted before it.",
  ];
  if (p.session !== "OPEN") {
    parts.push(
      `While the ${SESSION_NAME[p.assetClass]} is closed, this is Phoenix's order-book price, which Phoenix keeps within ±${(p.boundBps / 100).toFixed(2)}% of the last session price.`,
    );
  }
  if (p.session === "REOPEN") {
    parts.push(`The ${SESSION_NAME[p.assetClass]} reopens during this hour; Phoenix's price moves to the market price at the reopen.`);
  }
  return parts.join(" ");
}
