/**
 * Company context for the moment page: profile + key stats and ~2 years of daily prices
 * (Nasdaq's public API), and the last two weeks of headlines (Google News RSS). All keyless,
 * the same sources calendar-sync uses. Cached in memory per instance.
 *
 * Google News RSS is licensed for personal, non-commercial use: fine for the devnet beta,
 * swap for a licensed news feed before mainnet.
 */
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const NASDAQ = "https://api.nasdaq.com/api";
const TICKER = /^[A-Z0-9.]{1,8}$/;

type Cached = { at: number; body: unknown };
const cache = new Map<string, Cached>();
const TTL = 10 * 60_000;

async function nasdaq<T>(path: string): Promise<T | null> {
  try {
    const r = await fetch(NASDAQ + path, { headers: { "user-agent": UA, accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    // Nasdaq answers bot checks with an HTML page and HTTP 200: only JSON counts.
    const text = await r.text();
    return text.startsWith("{") ? (JSON.parse(text) as T) : null;
  } catch {
    return null;
  }
}

const num = (s: string | null | undefined) => {
  const n = Number(String(s ?? "").replace(/[$,%]/g, ""));
  return Number.isFinite(n) && n !== 0 ? n : null;
};
const mdy = (s: string) => {
  const [m, d, y] = s.split("/");
  return `${y}-${m!.padStart(2, "0")}-${d!.padStart(2, "0")}`;
};

async function profile(t: string) {
  type V = { value: string | null } | undefined;
  type S = { data: { summaryData: Record<string, V> } | null };
  type P = { data: Record<string, V> | null };
  const [s, p] = await Promise.all([
    nasdaq<S>(`/quote/${t}/summary?assetclass=stocks`),
    nasdaq<P>(`/company/${t}/company-profile`),
  ]);
  const sd = s?.data?.summaryData ?? {};
  const pd = p?.data ?? {};
  const [hi, lo] = String(sd.FiftTwoWeekHighLow?.value ?? "").split("/");
  return {
    sector: sd.Sector?.value ?? pd.Sector?.value ?? null,
    industry: sd.Industry?.value ?? pd.Industry?.value ?? null,
    marketCap: num(sd.MarketCap?.value),
    high52: num(hi),
    low52: num(lo),
    prevClose: num(sd.PreviousClose?.value),
    target1y: num(sd.OneYrTarget?.value),
    description: pd.CompanyDescription?.value ?? null,
    url: pd.CompanyUrl?.value ?? null,
  };
}

async function history(t: string) {
  type H = { data: { tradesTable: { rows: { date: string; close: string; open: string }[] | null } | null } | null };
  const to = new Date();
  const from = new Date(to.getTime() - 800 * 86_400_000);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const h = await nasdaq<H>(`/quote/${t}/historical?assetclass=stocks&fromdate=${iso(from)}&todate=${iso(to)}&limit=9999`);
  return (h?.data?.tradesTable?.rows ?? [])
    .map((r) => ({ d: mdy(r.date), c: num(r.close), o: num(r.open) }))
    .filter((b): b is { d: string; c: number; o: number } => b.c !== null && b.o !== null)
    .sort((a, b) => a.d.localeCompare(b.d));
}

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

async function news(name: string, topic?: string) {
  const q = topic ? `${topic} when:14d` : `"${name}" stock when:14d`;
  try {
    const r = await fetch(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`, {
      headers: { "user-agent": UA },
      signal: AbortSignal.timeout(8000),
    });
    const xml = await r.text();
    const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1]!);
    const seen = new Set<string>();
    return items
      .map((it) => {
        const get = (tag: string) => decode(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(it)?.[1] ?? "").trim();
        const source = get("source");
        const sourceUrl = /<source url="([^"]+)"/.exec(it)?.[1] ?? null;
        // Titles end with " - Source"; the source is shown separately.
        const title = get("title").replace(new RegExp(`\\s+-\\s+${source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`), "");
        return { title, url: get("link"), source, sourceUrl, at: new Date(get("pubDate")).toISOString() };
      })
      .filter((n) => n.title && n.url.startsWith("https://") && !seen.has(n.title) && seen.add(n.title))
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 8);
  } catch {
    return null;
  }
}

export async function GET(req: Request, ctx: RouteContext<"/api/company/[ticker]">) {
  const { ticker } = await ctx.params;
  const t = ticker.toUpperCase();
  if (!TICKER.test(t)) return Response.json({ error: "Unknown ticker." }, { status: 400 });
  const sp = new URL(req.url).searchParams;
  const name = (sp.get("name") ?? t).slice(0, 80);
  // `topic`: a free news search for markets Nasdaq doesn't list (gold, EUR/USD, Anthropic).
  const topic = sp.get("topic")?.slice(0, 80) || undefined;
  const key = `${t}|${name}|${topic ?? ""}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return Response.json(hit.body);

  const [p, h, n] = await Promise.all(
    topic ? [null, [] as Awaited<ReturnType<typeof history>>, news(name, topic)] : [profile(t), history(t), news(name)],
  );
  const body = { profile: p, history: h, news: n };
  if (h.length || n?.length) cache.set(key, { at: Date.now(), body });
  return Response.json(body, { headers: { "cache-control": "public, max-age=300" } });
}
