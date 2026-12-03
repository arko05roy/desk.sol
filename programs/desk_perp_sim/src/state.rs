use anchor_lang::prelude::*;

use crate::math::Dir;

pub const CONFIG_SEED: &[u8] = b"config";
pub const VAULT_SEED: &[u8] = b"vault";
pub const MARKET_SEED: &[u8] = b"market";
pub const POSITION_SEED: &[u8] = b"position";

pub const SYMBOL_LEN: usize = 16;

/// Global settings. One per program.
#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    /// Collateral mint (mUSDC on devnet).
    pub mint: Pubkey,
    /// PDA token account holding LP liquidity and all open margin.
    pub vault: Pubkey,
    /// Owner every Pyth price account must have (the Pyth receiver program).
    pub pyth_receiver: Pubkey,
    /// Oldest acceptable Pyth publish_time, in seconds.
    pub max_price_age_s: u32,
    /// Devnet only. Set at init and immutable: when false, overrides can never be used.
    pub allow_override: bool,
    /// Collateral the vault must keep: Σ(margin + max profit) over open positions.
    pub locked: u64,
    pub bump: u8,
    pub vault_bump: u8,
    /// Signs relayed prices (`post_prices`). Kept apart from admin so a hot relayer key
    /// can't move funds or change market parameters.
    pub oracle_authority: Pubkey,
}

/// Where a market reads its price.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum PriceSource {
    /// Price posted by `config.oracle_authority` (devnet: Phoenix mainnet mark price).
    Relay,
    /// Pyth pull `PriceUpdateV2` account, verified by the Pyth receiver.
    Pyth,
}

/// One perp market, mirrored from Phoenix by market-sync.
#[account]
#[derive(InitSpace)]
pub struct SimMarket {
    /// ASCII, zero-padded.
    pub symbol: [u8; SYMBOL_LEN],
    /// Pyth price feed id.
    pub feed_id: [u8; 32],
    /// Max leverage in bps of 1x (200_000 = 20x).
    pub max_leverage_bps: u32,
    /// Maintenance margin, bps of notional.
    pub mm_bps: u16,
    /// Taker fee, bps of notional, charged on open and on close.
    pub taker_fee_bps: u16,
    /// Open interest cap in collateral base units of notional (0 = no cap).
    pub max_open_interest: u64,
    pub open_interest: u64,
    /// Profit ceiling per position, bps of notional (5_000 = a 50% move). The vault
    /// reserves this much at open so it can always pay.
    pub max_profit_bps: u32,
    /// Devnet override price (8 dp). 0 = use `price_source`. Beats every other source.
    pub override_price_e8: u64,
    pub price_source: PriceSource,
    /// Last relayed price (8 dp), its source publish time and source-chain slot (evidence).
    pub relay_price_e8: u64,
    pub relay_publish_ts: i64,
    pub relay_source_slot: u64,
    pub active: bool,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum Side {
    Up,
    Down,
}

impl From<Side> for Dir {
    fn from(s: Side) -> Self {
        match s {
            Side::Up => Dir::Up,
            Side::Down => Dir::Down,
        }
    }
}

/// One isolated position. Exactly one per event trade; closed (and rent refunded) on exit.
#[account]
#[derive(InitSpace)]
pub struct SimPosition {
    pub owner: Pubkey,
    /// May close on the owner's behalf (the router PDA). Funds always go to `owner`.
    pub delegate: Pubkey,
    pub market: Pubkey,
    pub nonce: u64,
    pub side: Side,
    pub margin: u64,
    pub notional: u64,
    pub entry_price_e8: u64,
    /// Profit ceiling reserved in the vault at open.
    pub max_profit: u64,
    pub opened_at: i64,
    pub bump: u8,
}
