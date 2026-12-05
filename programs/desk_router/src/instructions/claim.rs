use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use super::{advance, ProtectionClaimed};
use crate::{error::RouterError, pm, state::*};

#[derive(Accounts)]
pub struct ClaimProtection<'info> {
    /// Anyone (the claimer worker). Pays nothing but the tx fee.
    pub caller: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, has_one = user @ RouterError::AccountMismatch, has_one = pm_market @ RouterError::AccountMismatch)]
    pub trade: Box<Account<'info, EventTrade>>,
    /// CHECK: equals trade.user; receives the escrow rent.
    #[account(mut)]
    pub user: UncheckedAccount<'info>,
    #[account(mut, token::mint = mint, token::authority = user)]
    pub user_usdc: Box<Account<'info, TokenAccount>>,
    #[account(address = config.mint)]
    pub mint: Box<Account<'info, Mint>>,
    /// CHECK: pinned in Config.
    #[account(address = config.pm_program @ RouterError::WrongProgram)]
    pub pm_program: UncheckedAccount<'info>,
    /// CHECK: equals trade.pm_market; parsed in the handler.
    pub pm_market: UncheckedAccount<'info>,
    #[account(mut)]
    pub yes_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub no_mint: Box<Account<'info, Mint>>,
    /// CHECK: equals the market's vault (checked in the handler and by pm-AMM).
    #[account(mut)]
    pub pm_vault: UncheckedAccount<'info>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = trade)]
    pub escrow_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, associated_token::mint = yes_mint, associated_token::authority = trade)]
    pub escrow_yes: Box<Account<'info, TokenAccount>>,
    #[account(mut, associated_token::mint = no_mint, associated_token::authority = trade)]
    pub escrow_no: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

pub fn handle_claim(mut ctx: Context<ClaimProtection>) -> Result<()> {
    let a = &mut ctx.accounts;
    require!(!a.trade.protection_done(), RouterError::ProtectionAlreadyClaimed);
    let m = pm::PmMarket::load(&a.pm_market, &a.config.pm_program).ok_or(RouterError::BadProtectionMarket)?;
    require!(
        m.yes_mint == a.yes_mint.key() && m.no_mint == a.no_mint.key() && m.vault == a.pm_vault.key(),
        RouterError::AccountMismatch
    );
    require!(m.resolved, RouterError::NotResolved);
    let won = m.winning_side == 1;

    let t = &a.trade;
    let nonce_b = t.nonce.to_le_bytes();
    let bump = [t.bump];
    let seeds: &[&[u8]] = &[TRADE_SEED, t.user.as_ref(), &t.moment_id, &nonce_b, &bump];
    let trade_ai = a.trade.to_account_info();

    if won && a.escrow_yes.amount > 0 {
        pm::claim(
            &pm::PmAccounts {
                program: &a.pm_program.to_account_info(),
                signer: &trade_ai,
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
            owner: &trade_ai,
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

    a.trade.protection_payout = payout;
    emit!(ProtectionClaimed { trade: a.trade.key(), won, payout });
    advance(&mut a.trade, false)
}
