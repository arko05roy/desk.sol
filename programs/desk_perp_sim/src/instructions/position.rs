use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

use crate::{error::SimError, math, oracle::load_price, state::*};

#[event]
pub struct PositionOpened {
    pub position: Pubkey,
    pub owner: Pubkey,
    pub delegate: Pubkey,
    pub market: Pubkey,
    pub side: Side,
    pub margin: u64,
    pub notional: u64,
    pub entry_price_e8: u64,
    pub liq_price_e8: u64,
    pub open_fee: u64,
}

#[event]
pub struct PositionClosed {
    pub position: Pubkey,
    pub owner: Pubkey,
    pub exit_price_e8: u64,
    pub pnl: i64,
    pub close_fee: u64,
    pub payout: u64,
    pub liquidated: bool,
}

// ---------------------------------------------------------------- open

#[derive(Accounts)]
#[instruction(nonce: u64)]
pub struct OpenIsolated<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub owner: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [MARKET_SEED, &market.symbol], bump = market.bump)]
    pub market: Account<'info, SimMarket>,
    #[account(
        init, payer = payer, space = 8 + SimPosition::INIT_SPACE,
        seeds = [POSITION_SEED, owner.key().as_ref(), &nonce.to_le_bytes()], bump,
    )]
    pub position: Account<'info, SimPosition>,
    #[account(mut, token::mint = config.mint, token::authority = owner)]
    pub owner_token: Account<'info, TokenAccount>,
    #[account(mut, address = config.vault)]
    pub vault: Account<'info, TokenAccount>,
    #[account(address = config.mint)]
    pub mint: Account<'info, Mint>,
    /// CHECK: owner, feed and freshness are checked in `oracle::load_price`.
    pub oracle: Option<UncheckedAccount<'info>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

/// Opens one isolated position. The owner pays `margin + open_fee`; the most the owner
/// can lose on this position is `margin` plus that fee.
pub fn handle_open_isolated(
    mut ctx: Context<OpenIsolated>,
    nonce: u64,
    side: Side,
    margin: u64,
    leverage_bps: u32,
    delegate: Pubkey,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = &mut ctx.accounts;
    let market = &a.market;
    require!(market.active, SimError::MarketInactive);
    require!(margin > 0, SimError::ZeroMargin);
    require!(
        leverage_bps >= 10_000 && leverage_bps <= market.max_leverage_bps,
        SimError::BadLeverage
    );

    let price = load_price(&a.config, market, a.oracle.as_ref().map(|o| o.as_ref()), now)?;
    let notional = math::notional(margin, leverage_bps as u64).ok_or(SimError::Overflow)?;
    let open_fee = math::bps_of_ceil(notional, market.taker_fee_bps as u64).ok_or(SimError::Overflow)?;
    let max_profit = math::bps_of_ceil(notional, market.max_profit_bps as u64).ok_or(SimError::Overflow)?;

    let new_oi = market.open_interest.checked_add(notional).ok_or(SimError::Overflow)?;
    require!(
        market.max_open_interest == 0 || new_oi <= market.max_open_interest,
        SimError::OpenInterestCap
    );
    // The vault's free balance (before this deposit) must cover the profit ceiling.
    let free = a.vault.amount.saturating_sub(a.config.locked);
    require!(free >= max_profit, SimError::VaultInsufficient);

    let total_in = margin.checked_add(open_fee).ok_or(SimError::Overflow)?;
    token::transfer_checked(
        CpiContext::new(
            a.token_program.key(),
            TransferChecked {
                from: a.owner_token.to_account_info(),
                mint: a.mint.to_account_info(),
                to: a.vault.to_account_info(),
                authority: a.owner.to_account_info(),
            },
        ),
        total_in,
        a.mint.decimals,
    )?;

    let reserve = margin.checked_add(max_profit).ok_or(SimError::Overflow)?;
    a.config.locked = a.config.locked.checked_add(reserve).ok_or(SimError::Overflow)?;
    a.market.open_interest = new_oi;

    let p = &mut a.position;
    p.owner = a.owner.key();
    p.delegate = delegate;
    p.market = a.market.key();
    p.nonce = nonce;
    p.side = side;
    p.margin = margin;
    p.notional = notional;
    p.entry_price_e8 = price;
    p.max_profit = max_profit;
    p.opened_at = now;
    p.bump = ctx.bumps.position;

    let liq = math::liq_price(side.into(), margin, notional, a.market.mm_bps as u64, price).unwrap_or(0);
    emit!(PositionOpened {
        position: p.key(),
        owner: p.owner,
        delegate,
        market: p.market,
        side,
        margin,
        notional,
        entry_price_e8: price,
        liq_price_e8: liq,
        open_fee,
    });
    Ok(())
}

// ---------------------------------------------------------------- close / liquidate

#[derive(Accounts)]
pub struct Settle<'info> {
    /// Owner or delegate for `close`; anyone for `liquidate`.
    pub signer: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, address = position.market)]
    pub market: Account<'info, SimMarket>,
    #[account(
        mut, close = owner, has_one = owner,
        seeds = [POSITION_SEED, owner.key().as_ref(), &position.nonce.to_le_bytes()],
        bump = position.bump,
    )]
    pub position: Account<'info, SimPosition>,
    /// CHECK: must equal position.owner (has_one); receives the rent refund.
    #[account(mut)]
    pub owner: UncheckedAccount<'info>,
    /// Payout always goes to the owner, never to the delegate or liquidator.
    #[account(mut, token::mint = config.mint, token::authority = owner)]
    pub owner_token: Account<'info, TokenAccount>,
    #[account(mut, address = config.vault)]
    pub vault: Account<'info, TokenAccount>,
    #[account(address = config.mint)]
    pub mint: Account<'info, Mint>,
    /// CHECK: owner, feed and freshness are checked in `oracle::load_price`.
    pub oracle: Option<UncheckedAccount<'info>>,
    pub token_program: Program<'info, Token>,
}

pub fn handle_close(ctx: Context<Settle>) -> Result<()> {
    let s = ctx.accounts.signer.key();
    let p = &ctx.accounts.position;
    require!(s == p.owner || s == p.delegate, SimError::NotOwnerOrDelegate);
    settle(ctx, false)
}

/// Permissionless once equity is at or below maintenance margin.
pub fn handle_liquidate(ctx: Context<Settle>) -> Result<()> {
    settle(ctx, true)
}

fn settle(mut ctx: Context<Settle>, liquidation: bool) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = &mut ctx.accounts;
    let p = &a.position;
    let price = load_price(&a.config, &a.market, a.oracle.as_ref().map(|o| o.as_ref()), now)?;

    let pnl = math::pnl(p.side.into(), p.notional, p.entry_price_e8, price).ok_or(SimError::Overflow)?;
    let liquidatable = math::is_liquidatable(p.margin, p.notional, a.market.mm_bps as u64, pnl);
    if liquidation {
        require!(liquidatable, SimError::NotLiquidatable);
    }
    let close_fee = math::bps_of_ceil(p.notional, a.market.taker_fee_bps as u64).ok_or(SimError::Overflow)?;
    let payout = math::payout(p.margin, pnl, close_fee, p.max_profit);

    if payout > 0 {
        let seeds: &[&[u8]] = &[CONFIG_SEED, &[a.config.bump]];
        token::transfer_checked(
            CpiContext::new_with_signer(
                a.token_program.key(),
                TransferChecked {
                    from: a.vault.to_account_info(),
                    mint: a.mint.to_account_info(),
                    to: a.owner_token.to_account_info(),
                    authority: a.config.to_account_info(),
                },
                &[seeds],
            ),
            payout,
            a.mint.decimals,
        )?;
    }

    let reserve = p.margin.checked_add(p.max_profit).ok_or(SimError::Overflow)?;
    a.config.locked = a.config.locked.checked_sub(reserve).ok_or(SimError::Overflow)?;
    a.market.open_interest = a.market.open_interest.saturating_sub(p.notional);

    emit!(PositionClosed {
        position: p.key(),
        owner: p.owner,
        exit_price_e8: price,
        pnl: i64::try_from(pnl).map_err(|_| SimError::Overflow)?,
        close_fee,
        payout,
        liquidated: liquidation,
    });
    Ok(())
}
