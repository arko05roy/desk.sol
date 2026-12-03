import { PHOENIX_API_URL } from "@desk/shared";

/** Subset of `GET /v1/view/exchange/markets` that desk.sol reads. */
export interface PhoenixMarket {
  symbol: string;
  marketStatus: string;
  marketPubkey: string;
  takerFee: number;
  tickSize?: number;
  isolatedOnly: boolean;
  leverageTiers: { maxLeverage: number; maxSizeBaseLots: number }[];
  riskFactors: { maintenanceBps: number };
  metadata: {
    name: string;
    assetClass: string | null;
    earningsDatesV2?: { date: string; time: string }[];
  };
}

export interface PhoenixStat {
  symbol: string;
  timestamp_ms: string;
  mark_price: number;
  oracle_price: number;
}

/** The sim market parameters desk.sol mirrors from one Phoenix market. */
export interface MirroredParams {
  symbol: string;
  maxLeverageBps: number;
  /** Maintenance margin as bps of notional. */
  mmBps: number;
  /** Phoenix taker fee rounded UP to whole bps, so max-loss quotes never under-count fees. */
  takerFeeBps: number;
}

/** Asset classes desk.sol lists: equities and ETFs (Phoenix tags both "equities"). */
export const LISTED_ASSET_CLASSES = new Set(["equities"]);

/**
 * Phoenix expresses maintenance as a fraction of initial margin (`maintenanceBps`,
 * e.g. 5_000 = 50%), and initial margin at max leverage is 1/maxLeverage of notional.
 * So maintenance as bps of notional is `maintenanceBps / maxLeverage`
 * (NVDA: 5_000 / 20 = 250 bps = 2.5%).
 */
export function mirrorParams(m: PhoenixMarket): MirroredParams {
  const tier = m.leverageTiers[0];
  if (!tier || !(tier.maxLeverage >= 1)) throw new Error(`${m.symbol}: no leverage tier`);
  const maxLeverageBps = Math.round(tier.maxLeverage * 10_000);
  const mmBps = Math.ceil(m.riskFactors.maintenanceBps / tier.maxLeverage);
  const takerFeeBps = Math.ceil(m.takerFee * 10_000 - 1e-9);
  // The sim rejects markets where a max-leverage position would be born liquidatable.
  if (mmBps * maxLeverageBps >= 10_000 * 10_000) throw new Error(`${m.symbol}: mm >= initial margin`);
  return { symbol: m.symbol, maxLeverageBps, mmBps, takerFeeBps };
}

export function isListed(m: PhoenixMarket): boolean {
  return m.marketStatus === "active" && LISTED_ASSET_CLASSES.has(m.metadata.assetClass ?? "");
}

/** Keyless Phoenix REST reader (mainnet). */
export class PhoenixClient {
  constructor(private readonly baseUrl = PHOENIX_API_URL) {}

  private async get<T>(path: string): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`Phoenix ${path}: HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  markets(): Promise<PhoenixMarket[]> {
    return this.get<PhoenixMarket[]>("/v1/view/exchange/markets");
  }

  async latestStats(): Promise<PhoenixStat[]> {
    return (await this.get<{ markets: PhoenixStat[] }>("/v1/markets/stats/latest")).markets;
  }

  /** Mark price plus the mainnet slot it was read at. */
  async markPrice(symbol: string): Promise<{ price: number; slot: number }> {
    const r = await this.get<{ markPrice: { price: number; slot: number } }>(
      `/v1/market/${encodeURIComponent(symbol)}/mark-price`,
    );
    return r.markPrice;
  }
}

/** Decimal USD price -> 8-dp integer, exact for prices with <= 8 decimals. */
export function toPriceE8(price: number): bigint {
  if (!Number.isFinite(price) || price <= 0) throw new RangeError(`bad price ${price}`);
  const [w = "0", f = ""] = price.toFixed(8).split(".");
  return BigInt(w) * 100_000_000n + BigInt(f.padEnd(8, "0").slice(0, 8));
}
