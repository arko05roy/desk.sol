/** Money is 6-dp base units on the wire. Every money number renders through here. */
const UNIT = 1_000_000;

export const toUsd = (base: string | bigint | null | undefined): number => (base == null ? 0 : Number(base) / UNIT);

const usdFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** $50.00 */
export const usd = (n: number) => usdFmt.format(Math.abs(n) < 0.005 ? 0 : n);
/** $50.00 from base units */
export const usdBase = (base: string | bigint | null | undefined) => usd(toUsd(base));
/** +$6.39 / −$1.10 */
export function signedUsd(n: number): string {
  if (Math.abs(n) < 0.005) return usd(0);
  return `${n > 0 ? "+" : "−"}${usd(Math.abs(n))}`;
}
/** Whole dollars when round: $50 rather than $50.00 (presets, button). */
export const usdShort = (n: number) => (Number.isInteger(n) ? `$${n.toLocaleString("en-US")}` : usd(n));

/** Stock price: $198.40, more digits under $10. */
export function price(n: number): string {
  const d = n < 10 ? 4 : 2;
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}

/** ±8.2% from bps */
export const moveBps = (bps: number | null) => (bps == null ? "n/a" : `±${(bps / 100).toFixed(1)}%`);
/** +8.0% / −3.1% */
export function pct(n: number, digits = 1): string {
  if (Math.abs(n) < 0.05 / 10 ** (digits - 1)) return `${(0).toFixed(digits)}%`;
  return `${n > 0 ? "+" : "−"}${Math.abs(n).toFixed(digits)}%`;
}

export const shortAddr = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

/* ── Time: always the viewer's own clock (the beachhead trades US earnings from Asia) ── */

const dayFmt = new Intl.DateTimeFormat("en-GB", { weekday: "long" });
const dateFmt = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });
const timeFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZoneName: "short" });

export const weekday = (iso: string) => dayFmt.format(new Date(iso));
export const shortDate = (iso: string) => dateFmt.format(new Date(iso));
export const localTime = (iso: string) => timeFmt.format(new Date(iso));
export const dateTime = (iso: string) => `${shortDate(iso)}, ${localTime(iso)}`;

/** "Thursday" this week, "Thu 18 Dec" further out. */
export function when(iso: string, now = Date.now()): string {
  const d = new Date(iso).getTime();
  const days = (d - now) / 86_400_000;
  if (days > -1 && days < 6) {
    const today = new Date(now).toDateString() === new Date(d).toDateString();
    if (today) return "today";
    const tmr = new Date(now + 86_400_000).toDateString() === new Date(d).toDateString();
    if (tmr) return "tomorrow";
    return weekday(iso);
  }
  return shortDate(iso);
}

export const timingText = (t: "BMO" | "AMC" | "UNKNOWN") =>
  t === "BMO" ? "before the open" : t === "AMC" ? "after the close" : "time not announced";

/** 2d 04:12:09 / 04:12:09 */
export function countdown(ms: number): string {
  if (ms <= 0) return "00:00:00";
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86_400);
  const hh = String(Math.floor((s % 86_400) / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return d > 0 ? `${d}d ${hh}:${mm}:${ss}` : `${hh}:${mm}:${ss}`;
}

/** "3h 12m", "2d 4h", "45s" */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** Token base units (6 dp) as an amount, trailing zeros trimmed. */
export function fmtTokens(base: string | bigint | null | undefined): string {
  const n = Number(base ?? 0) / 1e6;
  return n.toLocaleString("en-US", { maximumFractionDigits: n >= 100 ? 2 : 6 });
}

/** A yearly rate (0.12 = 12%) as "12.0%/yr"; "n/a" when unknown. */
export const apr = (r: number | null | undefined) => (r == null || !Number.isFinite(r) ? "n/a" : `${(r * 100).toFixed(Math.abs(r) < 0.1 ? 1 : 0)}%/yr`);
