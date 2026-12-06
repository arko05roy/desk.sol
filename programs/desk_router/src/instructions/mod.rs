pub mod admin;
pub mod claim;
pub mod close;
pub mod cover;
pub(crate) mod escrow;
pub mod hour;
pub mod open;

pub use admin::*;
pub use claim::*;
pub use close::*;
pub use cover::*;
pub use hour::*;
pub use open::*;

use anchor_lang::prelude::*;

use crate::state::{EventTrade, TradeState};

#[event]
pub struct TradeOpened {
    pub trade: Pubkey,
    pub user: Pubkey,
    pub moment_id: [u8; 32],
    pub side: desk_perp_sim::Side,
    pub max_loss: u64,
    pub debit: u64,
    pub margin: u64,
    pub premium: u64,
    pub yes_amount: u64,
    pub window_close: i64,
}

#[event]
pub struct PerpClosed {
    pub trade: Pubkey,
    pub payout: u64,
    pub payout_known: bool,
}

#[event]
pub struct ProtectionClaimed {
    pub trade: Pubkey,
    pub won: bool,
    pub payout: u64,
}

#[event]
pub struct TradeSettled {
    pub trade: Pubkey,
    pub user: Pubkey,
    pub max_loss: u64,
    pub debit: u64,
    pub returned: u64,
    /// returned − debit. Only exact when `exact`.
    pub realized: i64,
    pub exact: bool,
}

/// Moves the trade to Settled once both legs are done and emits `TradeSettled`
/// (the PRD's `mark_settled`, folded in so settlement needs no extra transaction).
pub(crate) fn advance(trade: &mut Account<EventTrade>, perp_now_done: bool) -> Result<()> {
    let both = if perp_now_done { trade.protection_done() } else { trade.perp_done() };
    if !both {
        trade.state = if perp_now_done { TradeState::PerpClosed } else { TradeState::ProtectionClaimed };
        return Ok(());
    }
    trade.state = TradeState::Settled;
    trade.settled_at = Clock::get()?.unix_timestamp;
    let returned = trade
        .perp_payout
        .checked_add(trade.protection_payout)
        .ok_or(crate::error::RouterError::Overflow)?;
    emit!(TradeSettled {
        trade: trade.key(),
        user: trade.user,
        max_loss: trade.max_loss,
        debit: trade.debit,
        returned,
        realized: returned as i64 - trade.debit as i64,
        exact: trade.perp_payout_known,
    });
    Ok(())
}
