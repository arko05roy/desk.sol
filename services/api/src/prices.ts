/**
 * Live prices for quotes, the calendar and the WS feed, read on demand (serverless: no
 * background loop). The price is the Phoenix mainnet mark, the same number the relay posts
 * on-chain; `/trades/build` puts that exact post into the user's transaction, so the fill
 * and the quote use the same price.
 *
 * A devnet override on the sim market (scripted e2e gaps) wins, as it does on-chain.
 */
import { MAX_PRICE_AGE_S } from "@desk/shared";
import { toPriceE8, type PhoenixClient, type SimClient, type SimMarketState } from "@desk/venues";

export interface Price {
  symbol: string;
  /** 8 dp. */
  priceE8: bigint;
  /** Phoenix publish time (unix s). 0 for a devnet override. */
  publishTs: number;
  /** Mainnet slot observed with the price (evidence). */
  sourceSlot: bigint;
  /** Young enough that, posted now, the program will still take it after the user signs. */
  fresh: boolean;
  override: boolean;
  market: SimMarketState;
}

/** Time left for the user to sign and send before the program would call the price stale. */
const SIGN_MARGIN_S = 20;
const PRICE_TTL_MS = Number(process.env.PRICE_TTL_MS ?? 4_000);
const MARKETS_TTL_MS = 60_000;

export class PriceBook {
  private book = new Map<string, Price>();
  private loadedAt = 0;
  private markets: SimMarketState[] = [];
  private marketsAt = 0;
  private inflight: Promise<void> | null = null;

  constructor(
    private readonly sim: Pick<SimClient, "fetchMarkets">,
    private readonly phx: Pick<PhoenixClient, "latestStats" | "markPrice">,
  ) {}

  /** Refresh if older than PRICE_TTL_MS. Concurrent callers share one fetch. */
  async ensureFresh(): Promise<void> {
    if (Date.now() - this.loadedAt < PRICE_TTL_MS) return;
    this.inflight ??= this.refresh().finally(() => (this.inflight = null));
    await this.inflight;
  }

  async refresh(): Promise<void> {
    if (Date.now() - this.marketsAt > MARKETS_TTL_MS || !this.markets.length) {
      this.markets = await this.sim.fetchMarkets();
      this.marketsAt = Date.now();
    }
    const first = this.markets.find((m) => m.active);
    const [stats, observed] = await Promise.all([
      this.phx.latestStats(),
      first ? this.phx.markPrice(first.symbol).catch(() => ({ slot: 0 })) : { slot: 0 },
    ]);
    const bySymbol = new Map(stats.map((s) => [s.symbol, s]));
    const now = Math.floor(Date.now() / 1000);
    const next = new Map<string, Price>();
    for (const m of this.markets) {
      if (m.overridePriceE8 > 0n) {
        next.set(m.symbol, { symbol: m.symbol, priceE8: m.overridePriceE8, publishTs: 0, sourceSlot: 0n, fresh: m.active, override: true, market: m });
        continue;
      }
      const s = bySymbol.get(m.symbol);
      if (!s || !(s.mark_price > 0)) continue;
      const publishTs = Math.floor(Number(s.timestamp_ms) / 1000);
      next.set(m.symbol, {
        symbol: m.symbol,
        priceE8: toPriceE8(s.mark_price),
        publishTs,
        sourceSlot: BigInt(observed.slot),
        fresh: m.active && now - publishTs <= MAX_PRICE_AGE_S - SIGN_MARGIN_S,
        override: false,
        market: m,
      });
    }
    this.book = next;
    this.loadedAt = Date.now();
  }

  get(symbol: string): Price | undefined {
    return this.book.get(symbol);
  }

  /** Seconds since the last successful read. */
  ageS(): number {
    return this.loadedAt ? (Date.now() - this.loadedAt) / 1000 : Infinity;
  }
}
