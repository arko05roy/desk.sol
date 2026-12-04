use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};
use desk_perp_sim::cpi::accounts as sim_acc;

use super::{advance, PerpClosed};
use crate::{error::RouterError, state::*};

#[derive(Accounts)]
pub struct ClosePerp<'info> {
    /// Keeper or user (close), anyone (force_close after grace, liquidate).
    pub caller: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, has_one = user @ RouterError::AccountMismatch)]
    pub trade: Box<Account<'info, EventTrade>>,
    /// CHECK: equals trade.user; receives the sim position's rent.
    #[account(mut)]
    pub user: UncheckedAccount<'info>,
    #[account(mut, token::mint = mint, token::authority = user)]
    pub user_usdc: Box<Account<'info, TokenAccount>>,
    #[account(address = config.mint)]
    pub mint: Box<Account<'info, Mint>>,
    /// CHECK: pinned in Config.
    #[account(address = config.sim_program @ RouterError::WrongProgram)]
    pub sim_program: UncheckedAccount<'info>,
    /// CHECK: sim Config PDA (checked by the sim).
    #[account(mut)]
    pub sim_config: UncheckedAccount<'info>,
    /// CHECK: checked by the sim against the position.
    #[account(mut)]
    pub sim_market: UncheckedAccount<'info>,
    /// CHECK: must be this trade's position.
    #[account(mut, address = trade.perp_position @ RouterError::AccountMismatch)]
    pub sim_position: UncheckedAccount<'info>,
    /// CHECK: sim vault (checked by the sim).
    #[account(mut)]
    pub sim_vault: UncheckedAccount<'info>,
    /// CHECK: price account, if Pyth-priced.
    pub oracle: Option<UncheckedAccount<'info>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    KeeperOrUser,
    Force,
    Liquidate,
}

pub fn handle_close(mut ctx: Context<ClosePerp>, mode: Mode) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = &mut ctx.accounts;
    require!(!a.trade.perp_done(), RouterError::PerpAlreadyClosed);

    let caller = a.caller.key();
    match mode {
        Mode::KeeperOrUser => require!(
            caller == a.trade.user || (caller == a.config.keeper && now >= a.trade.window_close),
            RouterError::NotKeeperOrUser
        ),
        Mode::Force => {
            let open_at = a
                .trade
                .window_close
                .checked_add(a.config.force_close_grace_s as i64)
                .ok_or(RouterError::Overflow)?;
            require!(now >= open_at, RouterError::GraceNotOver);
        }
        Mode::Liquidate => {} // the sim checks liquidatability
    }

    let t = &a.trade;
    let nonce_b = t.nonce.to_le_bytes();
    let bump = [t.bump];
    let seeds: &[&[u8]] = &[TRADE_SEED, t.user.as_ref(), &t.moment_id, &nonce_b, &bump];
    let before = a.user_usdc.amount;

    let accounts = sim_acc::Settle {
        signer: a.trade.to_account_info(),
        config: a.sim_config.to_account_info(),
        market: a.sim_market.to_account_info(),
        position: a.sim_position.to_account_info(),
        owner: a.user.to_account_info(),
        owner_token: a.user_usdc.to_account_info(),
        vault: a.sim_vault.to_account_info(),
        mint: a.mint.to_account_info(),
        oracle: a.oracle.as_ref().map(|o| o.to_account_info()),
        token_program: a.token_program.to_account_info(),
    };
    let signer_seeds = [seeds];
    let cpi = CpiContext::new_with_signer(a.sim_program.key(), accounts, &signer_seeds);
    if mode == Mode::Liquidate {
        desk_perp_sim::cpi::liquidate(cpi)?;
    } else {
        desk_perp_sim::cpi::close(cpi)?;
    }

    a.user_usdc.reload()?;
    let payout = a.user_usdc.amount.checked_sub(before).ok_or(RouterError::Overflow)?;
    a.trade.perp_payout = payout;
    a.trade.perp_payout_known = true;
    emit!(PerpClosed { trade: a.trade.key(), payout, payout_known: true });
    advance(&mut a.trade, true)
}

#[derive(Accounts)]
pub struct SyncClosed<'info> {
    #[account(mut)]
    pub trade: Box<Account<'info, EventTrade>>,
    /// CHECK: must be this trade's position, and gone.
    #[account(address = trade.perp_position @ RouterError::AccountMismatch)]
    pub sim_position: UncheckedAccount<'info>,
}

/// A third party liquidated on the sim directly, so the router never saw the payout.
/// The sim still paid it to the user (and emitted `PositionClosed`); the invariant
/// checker reads it from there. On-chain we record it as unknown, never as a guess.
pub fn handle_sync_closed(ctx: Context<SyncClosed>) -> Result<()> {
    let t = &mut ctx.accounts.trade;
    require!(!t.perp_done(), RouterError::PerpAlreadyClosed);
    let p = &ctx.accounts.sim_position;
    require!(p.lamports() == 0 && p.data_is_empty(), RouterError::PositionStillOpen);
    t.perp_payout = 0;
    t.perp_payout_known = false;
    emit!(PerpClosed { trade: t.key(), payout: 0, payout_known: false });
    advance(t, true)
}
