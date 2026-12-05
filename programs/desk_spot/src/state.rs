use anchor_lang::prelude::*;

pub const CONFIG_SEED: &[u8] = b"config";
pub const SYMBOL_SEED: &[u8] = b"symbol";
pub const MINT_SEED: &[u8] = b"mint";
pub const RESERVE_SEED: &[u8] = b"reserve";
pub const WALLET_SEED: &[u8] = b"wallet";

pub const SYMBOL_LEN: usize = 16;
pub const TOKEN_DECIMALS: u8 = 6;
pub const BPS: u64 = 10_000;
/// PRD-stocks §3.1: the relayed mark must be at most this old (seconds), hard ceiling.
pub const MAX_PRICE_AGE_CEILING_S: u32 = 120;
/// Spreads above this are refused (10%).
pub const MAX_SPREAD_BPS: u16 = 1_000;

/// Global issuer settings. One per program.
#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    /// Sets `session_open` each tick (the same relayer key that posts sim prices).
    pub oracle_authority: Pubkey,
    /// Collateral mint (mUSDC on devnet). Reserves hold it.
    pub usdc_mint: Pubkey,
    /// Spread while the US session is open, and off-hours (R7: weekend mark is internal).
    pub spread_session_bps: u16,
    pub spread_offhours_bps: u16,
    /// Per-wallet cap on net USDC bought across all symbols (`SPOT_MAX_USD`), base units.
    pub max_wallet_usd: u64,
    /// Oldest acceptable relayed mark, seconds (PRD: 30).
    pub max_price_age_s: u32,
    /// Posted by `oracle_authority`. False ⇒ off-hours spread. Weekends (UTC) are
    /// off-hours regardless.
    pub session_open: bool,
    /// Blocks buys only. Sells always work.
    pub paused: bool,
    pub bump: u8,
}

/// One test stock. Seeds `["symbol", symbol]`. Mint authority of `mint` and owner of
/// `reserve`.
#[account]
#[derive(InitSpace)]
pub struct SpotSymbol {
    /// ASCII, zero-padded; equals the sim market's symbol.
    pub symbol: [u8; SYMBOL_LEN],
    /// The `desk_perp_sim` market whose relayed mark prices this token.
    pub sim_market: Pubkey,
    /// Token-2022 mint `<SYMBOL>x`, seeds `["mint", symbol]`.
    pub mint: Pubkey,
    /// USDC token account, seeds `["reserve", symbol]`.
    pub reserve: Pubkey,
    /// Global cap: tokens outstanding × mark must stay under this (USDC base units).
    pub max_outstanding_usd: u64,
    /// Tokens in circulation (base units). Mirrors the mint supply.
    pub outstanding: u64,
    /// Lifetime flows, USDC base units (evidence for I4).
    pub usdc_in: u64,
    pub usdc_out: u64,
    /// Spread income kept in the reserve.
    pub spread_earned: u64,
    pub active: bool,
    pub bump: u8,
    pub mint_bump: u8,
    pub reserve_bump: u8,
}

/// Per-wallet cap state. Seeds `["wallet", user]`.
#[account]
#[derive(InitSpace)]
pub struct WalletSpot {
    pub user: Pubkey,
    /// Net USDC spent on buys minus USDC received from sells, floored at 0.
    pub net_usd: u64,
    pub bump: u8,
}

pub fn symbol_str(s: &[u8; SYMBOL_LEN]) -> &str {
    let n = s.iter().position(|b| *b == 0).unwrap_or(SYMBOL_LEN);
    core::str::from_utf8(&s[..n]).unwrap_or("")
}
