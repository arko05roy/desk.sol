//! Depositors: `deposit` (tokens, the Earn switch), `deposit_usdc` (the desk's buffer seed,
//! or anyone), `withdraw`. All at NAV from the relayed mark posted in the same transaction.

use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token_2022::Token2022,
    token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked},
};
use desk_perp_sim::{PriceSource, SimMarket, SimPosition};

use crate::{error::VaultError, nav, state::*};

/// The relayed mark (relay-priced markets only, no override, fresh).
pub fn load_mark(cfg: &Config, m: &SimMarket, now: i64) -> Result<u64> {
    require!(
        m.price_source == PriceSource::Relay && m.override_price_e8 == 0 && m.relay_price_e8 > 0,
        VaultError::NoPrice
    );
    require!(
        now.saturating_sub(m.relay_publish_ts) <= cfg.max_price_age_s as i64,
        VaultError::StalePrice
    );
    Ok(m.relay_price_e8)
}

/// What the vault's short would pay if closed at `mark`; 0 without one.
pub fn short_value(
    v: &Vault,
    short: Option<&SimPosition>,
    short_key: Option<Pubkey>,
    m: &SimMarket,
    mark: u64,
) -> Result<u64> {
    if !v.has_short {
        return Ok(0);
    }
    let (p, k) = (
        short.ok_or(VaultError::ShortMissing)?,
        short_key.ok_or(VaultError::ShortMissing)?,
    );
    require_keys_eq!(k, v.short_position, VaultError::AccountMismatch);
    let s = nav::Short {
        margin: p.margin,
        notional: p.notional,
        entry_e8: p.entry_price_e8,
        max_profit: p.max_profit,
        taker_fee_bps: m.taker_fee_bps,
    };
    nav::short_value(&s, mark).ok_or_else(|| error!(VaultError::Overflow))
}

/// (mark, NAV) now. `buffer` is the buffer's balance; `seeded_out` (USDC out at cost: refund
/// seeds and margin loans) is added here.
pub fn nav_now(
    cfg: &Config,
    v: &Vault,
    m: &SimMarket,
    short: Option<&SimPosition>,
    short_key: Option<Pubkey>,
    tokens: u64,
    buffer: u64,
) -> Result<(u64, u64)> {
    let mark = load_mark(cfg, m, Clock::get()?.unix_timestamp)?;
    let s = short_value(v, short, short_key, m, mark)?;
    let b = buffer.checked_add(v.seeded_out).ok_or(VaultError::Overflow)?;
    let n = nav::nav(tokens, b, s, mark).ok_or(VaultError::Overflow)?;
    Ok((mark, n))
}

#[event]
pub struct VaultFlow {
    pub vault: Pubkey,
    pub owner: Pubkey,
    /// 0 deposit tokens, 1 deposit USDC, 2 withdraw.
    pub kind: u8,
    pub tokens: u64,
    pub usdc: u64,
    pub shares: u64,
    pub nav: u64,
    pub total_shares: u64,
    pub mark_e8: u64,
}

#[derive(Accounts)]
pub struct UserOp<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = usdc_mint)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        mut,
        seeds = [VAULT_SEED, &vault.symbol],
        bump = vault.bump,
        has_one = sim_market,
        has_one = mint,
        has_one = tokens,
        has_one = buffer,
    )]
    pub vault: Box<Account<'info, Vault>>,
    pub sim_market: Box<Account<'info, SimMarket>>,
    /// Required when the vault has a short (it's part of NAV).
    pub short_position: Option<Box<Account<'info, SimPosition>>>,
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub tokens: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub buffer: Box<InterfaceAccount<'info, TokenAccount>>,
    pub usdc_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init_if_needed,
        payer = user,
        associated_token::mint = mint,
        associated_token::authority = user,
        associated_token::token_program = token_2022_program,
    )]
    pub user_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = usdc_mint, token::authority = user)]
    pub user_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init_if_needed,
        payer = user,
        space = 8 + Depositor::INIT_SPACE,
        seeds = [DEPOSITOR_SEED, vault.key().as_ref(), user.key().as_ref()],
        bump,
    )]
    pub depositor: Box<Account<'info, Depositor>>,
    pub token_2022_program: Program<'info, Token2022>,
    pub usdc_token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

impl<'info> UserOp<'info> {
    /// (mark, nav) before this operation.
    fn value(&self) -> Result<(u64, u64)> {
        let sp = self.short_position.as_ref();
        nav_now(
            &self.config,
            &self.vault,
            &self.sim_market,
            sp.map(|p| &***p),
            sp.map(|p| p.key()),
            self.tokens.amount,
            self.buffer.amount,
        )
    }

    fn touch_depositor(&mut self, bump: u8) {
        let d = &mut self.depositor;
        if d.owner == Pubkey::default() {
            d.owner = self.user.key();
            d.vault = self.vault.key();
            d.bump = bump;
        }
    }

    fn vault_seeds(&self) -> ([u8; SYMBOL_LEN], [u8; 1]) {
        (self.vault.symbol, [self.vault.bump])
    }
}

/// Earn: deposit `amount` tokens; shares at NAV.
pub fn handle_deposit(mut ctx: Context<UserOp>, amount: u64, min_shares: u64) -> Result<()> {
    let a = &ctx.accounts;
    require!(!a.config.paused, VaultError::Paused);
    require!(amount > 0, VaultError::ZeroAmount);
    let (mark, nav0) = a.value()?;
    let value = nav::token_value(amount, mark).ok_or(VaultError::Overflow)?;
    require!(value > 0, VaultError::ZeroAmount);
    let after = nav::token_value(
        a.tokens
            .amount
            .checked_add(amount)
            .ok_or(VaultError::Overflow)?,
        mark,
    )
    .ok_or(VaultError::Overflow)?;
    require!(after <= a.config.max_tokens_usd, VaultError::VaultCap);
    let shares = nav::shares_for(value, nav0, a.vault.total_shares).ok_or(VaultError::Overflow)?;
    require!(shares > 0 && shares >= min_shares, VaultError::Slippage);

    token_interface::transfer_checked(
        CpiContext::new(
            a.token_2022_program.key(),
            TransferChecked {
                from: a.user_token.to_account_info(),
                mint: a.mint.to_account_info(),
                to: a.tokens.to_account_info(),
                authority: a.user.to_account_info(),
            },
        ),
        amount,
        a.mint.decimals,
    )?;

    let bump = ctx.bumps.depositor;
    let accs = &mut ctx.accounts;
    accs.touch_depositor(bump);
    let d = &mut accs.depositor;
    d.shares = d.shares.checked_add(shares).ok_or(VaultError::Overflow)?;
    d.token_claim = d
        .token_claim
        .checked_add(amount)
        .ok_or(VaultError::Overflow)?;
    d.cost_usd = d.cost_usd.checked_add(value).ok_or(VaultError::Overflow)?;
    let v = &mut accs.vault;
    v.total_shares = v
        .total_shares
        .checked_add(shares)
        .ok_or(VaultError::Overflow)?;
    v.token_claims = v
        .token_claims
        .checked_add(amount)
        .ok_or(VaultError::Overflow)?;
    emit!(VaultFlow {
        vault: v.key(),
        owner: accs.user.key(),
        kind: 0,
        tokens: amount,
        usdc: 0,
        shares,
        nav: nav0,
        total_shares: v.total_shares,
        mark_e8: mark
    });
    Ok(())
}

/// USDC into the buffer for shares at NAV (the desk's seed on devnet).
pub fn handle_deposit_usdc(mut ctx: Context<UserOp>, amount: u64, min_shares: u64) -> Result<()> {
    let a = &ctx.accounts;
    require!(!a.config.paused, VaultError::Paused);
    require!(amount > 0, VaultError::ZeroAmount);
    let (mark, nav0) = a.value()?;
    let shares = nav::shares_for(amount, nav0, a.vault.total_shares).ok_or(VaultError::Overflow)?;
    require!(shares > 0 && shares >= min_shares, VaultError::Slippage);
    token_interface::transfer_checked(
        CpiContext::new(
            a.usdc_token_program.key(),
            TransferChecked {
                from: a.user_usdc.to_account_info(),
                mint: a.usdc_mint.to_account_info(),
                to: a.buffer.to_account_info(),
                authority: a.user.to_account_info(),
            },
        ),
        amount,
        a.usdc_mint.decimals,
    )?;
    let bump = ctx.bumps.depositor;
    let accs = &mut ctx.accounts;
    accs.touch_depositor(bump);
    let d = &mut accs.depositor;
    d.shares = d.shares.checked_add(shares).ok_or(VaultError::Overflow)?;
    d.cost_usd = d.cost_usd.checked_add(amount).ok_or(VaultError::Overflow)?;
    let v = &mut accs.vault;
    v.total_shares = v
        .total_shares
        .checked_add(shares)
        .ok_or(VaultError::Overflow)?;
    emit!(VaultFlow {
        vault: v.key(),
        owner: accs.user.key(),
        kind: 1,
        tokens: 0,
        usdc: amount,
        shares,
        nav: nav0,
        total_shares: v.total_shares,
        mark_e8: mark
    });
    Ok(())
}

/// Burn `shares` for their value at NAV: the depositor's tokens first, the rest in USDC.
/// The keeper shrinks the short on its next tick (I5).
pub fn handle_withdraw(mut ctx: Context<UserOp>, shares: u64, min_value: u64) -> Result<()> {
    let a = &ctx.accounts;
    require!(shares > 0, VaultError::ZeroAmount);
    require!(a.depositor.shares >= shares, VaultError::NotEnoughShares);
    let (mark, nav0) = a.value()?;
    let value = nav::value_of(shares, nav0, a.vault.total_shares).ok_or(VaultError::Overflow)?;
    require!(value >= min_value, VaultError::Slippage);
    let claim =
        ((a.depositor.token_claim as u128 * shares as u128) / a.depositor.shares as u128) as u64;
    let (t_out, u_out) = nav::split(value, claim, a.tokens.amount, a.buffer.amount, mark)
        .ok_or(VaultError::Overflow)?;
    require!(a.buffer.amount >= u_out, VaultError::BufferShort);

    let (sym, bump) = a.vault_seeds();
    let seeds: &[&[u8]] = &[VAULT_SEED, &sym, &bump];
    if t_out > 0 {
        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                a.token_2022_program.key(),
                TransferChecked {
                    from: a.tokens.to_account_info(),
                    mint: a.mint.to_account_info(),
                    to: a.user_token.to_account_info(),
                    authority: a.vault.to_account_info(),
                },
                &[seeds],
            ),
            t_out,
            a.mint.decimals,
        )?;
    }
    if u_out > 0 {
        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                a.usdc_token_program.key(),
                TransferChecked {
                    from: a.buffer.to_account_info(),
                    mint: a.usdc_mint.to_account_info(),
                    to: a.user_usdc.to_account_info(),
                    authority: a.vault.to_account_info(),
                },
                &[seeds],
            ),
            u_out,
            a.usdc_mint.decimals,
        )?;
    }

    let accs = &mut ctx.accounts;
    let d = &mut accs.depositor;
    let cost_out = ((d.cost_usd as u128 * shares as u128) / d.shares as u128) as u64;
    d.cost_usd -= cost_out;
    d.token_claim = d.token_claim.saturating_sub(claim);
    d.shares -= shares;
    let v = &mut accs.vault;
    v.total_shares -= shares;
    v.token_claims = v.token_claims.saturating_sub(claim);
    emit!(VaultFlow {
        vault: v.key(),
        owner: accs.user.key(),
        kind: 2,
        tokens: t_out,
        usdc: u_out,
        shares,
        nav: nav0,
        total_shares: v.total_shares,
        mark_e8: mark
    });
    Ok(())
}
