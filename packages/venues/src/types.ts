import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import type { Side } from "@desk/shared";

/**
 * Venue interfaces (PRD §5.2). Amounts are raw 6-dp base units as bigint.
 * Builders return unsigned instructions; nothing here signs for a user.
 */

export interface PerpMarket {
  symbol: string;
  maxLeverage: number;
  tickSize: number;
  isolatedSupported: boolean;
}

export interface PerpPosition {
  size: number;
  entry: number;
  mark: number;
  unrealizedPnl: bigint;
  margin: bigint;
  liqPrice: number;
}

export interface OpenIsolatedResult {
  ixs: TransactionInstruction[];
  /** Venue-specific handle for the new position (sim: position PDA). */
  positionRef: string;
}

export interface PerpVenue {
  markets(): Promise<PerpMarket[]>;
  markPrice(symbol: string): Promise<number>;
  buildOpenIsolated(p: {
    authority: PublicKey;
    symbol: string;
    side: Side;
    marginUsdc: bigint;
    leverage: number;
    delegate: PublicKey;
  }): Promise<OpenIsolatedResult>;
  buildClose(p: { authority: PublicKey; positionRef: string }): Promise<TransactionInstruction[]>;
  position(ref: string): Promise<PerpPosition>;
}

export interface CreatedMarket {
  market: PublicKey;
  marketId: bigint;
  signature: string;
}

export interface BuyYesQuote {
  /** YES tokens out, net of the 2% fee. */
  yesOut: bigint;
  feeUsdc: bigint;
  /** yesOut minus slippage tolerance; pass to buildBuyYes. */
  minYesOut: bigint;
}

export interface ProtectionVenue {
  /** Creates the market and seeds liquidity in one tx, signed by the venue authority. */
  createMarket(p: {
    name: string;
    endTs: number;
    initialPriceBps: number;
    seedUsdc: bigint;
  }): Promise<CreatedMarket>;
  quoteBuyYes(market: PublicKey, usdcIn: bigint, slippageBps?: number): Promise<BuyYesQuote>;
  /** Buying YES on pm-AMM is one `swap(usdcToYes)` instruction (there is no mint_pair). */
  buildBuyYes(p: {
    user: PublicKey;
    market: PublicKey;
    usdcIn: bigint;
    minYesOut: bigint;
  }): Promise<TransactionInstruction[]>;
  resolve(market: PublicKey, side: "yes" | "no"): Promise<string>;
  buildClaim(p: { user: PublicKey; market: PublicKey }): Promise<TransactionInstruction[]>;
}
