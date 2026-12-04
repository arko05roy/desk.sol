/**
 * Earnings-date confirmation from company press releases, found through Google News RSS
 * search (free, keyless). Only headlines that start with the company's name and announce a
 * date or a results call count; results themselves, stock chatter and "unannounced" don't.
 */
import type { Timing } from "./moments.js";
import { fetchText } from "./http.js";

export interface Headline {
  title: string;
  url: string;
  source: string;
  publishedAt: string; // ISO
}

export interface Announcement extends Headline {
  /** The report date named in the headline, if any (YYYY-MM-DD). */
  date?: string;
  timing?: Timing;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_RE = MONTHS.map((m) => `${m}|${m.slice(0, 3)}\\.?`).join("|");

const ANNOUNCE =
  /\b(announces?|announced|to announce|to report|to release|to host|will (report|announce|release|host)|sets?|schedules?|scheduled)\b.{0,90}\b(results|earnings|conference call|earnings call|webcast|date)\b/i;
const REJECT = /\b(unannounced|not (yet )?announced|stock|shares|price target|downgrade|upgrade|(?<!to )reports? (record|strong|first|second|third|fourth|fiscal|q[1-4])|beats|misses|preview|likely|set to|is about to|about to|expect|tomorrow|today|live|analysts?|wall street|ahead of|amid|against|will (it|its|the)|who'?s|what)\b/i;
/** Media style: "Broadcom (AVGO) ...". Company releases don't put the ticker in the title. */
const MEDIA_TICKER = /\([A-Z]{1,5}\)/;

/** Company name as press releases write it: "Oracle Corporation" → "Oracle", "Marvell Technology, Inc." → "Marvell". */
export function shortName(name: string): string {
  return name
    .replace(/[,.]?\s+(inc\.?|corp\.?|corporation|company|co\.|holdings?( inc\.?)?|group|limited|ltd\.?|plc|n\.v\.|s\.a\.|technology|technologies|and company)\s*$/i, "")
    .replace(/[,.]?\s+(inc\.?|corp\.?|corporation|holdings?|technology|technologies)\s*$/i, "")
    .trim();
}

/** "Wednesday, December 9, 2026" / "Dec. 17" → YYYY-MM-DD. A year-less date takes the next occurrence after `published`. */
export function parseHeadlineDate(title: string, publishedAt: string): string | undefined {
  const m = new RegExp(`\\b(${MONTH_RE})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`, "i").exec(title);
  if (!m) return undefined;
  const month = MONTHS.findIndex((x) => x.startsWith(m[1]!.toLowerCase().replace(".", "").slice(0, 3))) + 1;
  const day = Number(m[2]);
  if (month < 1 || day < 1 || day > 31) return undefined;
  const pub = new Date(publishedAt);
  let year = m[3] ? Number(m[3]) : pub.getUTCFullYear();
  const iso = (y: number) => `${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  if (!m[3] && iso(year) < publishedAt.slice(0, 10)) year += 1;
  return iso(year);
}

function parseTiming(title: string): Timing | undefined {
  if (/\b(after (the )?(market|bell) close|after market|amc)\b/i.test(title)) return "AMC";
  if (/\b(before (the )?(market|bell) open|pre-?market|bmo)\b/i.test(title)) return "BMO";
  return undefined;
}

/** Keeps only headlines that announce a report date or results call for `companyName`. */
export function classify(companyName: string, headlines: Headline[]): Announcement[] {
  const name = shortName(companyName).toLowerCase();
  const out: Announcement[] = [];
  for (const h of headlines) {
    const t = h.title.trim();
    if (!t.toLowerCase().startsWith(name)) continue;
    if (!ANNOUNCE.test(t) || REJECT.test(t) || MEDIA_TICKER.test(t)) continue;
    const date = parseHeadlineDate(t, h.publishedAt);
    const timing = parseTiming(t);
    out.push({ ...h, ...(date ? { date } : {}), ...(timing ? { timing } : {}) });
  }
  return out;
}

const decode = (s: string) =>
  s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

/** Parses a Google News RSS document. Titles end with " - <Source>". */
export function parseRss(xml: string): Headline[] {
  const items = xml.match(/<item>[\s\S]*?<\/item>/g) ?? [];
  return items.map((it) => {
    const get = (tag: string) => decode(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(it)?.[1] ?? "").trim();
    const raw = get("title");
    const source = get("source");
    const title = source && raw.endsWith(` - ${source}`) ? raw.slice(0, -(source.length + 3)) : raw;
    return { title, url: get("link"), source, publishedAt: new Date(get("pubDate")).toISOString() };
  });
}

/** Announcement headlines for one company over the last `days` days. */
export async function announcements(companyName: string, days = 75): Promise<Announcement[]> {
  const name = shortName(companyName);
  // Search the announcement phrasing itself: a broad query returns 100 news items and pushes
  // the one press release out.
  const q = `intitle:"${name}" ("to announce" OR "to report" OR "to release" OR "to host" OR "announces date" OR "conference call" OR "earnings call" OR "will report") when:${days}d`;
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
  return classify(companyName, parseRss(await fetchText(url, { ttlS: 6 * 3_600 })));
}
