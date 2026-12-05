//! desk_vault: the holder vault (PRD-stocks §3.2). One vault per symbol.
//!
//! Holders deposit their `<SYM>x` test tokens ("Earn") for shares at NAV. The keeper keeps
//! the vault delta-neutral with a DOWN position on `desk_perp_sim` sized to the tokens held
//! (I5), and posts the funding a Phoenix short earns (the sim has no funding, S-R6). S3 adds
//! refund liquidity: the vault seeds its symbol's touch markets and earns their costs.
//!
//! NAV = tokens × mark + USDC buffer + what the short would pay if closed now. Withdrawals
//! return the depositor's own tokens first and the rest (earnings) in USDC; a loss comes
//! out of the tokens.

pub mod admin;
pub mod error;
pub mod keeper;
pub mod nav;
pub mod state;
pub mod user;

use anchor_lang::prelude::*;

pub use admin::*;
pub use keeper::*;
pub use state::*;
pub use user::*;

declare_id!("HB4DGRJw3Bxgemg9Zc74fgw8EiKQzPyBaXi7azPsNpUy");

#[program]
pub mod desk_vault {
    use super::*;

    pub fn init_config(ctx: Context<InitConfig>, args: ConfigArgs) -> Result<()> {
        admin::handle_init_config(ctx, args)
    }

    pub fn set_params(ctx: Context<AdminConfig>, args: ConfigArgs) -> Result<()> {
        admin::handle_set_params(ctx, args)
    }

    pub fn init_vault(ctx: Context<InitVault>) -> Result<()> {
        admin::handle_init_vault(ctx)
    }

    /// Earn: deposit test tokens for shares at NAV.
    pub fn deposit(ctx: Context<UserOp>, amount: u64, min_shares: u64) -> Result<()> {
        user::handle_deposit(ctx, amount, min_shares)
    }

    /// USDC into the buffer for shares at NAV (the desk's seed).
    pub fn deposit_usdc(ctx: Context<UserOp>, amount: u64, min_shares: u64) -> Result<()> {
        user::handle_deposit_usdc(ctx, amount, min_shares)
    }

    pub fn withdraw(ctx: Context<UserOp>, shares: u64, min_value: u64) -> Result<()> {
        user::handle_withdraw(ctx, shares, min_value)
    }

    pub fn open_short(ctx: Context<Hedge>, nonce: u64) -> Result<()> {
        keeper::handle_open_short(ctx, nonce)
    }

    pub fn close_short(ctx: Context<Hedge>) -> Result<()> {
        keeper::handle_close_short(ctx)
    }

    pub fn clear_short(ctx: Context<ClearShort>) -> Result<()> {
        keeper::handle_clear_short(ctx)
    }

    pub fn accrue_funding(
        ctx: Context<Funding>,
        amount: i64,
        rate_e9_per_h: i64,
        period_s: u32,
    ) -> Result<()> {
        keeper::handle_accrue_funding(ctx, amount, rate_e9_per_h, period_s)
    }
}
