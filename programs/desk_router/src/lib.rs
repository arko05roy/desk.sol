//! desk_router: one event trade = an isolated perp leg on `desk_perp_sim` plus a YES
//! protection position on the pm-AMM, opened atomically under an on-chain max loss
//! (PRD §3.1, §6.2).
//!
//! Custody:
//! - The perp position belongs to the user. The trade PDA is only its delegate, so it can
//!   close the position, and the sim pays the payout to the user.
//! - The protection tokens sit in escrow accounts owned by the trade PDA, because
//!   `claim_winnings` needs the holder's signature and claims must run without the user.
//!   Claiming forwards every unit of USDC to the user and closes the escrows.
//!
//! The cap: at open, the router measures the user's USDC balance before and after both
//! legs and refuses the trade if more than `max_loss` left the wallet. After open, the
//! user can only receive: the sim floors the perp payout at 0 and protection only pays.

pub mod error;
pub mod instructions;
pub mod pm;
pub mod state;

use anchor_lang::prelude::*;

pub use instructions::*;
pub use state::*;

declare_id!("CaTBesYqZ4siccy7bPcTPBvpJLQVv16Gf91uhVjhqfRE");

#[program]
pub mod desk_router {
    use super::*;

    pub fn init_config(ctx: Context<InitConfig>, args: ConfigArgs) -> Result<()> {
        admin::handle_init_config(ctx, args)
    }

    pub fn update_config(ctx: Context<UpdateConfig>, args: ConfigArgs) -> Result<()> {
        admin::handle_update_config(ctx, args)
    }

    pub fn open_event_trade(ctx: Context<OpenEventTrade>, args: OpenArgs) -> Result<()> {
        open::handle_open(ctx, args)
    }

    /// Keeper from `window_close` on, or the trade's user at any time.
    pub fn close_event_trade(ctx: Context<ClosePerp>) -> Result<()> {
        close::handle_close(ctx, close::Mode::KeeperOrUser)
    }

    /// Anyone, from `window_close + grace` on.
    pub fn force_close(ctx: Context<ClosePerp>) -> Result<()> {
        close::handle_close(ctx, close::Mode::Force)
    }

    /// Anyone, when the sim says the position is liquidatable.
    pub fn liquidate_event_trade(ctx: Context<ClosePerp>) -> Result<()> {
        close::handle_close(ctx, close::Mode::Liquidate)
    }

    /// Anyone. Records a position a third party liquidated directly on the sim.
    pub fn sync_closed_position(ctx: Context<SyncClosed>) -> Result<()> {
        close::handle_sync_closed(ctx)
    }

    /// Anyone, once the pm-AMM market is resolved.
    pub fn claim_protection(ctx: Context<ClaimProtection>) -> Result<()> {
        claim::handle_claim(ctx)
    }
}
