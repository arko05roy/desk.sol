import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { PHOENIX_API_URL } from "@desk/shared";
import { PhoenixClient, isListed } from "./phoenix.js";
import type { OpenIsolatedResult, PerpMarket, PerpPosition, PerpVenue } from "./types.js";

/**
 * Phoenix Rise adapter (mainnet, PRD §6.3). Behind PERP_VENUE=rise and OFF in v0:
 * C4 scope is read-only. It reads markets and mark prices and builds the isolated
 * market-order instructions via Phoenix REST, but never sends them.
 *
 * Not implemented yet, by design (see PRD §9):
 *  - delegation to the router/keeper (`buildDelegateTrader`, open question 2)
 *  - close and position reads (need Phoenix trader-state endpoints)
 */

export interface ApiAccountMeta {
  pubkey: string;
  isSigner: boolean;
  isWritable: boolean;
}
export interface ApiInstruction {
  programId: string;
  keys: ApiAccountMeta[];
  data: number[];
}

/** Converts Phoenix's `ApiInstructionResponse[]` to web3.js instructions, validating shape. */
export function toInstructions(raw: unknown): TransactionInstruction[] {
  if (!Array.isArray(raw)) throw new Error("Phoenix ix response is not an array");
  return raw.map((r: ApiInstruction, i) => {
    if (typeof r?.programId !== "string" || !Array.isArray(r.keys) || !Array.isArray(r.data)) {
      throw new Error(`Phoenix ix[${i}] malformed`);
    }
    if (!r.data.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) {
      throw new Error(`Phoenix ix[${i}] data is not bytes`);
    }
    return new TransactionInstruction({
      programId: new PublicKey(r.programId),
      keys: r.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: !!k.isSigner, isWritable: !!k.isWritable })),
      data: Buffer.from(r.data),
    });
  });
}

export interface RiseConfig {
  baseUrl?: string;
  /** Flight builder code (PRD §6.3); registration and max bps are open question 1. */
  flightBuilderAuthority?: string;
  flightFeeCollectorTrader?: string;
  fetchImpl?: typeof fetch;
}

export class RisePerpVenue implements PerpVenue {
  private readonly phx: PhoenixClient;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly cfg: RiseConfig = {}) {
    this.baseUrl = cfg.baseUrl ?? PHOENIX_API_URL;
    this.phx = new PhoenixClient(this.baseUrl);
    this.fetchImpl = cfg.fetchImpl ?? fetch;
  }

  async markets(): Promise<PerpMarket[]> {
    return (await this.phx.markets()).filter(isListed).map((m) => ({
      symbol: m.symbol,
      maxLeverage: m.leverageTiers[0]?.maxLeverage ?? 1,
      tickSize: m.tickSize ?? 0,
      // Rise supports isolated subaccounts on every market (PRD R2).
      isolatedSupported: true,
    }));
  }

  async markPrice(symbol: string): Promise<number> {
    return (await this.phx.markPrice(symbol)).price;
  }

  /** Builds (does not send) `place-isolated-market-order` for a fresh isolated subaccount. */
  async buildOpenIsolated(p: {
    authority: PublicKey;
    symbol: string;
    side: "UP" | "DOWN";
    marginUsdc: bigint;
    leverage: number;
    delegate: PublicKey;
  }): Promise<OpenIsolatedResult> {
    if (!p.delegate.equals(p.authority)) {
      throw new Error("RisePerpVenue: delegation is not implemented (PRD §9 open question 2)");
    }
    const mark = await this.markPrice(p.symbol);
    const notionalUsd = (Number(p.marginUsdc) / 1e6) * p.leverage;
    const body = {
      authority: p.authority.toBase58(),
      symbol: p.symbol,
      side: p.side === "UP" ? "bid" : "ask",
      quantity: notionalUsd / mark,
      transferAmount: Number(p.marginUsdc),
      targetLeverage: p.leverage,
      isReduceOnly: false,
      ...(this.cfg.flightBuilderAuthority && { flightBuilderAuthority: this.cfg.flightBuilderAuthority }),
      ...(this.cfg.flightFeeCollectorTrader && { flightFeeCollectorTrader: this.cfg.flightFeeCollectorTrader }),
    };
    const res = await this.fetchImpl(`${this.baseUrl}/v1/ix/place-isolated-market-order`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const json: unknown = await res.json();
    if (!res.ok) throw new Error(`Phoenix build failed (HTTP ${res.status}): ${JSON.stringify(json).slice(0, 200)}`);
    return { ixs: toInstructions(json), positionRef: `${p.authority.toBase58()}:${p.symbol}:isolated` };
  }

  async buildClose(): Promise<TransactionInstruction[]> {
    throw new Error("RisePerpVenue.buildClose: not implemented in v0 (read-only adapter)");
  }

  async position(): Promise<PerpPosition> {
    throw new Error("RisePerpVenue.position: not implemented in v0 (read-only adapter)");
  }
}
