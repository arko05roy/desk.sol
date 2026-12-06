//! Cover for a position that is already open (PRD v4 "protect any position").
//!
//! `protect_position` binds an open isolated sim position to one refund window's touch
//! market and buys YES into an escrow the `Cover` PDA owns. It runs the same refund-level
//! check as `register_refunded_trade` against the position's own margin, notional and entry,
//! so "liquidated inside the window ⇒ the level was touched ⇒ the cover pays" holds (I2).
//! An isolated sim position's margin, notional and entry never change after open, so the
//! check made here stays true for the position's whole life.
//!
//! Unlike a refunded trade, the cover never touches the position: it stays the user's,
//! closes whenever they like, and the cover simply expires with its window.

use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{self, Mint, Token, TokenAccount, TransferChecked},
};
use desk_perp_sim::{
    math,
    state::{SimMarket, SimPosition},
    Side,
};

use super::hour::liquidation_clears_level;
use crate::{error::RouterError, pm, state::*};

#[event]
pub struct PositionProtected {
    pub cover: Pubkey,
    pub user: Pubkey,
    pub position: Pubkey,
    pub hour_book: Pubkey,
    pub side: Side,
    pub level_e8: u64,
    pub liq_price_e8: u64,
    pub premium: u64,
    pub debit: u64,
    pub yes_amount: u64,
}

#[event]
pub struct CoverPaid {
    pub cover: Pubkey,
    pub user: Pubkey,
    pub touched: bool,
    pub payout: u64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct ProtectArgs {
    /// USDC spent on YES (the cover's cost). The router refuses a debit above it.
    pub premium: u64,
    pub min_yes_out: u64,
}

#[derive(Accounts)]
pub struct ProtectPosition<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [HOUR_CONFIG_SEED], bump = hour_config.bump)]
    pub hour_config: Box<Account<'info, HourConfig>>,
    pub hour_book: Box<Account<'info, HourBook>>,
    #[account(address = hour_book.sim_market @ RouterError::BadSimMarket)]
    pub sim_market: Box<Account<'info, SimMarket>>,
    /// Must be the user's own open position on this market.
    #[account(
        constraint = sim_position.owner == user.key() @ RouterError::AccountMismatch,
        constraint = sim_position.market == sim_market.key() @ RouterError::BadSimMarket,
    )]
    pub sim_position: Box<Account<'info, SimPosition>>,
    #[account(
        init, payer = user, space = 8 + Cover::INIT_SPACE,
        seeds = [COVER_SEED, sim_position.key().as_ref(), hour_book.key().as_ref()], bump,
    )]
    pub cover: Box<Account<'info, Cover>>,
    #[account(mut, token::mint = mint, token::authority = user)]
    pub user_usdc: Box<Account<'info, TokenAccount>>,
    #[account(address = config.mint)]
    pub mint: Box<Account<'info, Mint>>,
    /// CHECK: pinned in Config.
    #[account(address = config.pm_program @ RouterError::WrongProgram)]
    pub pm_program: UncheckedAccount<'info>,
    /// CHECK: the window's touch market for the position's side; checked in the handler.
    #[account(mut)]
    pub pm_market: UncheckedAccount<'info>,
    #[account(mut)]
    pub yes_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub no_mint: Box<Account<'info, Mint>>,
    /// CHECK: equals the market's vault (checked in the handler and by pm-AMM).
    #[account(mut)]
    pub pm_vault: UncheckedAccount<'info>,
    #[account(init, payer = user, associated_token::mint = mint, associated_token::authority = cover)]
    pub escrow_usdc: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = user, associated_token::mint = yes_mint, associated_token::authority = cover)]
    pub escrow_yes: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = user, associated_token::mint = no_mint, associated_token::authority = cover)]
    pub escrow_no: Box<Account<'info, TokenAccount>>,
    /// CHECK: pm-AMM protocol fee account (checked by pm-AMM).
    #[account(mut)]
    pub dao_usdc: UncheckedAccount<'info>,
    /// CHECK: market creator fee account (checked by pm-AMM).
    #[account(mut)]
    pub creator_usdc: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

pub fn handle_protect_position(mut ctx: Context<ProtectPosition>, args: ProtectArgs) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = &mut ctx.accounts;
    require!(!a.config.paused, RouterError::Paused);
    require!(args.premium > 0 && args.premium <= a.config.max_loss_cap, RouterError::MaxLossCap);

    let b = &a.hour_book;
    let cutoff = b.end_ts.checked_sub(a.hour_config.refund_cutoff_s as i64).ok_or(RouterError::Overflow)?;
    require!(now < cutoff, RouterError::HourCutoff);

    let pos = &a.sim_position;
    let (market, level) = match pos.side {
        Side::Up => (b.touch_down_market, b.down_level_e8),
        Side::Down => (b.touch_up_market, b.up_level_e8),
    };
    require!(market != Pubkey::default() && a.pm_market.key() == market, RouterError::NotTouchMarket);
    // I2: every price that liquidates this position is at or beyond the level.
    require!(
        liquidation_clears_level(pos.side, pos.margin, pos.notional, a.sim_market.mm_bps, pos.entry_price_e8, level)?,
        RouterError::LiquidationInsideLevel
    );
    let liq = math::liq_price(pos.side.into(), pos.margin, pos.notional, a.sim_market.mm_bps as u64, pos.entry_price_e8)
        .unwrap_or(0);

    let m = pm::PmMarket::load(&a.pm_market, &a.config.pm_program).ok_or(RouterError::BadProtectionMarket)?;
    require!(
        m.authority == a.config.market_creator
            && m.collateral_mint == a.config.mint
            && m.yes_mint == a.yes_mint.key()
            && m.no_mint == a.no_mint.key()
            && m.vault == a.pm_vault.key(),
        RouterError::BadProtectionMarket
    );
    require!(!m.resolved && m.end_ts > now, RouterError::ProtectionClosed);

    let before = a.user_usdc.amount;
    token::transfer_checked(
        CpiContext::new(
            a.token_program.key(),
            TransferChecked {
                from: a.user_usdc.to_account_info(),
                mint: a.mint.to_account_info(),
                to: a.escrow_usdc.to_account_info(),
                authority: a.user.to_account_info(),
            },
        ),
        args.premium,
        a.mint.decimals,
    )?;

    let pos_key = a.sim_position.key();
    let book_key = a.hour_book.key();
    let bump = [ctx.bumps.cover];
    let seeds: &[&[u8]] = &[COVER_SEED, pos_key.as_ref(), book_key.as_ref(), &bump];
    pm::buy(
        &pm::PmAccounts {
            program: &a.pm_program.to_account_info(),
            signer: &a.cover.to_account_info(),
            market: &a.pm_market.to_account_info(),
            collateral_mint: &a.mint.to_account_info(),
            yes_mint: &a.yes_mint.to_account_info(),
            no_mint: &a.no_mint.to_account_info(),
            vault: &a.pm_vault.to_account_info(),
            user_collateral: &a.escrow_usdc.to_account_info(),
            user_yes: &a.escrow_yes.to_account_info(),
            user_no: &a.escrow_no.to_account_info(),
            token_program: &a.token_program.to_account_info(),
        },
        &a.dao_usdc.to_account_info(),
        &a.creator_usdc.to_account_info(),
        pm::USDC_TO_YES,
        args.premium,
        args.min_yes_out,
        seeds,
    )?;

    a.user_usdc.reload()?;
    a.escrow_yes.reload()?;
    let debit = before.checked_sub(a.user_usdc.amount).ok_or(RouterError::Overflow)?;
    require!(debit <= args.premium, RouterError::DebitExceedsAmount);

    let user_key = a.user.key();
    let side = a.sim_position.side;
    let c = &mut a.cover;
    c.user = user_key;
    c.position = pos_key;
    c.hour_book = book_key;
    c.pm_market = market;
    c.side = side;
    c.level_e8 = level;
    c.liq_price_e8 = liq;
    c.premium = args.premium;
    c.debit = debit;
    c.yes_amount = a.escrow_yes.amount;
    c.payout = 0;
    c.state = CoverState::Open;
    c.opened_at = now;
    c.settled_at = 0;
    c.bump = ctx.bumps.cover;
    emit!(PositionProtected {
        cover: c.key(),
        user: user_key,
        position: pos_key,
        hour_book: book_key,
        side,
        level_e8: level,
        liq_price_e8: liq,
        premium: args.premium,
        debit,
        yes_amount: c.yes_amount,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct ClaimCover<'info> {
    /// Anyone (the claimer worker). Pays nothing but the tx fee.
    pub caller: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, has_one = user @ RouterError::AccountMismatch, has_one = pm_market @ RouterError::AccountMismatch)]
    pub cover: Box<Account<'info, Cover>>,
    /// CHECK: equals cover.user; receives the escrow rent.
    #[account(mut)]
    pub user: UncheckedAccount<'info>,
    #[account(mut, token::mint = mint, token::authority = user)]
    pub user_usdc: Box<Account<'info, TokenAccount>>,
    #[account(address = config.mint)]
    pub mint: Box<Account<'info, Mint>>,
    /// CHECK: pinned in Config.
    #[account(address = config.pm_program @ RouterError::WrongProgram)]
    pub pm_program: UncheckedAccount<'info>,
    /// CHECK: equals cover.pm_market; parsed in the handler.
    pub pm_market: UncheckedAccount<'info>,
    #[account(mut)]
    pub yes_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub no_mint: Box<Account<'info, Mint>>,
    /// CHECK: equals the market's vault (checked in the handler and by pm-AMM).
    #[account(mut)]
    pub pm_vault: UncheckedAccount<'info>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = cover)]
    pub escrow_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, associated_token::mint = yes_mint, associated_token::authority = cover)]
    pub escrow_yes: Box<Account<'info, TokenAccount>>,
    #[account(mut, associated_token::mint = no_mint, associated_token::authority = cover)]
    pub escrow_no: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

pub fn handle_claim_cover(mut ctx: Context<ClaimCover>) -> Result<()> {
    let a = &mut ctx.accounts;
    require!(a.cover.state == CoverState::Open, RouterError::AlreadyPaid);
    let m = pm::PmMarket::load(&a.pm_market, &a.config.pm_program).ok_or(RouterError::BadProtectionMarket)?;
    require!(
        m.yes_mint == a.yes_mint.key() && m.no_mint == a.no_mint.key() && m.vault == a.pm_vault.key(),
        RouterError::AccountMismatch
    );
    require!(m.resolved, RouterError::NotResolved);
    let touched = m.winning_side == 1;

    let c = &a.cover;
    let bump = [c.bump];
    let seeds: &[&[u8]] = &[COVER_SEED, c.position.as_ref(), c.hour_book.as_ref(), &bump];
    let cover_ai = a.cover.to_account_info();
    if touched && a.escrow_yes.amount > 0 {
        pm::claim(
            &pm::PmAccounts {
                program: &a.pm_program.to_account_info(),
                signer: &cover_ai,
                market: &a.pm_market.to_account_info(),
                collateral_mint: &a.mint.to_account_info(),
                yes_mint: &a.yes_mint.to_account_info(),
                no_mint: &a.no_mint.to_account_info(),
                vault: &a.pm_vault.to_account_info(),
                user_collateral: &a.escrow_usdc.to_account_info(),
                user_yes: &a.escrow_yes.to_account_info(),
                user_no: &a.escrow_no.to_account_info(),
                token_program: &a.token_program.to_account_info(),
            },
            a.escrow_yes.amount,
            seeds,
        )?;
    }
    let payout = super::escrow::pay_out_and_close(
        &super::escrow::Escrow {
            owner: &cover_ai,
            usdc: &a.escrow_usdc.to_account_info(),
            yes: &a.escrow_yes.to_account_info(),
            no: &a.escrow_no.to_account_info(),
            mint: &a.mint.to_account_info(),
            mint_decimals: a.mint.decimals,
            yes_mint: &a.yes_mint.to_account_info(),
            no_mint: &a.no_mint.to_account_info(),
            user_usdc: &a.user_usdc.to_account_info(),
            user: &a.user.to_account_info(),
            token_program: &a.token_program.to_account_info(),
        },
        seeds,
    )?;

    let c = &mut a.cover;
    c.payout = payout;
    c.state = CoverState::Paid;
    c.settled_at = Clock::get()?.unix_timestamp;
    emit!(CoverPaid { cover: c.key(), user: c.user, touched, payout });
    Ok(())
}
