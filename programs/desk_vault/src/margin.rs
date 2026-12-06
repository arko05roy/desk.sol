//! Trade from Earn: a depositor pledges vault shares and the vault lends the margin for one
//! isolated sim position (long or short), owned by a per-trade PDA.
//!
//! - Open: shares move off the depositor into the `MarginTrade` (so they can't be withdrawn),
//!   the buffer lends `margin + open fee`, counted in `seeded_out` so NAV is unchanged.
//!   The loan may be at most `MARGIN_LTV_BPS` of the pledged shares' value at NAV.
//! - Close (owner) or settle (anyone, after the sim liquidated it): the position's payout
//!   repays the loan to the buffer first, any profit goes to the owner's wallet, and a
//!   shortfall is paid by burning pledged shares at NAV. The rest return to the depositor.
//!
//! The sim position is isolated, so the most a trade can lose is its loan. With the loan
//! capped below the pledge's value, other depositors are only exposed if the pledge loses
//! more than (1 − LTV) of its value while the trade is open. A vault share is hedged, so
//! that takes a failure of the hedge itself.

use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{
        self, CloseAccount, Mint as SplMint, Token, TokenAccount as SplTokenAccount,
        TransferChecked,
    },
    token_interface::TokenAccount,
};
use desk_perp_sim::{
    cpi::{accounts as sim_accounts, close as sim_close, open_isolated as sim_open},
    math as sm,
    program::DeskPerpSim,
    Side, SimMarket, SimPosition,
};

use crate::{error::VaultError, nav, state::*, user::nav_now};

/// Loan ≤ 85% of the pledge's value (Jupiter lists JLP at 85% LTV, Apr 2026).
pub const MARGIN_LTV_BPS: u64 = 8_500;
pub const MARGIN_TRADE_SEED: &[u8] = b"mt";

/// One trade opened from Earn. Seeds `["mt", vault, owner, nonce]`. Owns the sim position
/// (`["position", this, 0]`) and a USDC account the payout lands in.
#[account]
#[derive(InitSpace)]
pub struct MarginTrade {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub nonce: u64,
    pub position: Pubkey,
    pub side: Side,
    pub margin: u64,
    pub leverage_bps: u32,
    /// USDC lent by the buffer (margin + open fee).
    pub loan: u64,
    /// Shares held as collateral, and the token claim that came with them.
    pub pledged_shares: u64,
    pub pledged_claim: u64,
    pub entry_e8: u64,
    pub opened_at: i64,
    pub bump: u8,
}

#[event]
pub struct MarginOpened {
    pub vault: Pubkey,
    pub trade: Pubkey,
    pub owner: Pubkey,
    pub position: Pubkey,
    pub side: Side,
    pub margin: u64,
    pub leverage_bps: u32,
    pub loan: u64,
    pub pledged_shares: u64,
    pub pledged_value: u64,
    pub mark_e8: u64,
}

#[event]
pub struct MarginSettled {
    pub vault: Pubkey,
    pub trade: Pubkey,
    pub owner: Pubkey,
    pub payout: u64,
    pub loan: u64,
    /// Paid to the owner's wallet.
    pub profit: u64,
    /// Loan not covered by the payout, and the shares burned for it.
    pub shortfall: u64,
    pub burned_shares: u64,
    /// Shortfall the pledge couldn't cover (borne by the vault).
    pub bad_debt: u64,
    pub returned_shares: u64,
    pub liquidated: bool,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct MarginOpenArgs {
    pub nonce: u64,
    pub side: Side,
    pub margin: u64,
    pub leverage_bps: u32,
    pub pledge_shares: u64,
}

#[derive(Accounts)]
#[instruction(args: MarginOpenArgs)]
pub struct MarginOpen<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = usdc_mint)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        mut,
        seeds = [VAULT_SEED, &vault.symbol],
        bump = vault.bump,
        has_one = sim_market,
        has_one = tokens,
        has_one = buffer,
    )]
    pub vault: Box<Account<'info, Vault>>,
    #[account(mut)]
    pub sim_market: Box<Account<'info, SimMarket>>,
    /// Required when the vault has a short (it's part of NAV).
    pub short_position: Option<Box<Account<'info, SimPosition>>>,
    pub tokens: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub buffer: Box<Account<'info, SplTokenAccount>>,
    pub usdc_mint: Box<Account<'info, SplMint>>,
    #[account(
        mut,
        seeds = [DEPOSITOR_SEED, vault.key().as_ref(), user.key().as_ref()],
        bump = depositor.bump,
        has_one = vault @ VaultError::AccountMismatch,
    )]
    pub depositor: Box<Account<'info, Depositor>>,
    #[account(
        init,
        payer = user,
        space = 8 + MarginTrade::INIT_SPACE,
        seeds = [MARGIN_TRADE_SEED, vault.key().as_ref(), user.key().as_ref(), &args.nonce.to_le_bytes()],
        bump,
    )]
    pub margin_trade: Box<Account<'info, MarginTrade>>,
    #[account(
        init,
        payer = user,
        associated_token::mint = usdc_mint,
        associated_token::authority = margin_trade,
        associated_token::token_program = token_program,
    )]
    pub trade_usdc: Box<Account<'info, SplTokenAccount>>,
    /// CHECK: the sim's Config PDA; the sim checks it.
    #[account(mut)]
    pub sim_config: UncheckedAccount<'info>,
    /// CHECK: created by the sim at `["position", margin_trade, 0]`.
    #[account(mut)]
    pub sim_position: UncheckedAccount<'info>,
    /// CHECK: the sim's LP vault; the sim checks it.
    #[account(mut)]
    pub sim_vault: UncheckedAccount<'info>,
    pub sim_program: Program<'info, DeskPerpSim>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

pub fn handle_margin_open(mut ctx: Context<MarginOpen>, args: MarginOpenArgs) -> Result<()> {
    let a = &ctx.accounts;
    require!(!a.config.paused, VaultError::Paused);
    require!(args.margin > 0 && args.pledge_shares > 0, VaultError::ZeroAmount);
    require!(a.depositor.shares >= args.pledge_shares, VaultError::NotEnoughShares);

    let sp = a.short_position.as_ref();
    let (mark, nav0) = nav_now(
        &a.config,
        &a.vault,
        &a.sim_market,
        sp.map(|p| &***p),
        sp.map(|p| p.key()),
        a.tokens.amount,
        a.buffer.amount,
    )?;
    let notional = sm::notional(args.margin, args.leverage_bps as u64).ok_or(VaultError::Overflow)?;
    let fee = sm::bps_of_ceil(notional, a.sim_market.taker_fee_bps as u64).ok_or(VaultError::Overflow)?;
    let loan = args.margin.checked_add(fee).ok_or(VaultError::Overflow)?;
    let pledged_value =
        nav::value_of(args.pledge_shares, nav0, a.vault.total_shares).ok_or(VaultError::Overflow)?;
    require!(
        (loan as u128) * (BPS as u128) <= (pledged_value as u128) * (MARGIN_LTV_BPS as u128),
        VaultError::PledgeTooSmall
    );
    require!(a.buffer.amount >= loan, VaultError::LendShort);

    // 1. Lend: buffer → the trade's USDC account.
    let sym = a.vault.symbol;
    let vbump = [a.vault.bump];
    let vseeds: &[&[u8]] = &[VAULT_SEED, &sym, &vbump];
    token::transfer_checked(
        CpiContext::new_with_signer(
            a.token_program.key(),
            TransferChecked {
                from: a.buffer.to_account_info(),
                mint: a.usdc_mint.to_account_info(),
                to: a.trade_usdc.to_account_info(),
                authority: a.vault.to_account_info(),
            },
            &[vseeds],
        ),
        loan,
        a.usdc_mint.decimals,
    )?;

    // 2. Open the isolated position, owned by the trade PDA; the user may close it as delegate.
    let vault_key = a.vault.key();
    let user_key = a.user.key();
    let nonce_b = args.nonce.to_le_bytes();
    let tbump = [ctx.bumps.margin_trade];
    let tseeds: &[&[u8]] = &[MARGIN_TRADE_SEED, vault_key.as_ref(), user_key.as_ref(), &nonce_b, &tbump];
    sim_open(
        CpiContext::new_with_signer(
            a.sim_program.key(),
            sim_accounts::OpenIsolated {
                payer: a.user.to_account_info(),
                owner: a.margin_trade.to_account_info(),
                config: a.sim_config.to_account_info(),
                market: a.sim_market.to_account_info(),
                position: a.sim_position.to_account_info(),
                owner_token: a.trade_usdc.to_account_info(),
                vault: a.sim_vault.to_account_info(),
                mint: a.usdc_mint.to_account_info(),
                oracle: None,
                token_program: a.token_program.to_account_info(),
                system_program: a.system_program.to_account_info(),
            },
            &[tseeds],
        ),
        0,
        args.side,
        args.margin,
        args.leverage_bps,
        user_key,
    )?;

    // 3. Books: pledge off the depositor, loan counted in NAV at cost.
    let accs = &mut ctx.accounts;
    let d = &mut accs.depositor;
    let claim = ((d.token_claim as u128 * args.pledge_shares as u128) / d.shares as u128) as u64;
    d.shares -= args.pledge_shares;
    d.token_claim = d.token_claim.saturating_sub(claim);
    let v = &mut accs.vault;
    v.seeded_out = v.seeded_out.checked_add(loan).ok_or(VaultError::Overflow)?;
    let position = accs.sim_position.key();
    let t = &mut accs.margin_trade;
    t.vault = vault_key;
    t.owner = user_key;
    t.nonce = args.nonce;
    t.position = position;
    t.side = args.side;
    t.margin = args.margin;
    t.leverage_bps = args.leverage_bps;
    t.loan = loan;
    t.pledged_shares = args.pledge_shares;
    t.pledged_claim = claim;
    t.entry_e8 = mark;
    t.opened_at = Clock::get()?.unix_timestamp;
    t.bump = ctx.bumps.margin_trade;
    emit!(MarginOpened {
        vault: vault_key,
        trade: t.key(),
        owner: user_key,
        position,
        side: args.side,
        margin: args.margin,
        leverage_bps: args.leverage_bps,
        loan,
        pledged_shares: args.pledge_shares,
        pledged_value,
        mark_e8: mark,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct MarginClose<'info> {
    /// The owner (`margin_close`), or anyone (`margin_settle`, position already gone).
    pub caller: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = usdc_mint)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        mut,
        seeds = [VAULT_SEED, &vault.symbol],
        bump = vault.bump,
        has_one = sim_market,
        has_one = tokens,
        has_one = buffer,
    )]
    pub vault: Box<Account<'info, Vault>>,
    #[account(mut)]
    pub sim_market: Box<Account<'info, SimMarket>>,
    pub short_position: Option<Box<Account<'info, SimPosition>>>,
    pub tokens: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub buffer: Box<Account<'info, SplTokenAccount>>,
    pub usdc_mint: Box<Account<'info, SplMint>>,
    #[account(
        mut,
        seeds = [DEPOSITOR_SEED, vault.key().as_ref(), owner.key().as_ref()],
        bump = depositor.bump,
    )]
    pub depositor: Box<Account<'info, Depositor>>,
    #[account(
        mut,
        close = owner,
        has_one = vault @ VaultError::AccountMismatch,
        has_one = owner @ VaultError::AccountMismatch,
    )]
    pub margin_trade: Box<Account<'info, MarginTrade>>,
    #[account(
        mut,
        associated_token::mint = usdc_mint,
        associated_token::authority = margin_trade,
        associated_token::token_program = token_program,
    )]
    pub trade_usdc: Box<Account<'info, SplTokenAccount>>,
    /// CHECK: equals margin_trade.owner (has_one); gets the rent back.
    #[account(mut)]
    pub owner: UncheckedAccount<'info>,
    #[account(mut, token::mint = usdc_mint, token::authority = owner)]
    pub owner_usdc: Box<Account<'info, SplTokenAccount>>,
    /// CHECK: the sim's Config PDA; the sim checks it.
    #[account(mut)]
    pub sim_config: UncheckedAccount<'info>,
    /// CHECK: must be this trade's position.
    #[account(mut, address = margin_trade.position @ VaultError::AccountMismatch)]
    pub sim_position: UncheckedAccount<'info>,
    /// CHECK: the sim's LP vault; the sim checks it.
    #[account(mut)]
    pub sim_vault: UncheckedAccount<'info>,
    pub sim_program: Program<'info, DeskPerpSim>,
    pub token_program: Program<'info, Token>,
}

/// Owner closes the position at the mark, then settles.
pub fn handle_margin_close(ctx: Context<MarginClose>) -> Result<()> {
    let a = &ctx.accounts;
    require_keys_eq!(a.caller.key(), a.margin_trade.owner, VaultError::NotOwner);
    let t = &a.margin_trade;
    let nonce_b = t.nonce.to_le_bytes();
    let tbump = [t.bump];
    let vault_key = t.vault;
    let owner_key = t.owner;
    let tseeds: &[&[u8]] = &[MARGIN_TRADE_SEED, vault_key.as_ref(), owner_key.as_ref(), &nonce_b, &tbump];
    sim_close(CpiContext::new_with_signer(
        a.sim_program.key(),
        sim_accounts::Settle {
            signer: a.margin_trade.to_account_info(),
            config: a.sim_config.to_account_info(),
            market: a.sim_market.to_account_info(),
            position: a.sim_position.to_account_info(),
            owner: a.margin_trade.to_account_info(),
            owner_token: a.trade_usdc.to_account_info(),
            vault: a.sim_vault.to_account_info(),
            mint: a.usdc_mint.to_account_info(),
            oracle: None,
            token_program: a.token_program.to_account_info(),
        },
        &[tseeds],
    ))?;
    settle(ctx, false)
}

/// Anyone: the sim already closed the position (liquidated, or the owner closed it there as
/// delegate). The payout is whatever sits in the trade's USDC account.
pub fn handle_margin_settle(ctx: Context<MarginClose>) -> Result<()> {
    let p = &ctx.accounts.sim_position;
    require!(p.lamports() == 0 && p.data_is_empty(), VaultError::PositionStillOpen);
    settle(ctx, true)
}

fn settle(mut ctx: Context<MarginClose>, liquidated: bool) -> Result<()> {
    let a = &mut ctx.accounts;
    a.trade_usdc.reload()?;
    let payout = a.trade_usdc.amount;
    let t = &a.margin_trade;
    let loan = t.loan;
    let pledged = t.pledged_shares;
    let pledged_claim = t.pledged_claim;
    let nonce_b = t.nonce.to_le_bytes();
    let tbump = [t.bump];
    let vault_key = t.vault;
    let owner_key = t.owner;
    let tseeds: &[&[u8]] = &[MARGIN_TRADE_SEED, vault_key.as_ref(), owner_key.as_ref(), &nonce_b, &tbump];

    let repay = payout.min(loan);
    let profit = payout - repay;
    let shortfall = loan - repay;
    let to_buffer = a.buffer.to_account_info();
    let to_owner = a.owner_usdc.to_account_info();
    for (to, amount) in [(to_buffer, repay), (to_owner, profit)] {
        if amount == 0 {
            continue;
        }
        token::transfer_checked(
            CpiContext::new_with_signer(
                a.token_program.key(),
                TransferChecked {
                    from: a.trade_usdc.to_account_info(),
                    mint: a.usdc_mint.to_account_info(),
                    to,
                    authority: a.margin_trade.to_account_info(),
                },
                &[tseeds],
            ),
            amount,
            a.usdc_mint.decimals,
        )?;
    }
    token::close_account(CpiContext::new_with_signer(
        a.token_program.key(),
        CloseAccount {
            account: a.trade_usdc.to_account_info(),
            destination: a.owner.to_account_info(),
            authority: a.margin_trade.to_account_info(),
        },
        &[tseeds],
    ))?;

    // The loan is back (or lost); NAV now counts the buffer instead.
    a.vault.seeded_out = a.vault.seeded_out.saturating_sub(loan);
    a.buffer.reload()?;

    let (mut burned, mut bad_debt) = (0u64, 0u64);
    if shortfall > 0 {
        let sp = a.short_position.as_ref();
        let (_, nav1) = nav_now(
            &a.config,
            &a.vault,
            &a.sim_market,
            sp.map(|p| &***p),
            sp.map(|p| p.key()),
            a.tokens.amount,
            a.buffer.amount,
        )?;
        let total = a.vault.total_shares as u128;
        // Shares worth the shortfall, rounded up, at most the pledge.
        let need = if nav1 == 0 {
            u128::MAX
        } else {
            (shortfall as u128 * total).div_ceil(nav1 as u128)
        };
        burned = need.min(pledged as u128) as u64;
        if (burned as u128) < need {
            let covered = nav::value_of(burned, nav1, a.vault.total_shares).ok_or(VaultError::Overflow)?;
            bad_debt = shortfall.saturating_sub(covered);
        }
    }
    let returned = pledged - burned;
    let claim_back = if pledged == 0 {
        0
    } else {
        ((pledged_claim as u128 * returned as u128) / pledged as u128) as u64
    };
    let v = &mut a.vault;
    v.total_shares -= burned;
    v.token_claims = v.token_claims.saturating_sub(pledged_claim - claim_back);
    let d = &mut a.depositor;
    d.shares = d.shares.checked_add(returned).ok_or(VaultError::Overflow)?;
    d.token_claim = d.token_claim.checked_add(claim_back).ok_or(VaultError::Overflow)?;

    emit!(MarginSettled {
        vault: vault_key,
        trade: a.margin_trade.key(),
        owner: owner_key,
        payout,
        loan,
        profit,
        shortfall,
        burned_shares: burned,
        bad_debt,
        returned_shares: returned,
        liquidated,
    });
    Ok(())
}
