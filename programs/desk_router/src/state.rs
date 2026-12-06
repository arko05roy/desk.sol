use anchor_lang::prelude::*;

pub const CONFIG_SEED: &[u8] = b"config";
pub const TRADE_SEED: &[u8] = b"trade";
pub const MOMENT_ID_LEN: usize = 32;

/// Global router settings (PRD §6.2). One per program.
#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    /// May close OPEN trades from `window_close` on.
    pub keeper: Pubkey,
    /// Authority of every pm-AMM market we accept (creates and resolves them).
    pub market_creator: Pubkey,
    /// Pinned CPI targets. No other program is ever invoked except SPL Token / ATA / System.
    pub sim_program: Pubkey,
    pub pm_program: Pubkey,
    /// Collateral mint (mUSDC on devnet). Both legs settle in it.
    pub mint: Pubkey,
    /// Per-trade cap on max_loss, base units (PRD §2.5).
    pub max_loss_cap: u64,
    /// force_close becomes permissionless at window_close + this.
    pub force_close_grace_s: u32,
    /// Blocks new trades only. Closing and claiming always work.
    pub paused: bool,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum TradeState {
    /// Both legs live.
    Open,
    /// Perp leg closed or liquidated; protection not claimed yet.
    PerpClosed,
    /// Protection claimed; perp leg still open.
    ProtectionClaimed,
    /// Both legs done. Terminal.
    Settled,
}

/// One event trade. Seeds `["trade", user, moment_id, nonce]`.
///
/// Holds no funds itself. It owns the trade's protection escrow (USDC, YES and NO token
/// accounts) and is the delegate on the user's sim position.
#[account]
#[derive(InitSpace)]
pub struct EventTrade {
    pub user: Pubkey,
    /// ASCII, zero-padded, e.g. `ORCL-2026Q4-EARN`.
    pub moment_id: [u8; MOMENT_ID_LEN],
    pub nonce: u64,
    pub side: desk_perp_sim::Side,
    pub sim_market: Pubkey,
    pub perp_position: Pubkey,
    pub pm_market: Pubkey,
    /// What the user signed for. `debit ≤ max_loss` is enforced at open.
    pub max_loss: u64,
    pub margin: u64,
    pub leverage_bps: u32,
    pub premium: u64,
    pub yes_amount: u64,
    /// Exact USDC that left the user's wallet at open (margin + open fee + premium).
    pub debit: u64,
    /// USDC returned by the perp leg. Unknown if a third party liquidated on the sim directly.
    pub perp_payout: u64,
    pub perp_payout_known: bool,
    /// USDC returned by the protection leg.
    pub protection_payout: u64,
    pub window_close: i64,
    pub opened_at: i64,
    pub settled_at: i64,
    pub state: TradeState,
    pub bump: u8,
}

impl EventTrade {
    pub fn perp_done(&self) -> bool {
        matches!(self.state, TradeState::PerpClosed | TradeState::Settled)
    }
    pub fn protection_done(&self) -> bool {
        matches!(self.state, TradeState::ProtectionClaimed | TradeState::Settled)
    }
}

// ------------------------------------------------------------------ v2: hours (PRD v2 §5.2)

pub const HOUR_CONFIG_SEED: &[u8] = b"hour_config";
pub const HOUR_SEED: &[u8] = b"hour";
pub const HOUR_POSITION_SEED: &[u8] = b"hpos";
pub const REFUND_SEED: &[u8] = b"refund";
pub const SYMBOL_LEN: usize = 16;

/// Hour market lengths the router accepts: 5 min (pm-AMM's minimum, test mode) to 1 hour.
pub const MIN_HOUR_LEN_S: i64 = 300;
/// Up to 24 h: refund windows (no Up/Down market) can span several hours (PRD V8).
pub const MAX_HOUR_LEN_S: i64 = 86_400;

/// `HourBook.session_flags` bits (from `@desk/shared` hourSession and calendar-sync).
pub const SESSION_CLOSED: u8 = 1;
pub const SESSION_REOPEN: u8 = 2;
pub const SESSION_BUSY: u8 = 4;

/// v2 settings, in their own PDA so the deployed v1 `Config` keeps its size.
#[account]
#[derive(InitSpace)]
pub struct HourConfig {
    /// `take_hour` is refused from `end_ts − hourly_cutoff_s` on.
    pub hourly_cutoff_s: u32,
    /// `register_refunded_trade` is refused from `end_ts − refund_cutoff_s` on.
    pub refund_cutoff_s: u32,
    /// Refunded trades must close by `end_ts − refund_close_lead_s`, so the keeper closes
    /// them while the touch window still counts every price post (I2).
    pub refund_close_lead_s: u32,
    /// Per-position cap on `take_hour`, base units.
    pub max_hour_amount: u64,
    pub bump: u8,
}

/// One symbol × one hour. Seeds `["hour", symbol, hour_start]`. Written only by the market
/// creator. The Up/Down market is the hour's pm-AMM market; the touch markets are created
/// lazily, one per direction, for refunded trades.
#[account]
#[derive(InitSpace)]
pub struct HourBook {
    pub symbol: [u8; SYMBOL_LEN],
    pub hour_start: i64,
    pub end_ts: i64,
    pub sim_market: Pubkey,
    /// The sim's price at creation (the post in the same transaction), and its Phoenix time.
    pub open_e8: u64,
    pub open_publish_ts: i64,
    pub updown_market: Pubkey,
    /// Touch levels; 0 / default until `set_touch_market`.
    pub down_level_e8: u64,
    pub up_level_e8: u64,
    pub touch_down_market: Pubkey,
    pub touch_up_market: Pubkey,
    pub session_flags: u8,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum HourPositionState {
    Open,
    Paid,
}

/// One Hourly position. Seeds `["hpos", user, hour_book, nonce]`. Owns the escrow token
/// accounts (USDC, YES, NO) so the payout needs no user signature.
#[account]
#[derive(InitSpace)]
pub struct HourPosition {
    pub user: Pubkey,
    pub hour_book: Pubkey,
    pub nonce: u64,
    /// Up = YES on the Up/Down market, Down = NO.
    pub side: desk_perp_sim::Side,
    pub amount: u64,
    /// Outcome tokens bought (each pays 1 USDC base unit if right).
    pub tokens: u64,
    /// Exact USDC that left the wallet. `debit ≤ amount` is enforced at open (I1).
    pub debit: u64,
    pub payout: u64,
    pub state: HourPositionState,
    pub opened_at: i64,
    pub settled_at: i64,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum TouchDir {
    /// Touches at or below `down_level` (the refund for Up trades).
    Down,
    /// Touches at or above `up_level` (the refund for Down trades).
    Up,
}

/// Marks an `EventTrade` as a refunded trade of one hour. Seeds `["refund", trade]`.
/// Exists only if the refund-level check passed in the opening transaction.
#[account]
#[derive(InitSpace)]
pub struct RefundLink {
    pub trade: Pubkey,
    pub hour_book: Pubkey,
    pub level_e8: u64,
    /// The sim's liquidation price at open (evidence; at or beyond `level_e8`).
    pub liq_price_e8: u64,
    pub bump: u8,
}

// ------------------------------------------------------------------ v4: cover for open positions

pub const COVER_SEED: &[u8] = b"cover";

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum CoverState {
    Open,
    Paid,
}

/// Cover bought for an already-open sim position, for one refund window.
/// Seeds `["cover", position, hour_book]`. Owns the escrow (USDC, YES, NO) so the payout
/// needs no user signature. Exists only if the refund-level check passed (I2).
#[account]
#[derive(InitSpace)]
pub struct Cover {
    pub user: Pubkey,
    pub position: Pubkey,
    pub hour_book: Pubkey,
    pub pm_market: Pubkey,
    pub side: desk_perp_sim::Side,
    pub level_e8: u64,
    /// The position's liquidation price when covered (evidence; at or beyond `level_e8`).
    pub liq_price_e8: u64,
    pub premium: u64,
    /// Exact USDC that left the wallet (≤ premium).
    pub debit: u64,
    /// YES tokens bought; each pays 1 USDC base unit if the level is touched.
    pub yes_amount: u64,
    pub payout: u64,
    pub state: CoverState,
    pub opened_at: i64,
    pub settled_at: i64,
    pub bump: u8,
}
