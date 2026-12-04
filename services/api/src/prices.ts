/**
 * Live prices for quotes and the WS feed: the sim markets' on-chain relayed prices
 * (devnet: the Phoenix mainnet mark), read in one call every few seconds. That is the
 * price trades actually execute at, so quotes and fills can't disagree.
 */
import { MAX_PRICE_AGE_S } from "@desk/shared";
import type { SimClient, SimMarketState } from "@desk/venues";

export interface Price {
  symbol: string;
  /** 8 dp. */
  priceE8: bigint;
  /** Source publish time (unix s). 0 for a devnet override. */
  publishTs: number;
  /** Mainnet slot observed with the price (evidence). */
  sourceSlot: bigint;
  /** Within MAX_PRICE_AGE_S, so the program will accept it. */
  fresh: boolean;
  market: SimMarketState;
}

export class PriceBook {
  private book = new Map<string, Price>();
  private loadedAt = 0;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly sim: Pick<SimClient, "fetchMarkets">,
    private readonly intervalMs = 4_000,
  ) {}

  async start(): Promise<void> {
    await this.refresh();
    this.timer = setInterval(() => void this.refresh().catch(() => {}), this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async refresh(): Promise<void> {
    const markets = await this.sim.fetchMarkets();
    const now = Math.floor(Date.now() / 1000);
    const next = new Map<string, Price>();
    for (const m of markets) {
      const override = m.overridePriceE8 > 0n;
      next.set(m.symbol, {
        symbol: m.symbol,
        priceE8: override ? m.overridePriceE8 : m.relayPriceE8,
        publishTs: override ? 0 : m.relayPublishTs,
        sourceSlot: m.relaySourceSlot,
        fresh: m.active && (override || (m.relayPriceE8 > 0n && now - m.relayPublishTs <= MAX_PRICE_AGE_S)),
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
