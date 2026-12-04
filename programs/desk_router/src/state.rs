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
