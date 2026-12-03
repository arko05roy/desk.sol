import { randomBytes } from "node:crypto";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MAX_PRICE_AGE_S } from "@desk/shared";
import type { SimClient } from "./sim.js";
import * as m from "./sim-math.js";
import type { OpenIsolatedResult, PerpMarket, PerpPosition, PerpVenue } from "./types.js";

const E8 = 100_000_000;

/** PerpVenue over desk_perp_sim (devnet). positionRef = the position PDA, base58. */
export class SimPerpVenue implements PerpVenue {
  constructor(
    readonly sim: SimClient,
    readonly mint: PublicKey,
  ) {}

  async markets(): Promise<PerpMarket[]> {
    return (await this.sim.fetchMarkets())
      .filter((x) => x.active)
      .map((x) => ({ symbol: x.symbol, maxLeverage: x.maxLeverageBps / 10_000, tickSize: 0.01, isolatedSupported: true }));
  }

  /** The price the program would use right now (8 dp), or throws if it would refuse. */
  async markPriceE8(symbol: string): Promise<bigint> {
    const mk = await this.sim.fetchMarket(symbol);
    if (!mk) throw new Error(`no sim market ${symbol}`);
    if (mk.overridePriceE8 > 0n) return mk.overridePriceE8;
    if (mk.priceSource !== "relay") throw new Error(`${symbol}: Pyth-priced markets need a price account`);
    const age = Math.floor(Date.now() / 1000) - mk.relayPublishTs;
    if (mk.relayPriceE8 === 0n || age > MAX_PRICE_AGE_S) throw new Error(`${symbol}: price stale (${age}s)`);
    return mk.relayPriceE8;
  }

  async markPrice(symbol: string): Promise<number> {
    return Number(await this.markPriceE8(symbol)) / E8;
  }

  async buildOpenIsolated(p: {
    authority: PublicKey;
    symbol: string;
    side: "UP" | "DOWN";
    marginUsdc: bigint;
    leverage: number;
    delegate: PublicKey;
    nonce?: bigint;
  }): Promise<OpenIsolatedResult> {
    const nonce = p.nonce ?? randomBytes(8).readBigUInt64LE();
    const ix = await this.sim.openIsolated({
      owner: p.authority,
      symbol: p.symbol,
      nonce,
      side: p.side,
      margin: p.marginUsdc,
      leverageBps: Math.round(p.leverage * 10_000),
      delegate: p.delegate,
      mint: this.mint,
      ownerToken: getAssociatedTokenAddressSync(this.mint, p.authority, true),
    });
    return { ixs: [ix], positionRef: this.sim.positionPda(p.authority, nonce).toBase58() };
  }

  /** `authority` is the signer: the owner, or the delegate (router PDA / keeper). */
  async buildClose(p: { authority: PublicKey; positionRef: string }): Promise<TransactionInstruction[]> {
    return [await this.settleIx("close", p.authority, p.positionRef)];
  }

  async buildLiquidate(p: { signer: PublicKey; positionRef: string }): Promise<TransactionInstruction[]> {
    return [await this.settleIx("liquidate", p.signer, p.positionRef)];
  }

  private async settleIx(kind: "close" | "liquidate", signer: PublicKey, ref: string) {
    const position = new PublicKey(ref);
    const pos = await this.sim.fetchPosition(position);
    if (!pos) throw new Error(`position ${ref} not found (already settled?)`);
    return this.sim.settle({
      kind,
      signer,
      position,
      owner: pos.owner,
      market: pos.market,
      mint: this.mint,
      ownerToken: getAssociatedTokenAddressSync(this.mint, pos.owner, true),
    });
  }

  async position(ref: string): Promise<PerpPosition> {
    const pos = await this.sim.fetchPosition(new PublicKey(ref));
    if (!pos) throw new Error(`position ${ref} not found`);
    const market = (await this.sim.fetchMarkets()).find((x) => x.address.equals(pos.market));
    if (!market) throw new Error(`market for ${ref} not found`);
    const mark = await this.markPriceE8(market.symbol);
    const upnl = m.pnl(pos.side, pos.notional, pos.entryPriceE8, mark);
    return {
      size: Number(pos.notional) / 1e6 / (Number(pos.entryPriceE8) / E8),
      entry: Number(pos.entryPriceE8) / E8,
      mark: Number(mark) / E8,
      unrealizedPnl: upnl,
      margin: pos.margin,
      liqPrice: Number(m.liqPrice(pos.side, pos.margin, pos.notional, BigInt(market.mmBps), pos.entryPriceE8)) / E8,
    };
  }
}
