//! Keeper: the hedge (I5) and funding.
//!
//! `open_short` opens a DOWN position on the sim sized to tokens held × mark at
//! `short_lev_bps`, margin from the buffer, owned by the vault PDA. `close_short` closes
//! it; the worker sends close + open in one transaction when deposits drift more than 2%
//! from the short. `clear_short` forgets a short the sim liquidated. `accrue_funding` moves
//! the funding a Phoenix short would have earned (S-R6: the sim has none) between the
//! keeper and the buffer, with the rate posted in the event as evidence.

use anchor_lang::prelude::*;
use anchor_spl::{
    token::{Mint as SplMint, Token, TokenAccount as SplTokenAccount},
    token_interface::{self, TokenAccount, TransferChecked},
};
use desk_perp_sim::{
    cpi::{accounts as sim_accounts, close as sim_close, open_isolated as sim_open},
    math as sm,
    program::DeskPerpSim,
    Side, SimMarket, SimPosition,
};

use crate::{error::VaultError, state::*, user::load_mark};

#[event]
pub struct ShortOpened {
    pub vault: Pubkey,
    pub position: Pubkey,
    pub margin: u64,
    pub notional: u64,
    pub tokens: u64,
    pub mark_e8: u64,
}

#[event]
pub struct ShortClosed {
    pub vault: Pubkey,
    pub position: Pubkey,
    pub margin: u64,
    pub payout: u64,
    pub liquidated: bool,
}

#[event]
pub struct FundingAccrued {
    pub vault: Pubkey,
    /// Signed USDC base units: + received by the vault, − paid.
    pub amount: i64,
    /// Phoenix funding rate used, 1e-9 per hour (evidence), and the period covered.
    pub rate_e9_per_h: i64,
    pub period_s: u32,
    pub notional: u64,
}

#[derive(Accounts)]
pub struct Hedge<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = keeper @ VaultError::NotKeeper, has_one = usdc_mint)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [VAULT_SEED, &vault.symbol], bump = vault.bump, has_one = sim_market, has_one = tokens, has_one = buffer)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: the sim's Config PDA; the sim checks it.
    #[account(mut)]
    pub sim_config: UncheckedAccount<'info>,
    #[account(mut)]
    pub sim_market: Box<Account<'info, SimMarket>>,
    /// CHECK: the short position PDA (created on open, closed on close); the sim checks seeds.
    #[account(mut)]
    pub short_position: UncheckedAccount<'info>,
    pub tokens: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub buffer: Box<Account<'info, SplTokenAccount>>,
    /// CHECK: the sim's LP vault; the sim checks it against its config.
    #[account(mut)]
    pub sim_vault: UncheckedAccount<'info>,
    pub usdc_mint: Box<Account<'info, SplMint>>,
    pub sim_program: Program<'info, DeskPerpSim>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn handle_open_short(ctx: Context<Hedge>, nonce: u64) -> Result<()> {
    let a = &ctx.accounts;
    require!(!a.vault.has_short, VaultError::ShortOpen);
    let mark = load_mark(&a.config, &a.sim_market, Clock::get()?.unix_timestamp)?;
    let tokens = a.tokens.amount;
    let target = crate::nav::token_value(tokens, mark).ok_or(VaultError::Overflow)?;
    let lev = a.config.short_lev_bps as u64;
    let fee_bps = a.sim_market.taker_fee_bps as u64;
    // margin × (1 + lev × fee) must fit in the buffer; size down if it doesn't.
    let mut margin = (target as u128 * BPS as u128 / lev as u128) as u64;
    let need = |m: u64| {
        m.saturating_add(
            sm::bps_of_ceil(sm::notional(m, lev).unwrap_or(u64::MAX), fee_bps).unwrap_or(u64::MAX),
        )
    };
    if need(margin) > a.buffer.amount {
        margin = (a.buffer.amount as u128 * (BPS * BPS) as u128
            / (BPS * BPS + lev * fee_bps + BPS) as u128) as u64;
    }
    require!(margin > 0, VaultError::ZeroAmount);

    let sym = a.vault.symbol;
    let bump = [a.vault.bump];
    let seeds: &[&[u8]] = &[VAULT_SEED, &sym, &bump];
    let vault_key = a.vault.key();
    sim_open(
        CpiContext::new_with_signer(
            a.sim_program.key(),
            sim_accounts::OpenIsolated {
                payer: a.keeper.to_account_info(),
                owner: a.vault.to_account_info(),
                config: a.sim_config.to_account_info(),
                market: a.sim_market.to_account_info(),
                position: a.short_position.to_account_info(),
                owner_token: a.buffer.to_account_info(),
                vault: a.sim_vault.to_account_info(),
                mint: a.usdc_mint.to_account_info(),
                oracle: None,
                token_program: a.token_program.to_account_info(),
                system_program: a.system_program.to_account_info(),
            },
            &[seeds],
        ),
        nonce,
        Side::Down,
        margin,
        a.config.short_lev_bps,
        vault_key,
    )?;

    let notional = sm::notional(margin, lev).ok_or(VaultError::Overflow)?;
    let fee = sm::bps_of_ceil(notional, fee_bps).ok_or(VaultError::Overflow)?;
    let position = a.short_position.key();
    let v = &mut ctx.accounts.vault;
    v.has_short = true;
    v.short_position = position;
    v.short_nonce = nonce;
    v.fees_total = v.fees_total.saturating_add(fee);
    emit!(ShortOpened {
        vault: vault_key,
        position,
        margin,
        notional,
        tokens,
        mark_e8: mark
    });
    Ok(())
}

pub fn handle_close_short(ctx: Context<Hedge>) -> Result<()> {
    let a = &ctx.accounts;
    require!(a.vault.has_short, VaultError::NoShort);
    require_keys_eq!(
        a.short_position.key(),
        a.vault.short_position,
        VaultError::AccountMismatch
    );
    let pos: SimPosition = {
        let data = a.short_position.try_borrow_data()?;
        SimPosition::try_deserialize(&mut &data[..])?
    };
    let before = a.buffer.amount;
    let position = a.short_position.key();
    let sym = a.vault.symbol;
    let bump = [a.vault.bump];
    let seeds: &[&[u8]] = &[VAULT_SEED, &sym, &bump];
    sim_close(CpiContext::new_with_signer(
        a.sim_program.key(),
        sim_accounts::Settle {
            signer: a.vault.to_account_info(),
            config: a.sim_config.to_account_info(),
            market: a.sim_market.to_account_info(),
            position: a.short_position.to_account_info(),
            owner: a.vault.to_account_info(),
            owner_token: a.buffer.to_account_info(),
            vault: a.sim_vault.to_account_info(),
            mint: a.usdc_mint.to_account_info(),
            oracle: None,
            token_program: a.token_program.to_account_info(),
        },
        &[seeds],
    ))?;
    ctx.accounts.buffer.reload()?;
    let payout = ctx.accounts.buffer.amount.saturating_sub(before);
    let fee = sm::bps_of_ceil(pos.notional, ctx.accounts.sim_market.taker_fee_bps as u64)
        .ok_or(VaultError::Overflow)?;
    let v = &mut ctx.accounts.vault;
    v.has_short = false;
    v.fees_total = v.fees_total.saturating_add(fee);
    // Payout − margin, with the close fee added back so fees are counted once, in fees_total.
    v.short_pnl_total = v
        .short_pnl_total
        .saturating_add(payout as i64 - pos.margin as i64 + fee as i64);
    emit!(ShortClosed {
        vault: v.key(),
        position,
        margin: pos.margin,
        payout,
        liquidated: false
    });
    Ok(())
}

/// Anyone. Forgets a short that no longer exists on the sim (liquidated there). The sim
/// paid any remaining equity into the buffer already.
#[derive(Accounts)]
pub struct ClearShort<'info> {
    #[account(mut, seeds = [VAULT_SEED, &vault.symbol], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: must be the vault's short and be closed (no data / not the sim's).
    pub short_position: UncheckedAccount<'info>,
}

pub fn handle_clear_short(ctx: Context<ClearShort>) -> Result<()> {
    let v = &ctx.accounts.vault;
    require!(v.has_short, VaultError::NoShort);
    let p = &ctx.accounts.short_position;
    require_keys_eq!(p.key(), v.short_position, VaultError::AccountMismatch);
    require!(
        p.data_is_empty() || *p.owner != desk_perp_sim::ID,
        VaultError::ShortStillOpen
    );
    let key = p.key();
    let v = &mut ctx.accounts.vault;
    v.has_short = false;
    emit!(ShortClosed {
        vault: v.key(),
        position: key,
        margin: 0,
        payout: 0,
        liquidated: true
    });
    Ok(())
}

#[derive(Accounts)]
pub struct Funding<'info> {
    pub keeper: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = keeper @ VaultError::NotKeeper, has_one = usdc_mint)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [VAULT_SEED, &vault.symbol], bump = vault.bump, has_one = buffer)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(address = vault.short_position @ VaultError::AccountMismatch)]
    pub short_position: Box<Account<'info, SimPosition>>,
    #[account(mut)]
    pub buffer: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = usdc_mint, token::authority = keeper)]
    pub keeper_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    pub usdc_mint: Box<Account<'info, SplMint>>,
    pub token_program: Program<'info, Token>,
}

pub fn handle_accrue_funding(
    ctx: Context<Funding>,
    amount: i64,
    rate_e9_per_h: i64,
    period_s: u32,
) -> Result<()> {
    let a = &ctx.accounts;
    require!(a.vault.has_short, VaultError::NoShort);
    let notional = a.short_position.notional;
    let cap =
        sm::bps_of_ceil(notional, a.config.max_funding_bps as u64).ok_or(VaultError::Overflow)?;
    require!(amount.unsigned_abs() <= cap, VaultError::FundingCap);
    if amount != 0 {
        let sym = a.vault.symbol;
        let bump = [a.vault.bump];
        let seeds: &[&[u8]] = &[VAULT_SEED, &sym, &bump];
        let (from, to, auth) = if amount > 0 {
            (
                a.keeper_usdc.to_account_info(),
                a.buffer.to_account_info(),
                a.keeper.to_account_info(),
            )
        } else {
            (
                a.buffer.to_account_info(),
                a.keeper_usdc.to_account_info(),
                a.vault.to_account_info(),
            )
        };
        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                a.token_program.key(),
                TransferChecked {
                    from,
                    mint: a.usdc_mint.to_account_info(),
                    to,
                    authority: auth,
                },
                &[seeds],
            ),
            amount.unsigned_abs(),
            a.usdc_mint.decimals,
        )?;
    }
    let v = &mut ctx.accounts.vault;
    v.funding_total = v.funding_total.saturating_add(amount);
    emit!(FundingAccrued {
        vault: v.key(),
        amount,
        rate_e9_per_h,
        period_s,
        notional
    });
    Ok(())
}
