/**
 * HTTP for keyless public sources: browser-like UA where a site needs one, retries with
 * backoff, a per-host minimum gap, and an on-disk cache so a 6-hourly sync stays polite.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const CACHE_DIR = process.env.CALENDAR_CACHE_DIR ?? join(import.meta.dirname, "..", "..", ".cache");
export const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
/** SEC asks for a descriptive agent; set SEC_USER_AGENT to include a contact in production. */
export const SEC_UA = process.env.SEC_USER_AGENT ?? "desk.sol calendar-sync";

const MIN_GAP_MS: Record<string, number> = {
  "api.nasdaq.com": 300,
  "data.sec.gov": 150, // ≤ 10 req/s
  "efts.sec.gov": 150,
  "news.google.com": 1_000,
};
const lastHit = new Map<string, number>();

async function throttle(host: string) {
  const gap = MIN_GAP_MS[host] ?? 0;
  const wait = (lastHit.get(host) ?? 0) + gap - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastHit.set(host, Date.now());
}

export interface FetchOpts {
  /** Serve from cache if younger than this. 0 = no cache. */
  ttlS?: number;
  /** A body that fails this is retried and never cached (bot-wall pages come back as 200). */
  validate?: (body: string) => boolean;
  headers?: Record<string, string>;
}

export async function fetchText(url: string, opts: FetchOpts = {}): Promise<string> {
  const key = join(CACHE_DIR, createHash("sha256").update(url).digest("hex"));
  if (opts.ttlS) {
    try {
      if (Date.now() - statSync(key).mtimeMs < opts.ttlS * 1000) {
        const cached = readFileSync(key, "utf8");
        if (!opts.validate || opts.validate(cached)) return cached;
      }
    } catch {
      /* miss */
    }
  }
  const host = new URL(url).host;
  const ua = host.endsWith("sec.gov") ? SEC_UA : BROWSER_UA;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    await throttle(host);
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": ua, Accept: "application/json, text/xml, */*", ...opts.headers },
        signal: AbortSignal.timeout(20_000),
      });
      if (res.status === 429 || res.status >= 500) throw new Error(`${res.status} ${url}`);
      if (!res.ok) throw Object.assign(new Error(`${res.status} ${url}`), { permanent: true });
      const body = await res.text();
      if (opts.validate && !opts.validate(body)) throw new Error(`unexpected body from ${url}: ${body.slice(0, 60).replace(/\s+/g, " ")}`);
      if (opts.ttlS) {
        mkdirSync(CACHE_DIR, { recursive: true });
        writeFileSync(key, body);
      }
      return body;
    } catch (e) {
      lastErr = e;
      if ((e as { permanent?: boolean }).permanent) break;
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    }
  }
  throw lastErr;
}

const isJson = (b: string) => {
  try {
    JSON.parse(b);
    return true;
  } catch {
    return false;
  }
};

export async function fetchJson<T>(url: string, opts: FetchOpts = {}): Promise<T> {
  return JSON.parse(await fetchText(url, { ...opts, validate: isJson })) as T;
}
