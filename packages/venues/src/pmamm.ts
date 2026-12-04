// CJS package: default import, then destructure, so plain Node ESM (not just tsx) can load it.
import anchor from "@anchor-lang/core";
const { AnchorProvider, Wallet } = anchor;
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { CU, PROTOCOL_DAO, PmAmmClient, randomU48, type MarketAccount } from "@pm-amm/sdk";
import { PMAMM_MIN_MARKET_DURATION_S } from "@desk/shared";
import { minOutput, quoteSwap } from "./pmamm-quote.js";
import type { BuyYesQuote, CreatedMarket, ProtectionVenue } from "./types.js";

export interface PmAmmVenueConfig {
  rpcUrl: string;
  programId: string;
  collateralMint: string;
  /** Market creator and resolver. Needed for createMarket and resolve only. */
  authority?: Keypair;
}

const MAX_NAME_BYTES = 64;

/** ProtectionVenue backed by the Predict pm-AMM (PRD R3). */
export class PmAmmVenue implements ProtectionVenue {
  readonly client: PmAmmClient;
  readonly connection: Connection;
  private readonly authority?: Keypair;

  constructor(cfg: PmAmmVenueConfig) {
    this.connection = new Connection(cfg.rpcUrl, "confirmed");
    const programId = new PublicKey(cfg.programId);
    const mint = new PublicKey(cfg.collateralMint);
    this.authority = cfg.authority;
    this.client = cfg.authority
      ? PmAmmClient.fromProvider(
          new AnchorProvider(this.connection, new Wallet(cfg.authority), { commitment: "confirmed" }),
          programId,
          mint,
        )
      : PmAmmClient.readOnly(this.connection, programId, mint);
  }

  private requireAuthority(): Keypair {
    if (!this.authority) throw new Error("PmAmmVenue: authority keypair required for this call");
    return this.authority;
  }

  async fetchMarket(market: PublicKey): Promise<MarketAccount> {
    const m = await this.client.fetchMarket(market);
    if (!m) throw new Error(`pm-AMM market not found: ${market.toBase58()}`);
    return m;
  }

  async createMarket(p: {
    name: string;
    endTs: number;
    initialPriceBps: number;
    seedUsdc: bigint;
  }): Promise<CreatedMarket> {
    const authority = this.requireAuthority().publicKey;
    if (Buffer.byteLength(p.name, "utf8") > MAX_NAME_BYTES) throw new Error(`name > ${MAX_NAME_BYTES} bytes`);
    const now = Math.floor(Date.now() / 1000);
    if (p.endTs < now + PMAMM_MIN_MARKET_DURATION_S) {
      throw new Error(`endTs must be >= now + ${PMAMM_MIN_MARKET_DURATION_S}s`);
    }
    if (p.initialPriceBps !== 0 && (p.initialPriceBps < 100 || p.initialPriceBps > 9_900)) {
      throw new Error("initialPriceBps must be 0 or within [100, 9900]");
    }
    if (p.seedUsdc <= 0n) throw new Error("seedUsdc must be > 0");

    const marketId = randomU48();
    const market = this.client.marketPda(marketId);
    const ixs: TransactionInstruction[] = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: CU.HEAVY }),
      await this.client.ix.initializeMarket({
        authority,
        marketId,
        endTs: p.endTs,
        name: p.name,
        initialPriceBps: p.initialPriceBps,
      }),
      await this.client.ix.depositLiquidity({ signer: authority, market, amount: p.seedUsdc }),
    ];
    const signature = await this.client.sendIxs(ixs);
    return { market, marketId: BigInt(marketId), signature };
  }

  async quoteBuyYes(market: PublicKey, usdcIn: bigint, slippageBps = 100): Promise<BuyYesQuote> {
    const q = quoteSwap(await this.fetchMarket(market), "usdcToYes", Number(usdcIn));
    return { yesOut: BigInt(q.out), feeUsdc: BigInt(q.fee), minYesOut: BigInt(minOutput(q, slippageBps)) };
  }

  async buildBuyYes(p: {
    user: PublicKey;
    market: PublicKey;
    usdcIn: bigint;
    minYesOut: bigint;
  }): Promise<TransactionInstruction[]> {
    const m = await this.fetchMarket(p.market);
    return [
      // The swap alone measured > 373k CU on devnet; match the SDK's send.swap budget.
      ComputeBudgetProgram.setComputeUnitLimit({ units: CU.HEAVY }),
      // swap needs both outcome ATAs to exist, whatever the direction.
      ...this.ataIxs(p.user, [m.yesMint, m.noMint]),
      // Fee destinations: protocol DAO and creator collateral ATAs (user pays rent if missing).
      ...[PROTOCOL_DAO, m.authority].map((owner) =>
        createAssociatedTokenAccountIdempotentInstruction(
          p.user,
          getAssociatedTokenAddressSync(m.collateralMint, owner, true),
          owner,
          m.collateralMint,
        ),
      ),
      await this.client.ix.swap({
        signer: p.user,
        market: p.market,
        direction: "usdcToYes",
        amountIn: p.usdcIn,
        minOutput: p.minYesOut,
        creatorAuthority: m.authority,
      }),
    ];
  }

  async resolve(market: PublicKey, side: "yes" | "no"): Promise<string> {
    const authority = this.requireAuthority().publicKey;
    const ix = await this.client.ix.resolveMarket({ signer: authority, market, side });
    return this.client.sendIxs([ix]);
  }

  async buildClaim(p: { user: PublicKey; market: PublicKey }): Promise<TransactionInstruction[]> {
    const m = await this.fetchMarket(p.market);
    return [
      ...this.ataIxs(p.user, [m.collateralMint, m.yesMint, m.noMint]),
      await this.client.ix.claimWinnings({ signer: p.user, market: p.market }),
    ];
  }

  private ataIxs(owner: PublicKey, mints: PublicKey[]): TransactionInstruction[] {
    return mints.map((mint) =>
      createAssociatedTokenAccountIdempotentInstruction(
        owner,
        getAssociatedTokenAddressSync(mint, owner, true),
        owner,
        mint,
      ),
    );
  }
}
