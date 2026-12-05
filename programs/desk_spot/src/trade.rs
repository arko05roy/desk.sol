use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token_2022::Token2022,
    token_interface::{self, Burn, Mint, MintTo, TokenAccount, TokenInterface, TransferChecked},
};
use desk_perp_sim::{PriceSource, SimMarket};

use crate::{error::SpotError, math, state::*};

/// The relayed Phoenix mark of `m`, 8 dp. Relay-priced markets only, no overrides, at
/// most `cfg.max_price_age_s` old (the relayer posts it in the same transaction).
pub fn load_mark(cfg: &Config, m: &SimMarket, now: i64) -> Result<u64> {
    require!(
        m.price_source == PriceSource::Relay && m.override_price_e8 == 0 && m.relay_price_e8 > 0,
        SpotError::NoPrice
    );
    require!(
        now.saturating_sub(m.relay_publish_ts) <= cfg.max_price_age_s as i64,
        SpotError::StalePrice
    );
    Ok(m.relay_price_e8)
}

pub fn spread_bps(cfg: &Config, now: i64) -> u16 {
    if cfg.session_open && !math::is_weekend_utc(now) {
        cfg.spread_session_bps
    } else {
        cfg.spread_offhours_bps
    }
}

#[event]
pub struct SpotFill {
    pub user: Pubkey,
    pub symbol: [u8; SYMBOL_LEN],
    pub buy: bool,
    pub tokens: u64,
    pub usdc: u64,
    pub price_e8: u64,
    pub spread_bps: u16,
    pub price_ts: i64,
}

#[derive(Accounts)]
pub struct Trade<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = usdc_mint)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        mut,
        seeds = [SYMBOL_SEED, &spot_symbol.symbol],
        bump = spot_symbol.bump,
        has_one = sim_market,
        has_one = mint,
        has_one = reserve,
    )]
    pub spot_symbol: Box<Account<'info, SpotSymbol>>,
    pub sim_market: Box<Account<'info, SimMarket>>,
    #[account(mut)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub reserve: Box<InterfaceAccount<'info, TokenAccount>>,
    pub usdc_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, token::mint = usdc_mint, token::authority = user)]
    pub user_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init_if_needed,
        payer = user,
        associated_token::mint = mint,
        associated_token::authority = user,
        associated_token::token_program = token_2022_program,
    )]
    pub user_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(init_if_needed, payer = user, space = 8 + WalletSpot::INIT_SPACE, seeds = [WALLET_SEED, user.key().as_ref()], bump)]
    pub wallet: Box<Account<'info, WalletSpot>>,
    pub usdc_token_program: Interface<'info, TokenInterface>,
    pub token_2022_program: Program<'info, Token2022>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

fn touch_wallet(w: &mut WalletSpot, user: Pubkey, bump: u8) {
    if w.user == Pubkey::default() {
        w.user = user;
        w.bump = bump;
    }
}

/// One signature: USDC in at mark × (1 + spread), `<SYMBOL>x` minted to the user's ATA.
pub fn handle_buy(ctx: Context<Trade>, usdc_in: u64, min_tokens_out: u64) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = &ctx.accounts;
    require!(!a.config.paused, SpotError::Paused);
    require!(a.spot_symbol.active, SpotError::Inactive);
    require!(usdc_in > 0, SpotError::ZeroAmount);
    let px = load_mark(&a.config, &a.sim_market, now)?;
    let spread = spread_bps(&a.config, now);
    let tokens = math::tokens_for_usdc(usdc_in, px, spread).ok_or(SpotError::Overflow)?;
    require!(tokens > 0, SpotError::ZeroAmount);
    require!(tokens >= min_tokens_out, SpotError::Slippage);

    let net = a
        .wallet
        .net_usd
        .checked_add(usdc_in)
        .ok_or(SpotError::Overflow)?;
    require!(net <= a.config.max_wallet_usd, SpotError::WalletCap);
    let outstanding = a
        .spot_symbol
        .outstanding
        .checked_add(tokens)
        .ok_or(SpotError::Overflow)?;
    let exposure = math::value_at_mark(outstanding, px).ok_or(SpotError::Overflow)?;
    require!(
        exposure <= a.spot_symbol.max_outstanding_usd,
        SpotError::SymbolCap
    );

    token_interface::transfer_checked(
        CpiContext::new(
            a.usdc_token_program.key(),
            TransferChecked {
                from: a.user_usdc.to_account_info(),
                mint: a.usdc_mint.to_account_info(),
                to: a.reserve.to_account_info(),
                authority: a.user.to_account_info(),
            },
        ),
        usdc_in,
        a.usdc_mint.decimals,
    )?;
    let s = &a.spot_symbol;
    token_interface::mint_to(
        CpiContext::new_with_signer(
            a.token_2022_program.key(),
            MintTo {
                mint: a.mint.to_account_info(),
                to: a.user_token.to_account_info(),
                authority: s.to_account_info(),
            },
            &[&[SYMBOL_SEED, &s.symbol, &[s.bump]]],
        ),
        tokens,
    )?;

    // Paid minus value at mark (rounded down) = spread kept in the reserve.
    let at_mark = ((tokens as u128 * px as u128) / 100_000_000) as u64;
    let user = a.user.key();
    let wallet_bump = ctx.bumps.wallet;
    let s = &mut ctx.accounts.spot_symbol;
    s.outstanding = outstanding;
    s.usdc_in = s.usdc_in.saturating_add(usdc_in);
    s.spread_earned = s
        .spread_earned
        .saturating_add(usdc_in.saturating_sub(at_mark));
    let w = &mut ctx.accounts.wallet;
    touch_wallet(w, user, wallet_bump);
    w.net_usd = net;
    emit!(SpotFill {
        user,
        symbol: s.symbol,
        buy: true,
        tokens,
        usdc: usdc_in,
        price_e8: px,
        spread_bps: spread,
        price_ts: ctx.accounts.sim_market.relay_publish_ts,
    });
    Ok(())
}

/// One signature: `tokens` burned, USDC out of the reserve at mark × (1 − spread).
pub fn handle_sell(ctx: Context<Trade>, tokens: u64, min_usdc_out: u64) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = &ctx.accounts;
    require!(tokens > 0, SpotError::ZeroAmount);
    let px = load_mark(&a.config, &a.sim_market, now)?;
    let spread = spread_bps(&a.config, now);
    let usdc_out = math::usdc_for_tokens(tokens, px, spread).ok_or(SpotError::Overflow)?;
    require!(usdc_out > 0, SpotError::ZeroAmount);
    require!(usdc_out >= min_usdc_out, SpotError::Slippage);
    require!(a.reserve.amount >= usdc_out, SpotError::ReserveShort);

    token_interface::burn(
        CpiContext::new(
            a.token_2022_program.key(),
            Burn {
                mint: a.mint.to_account_info(),
                from: a.user_token.to_account_info(),
                authority: a.user.to_account_info(),
            },
        ),
        tokens,
    )?;
    let s = &a.spot_symbol;
    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            a.usdc_token_program.key(),
            TransferChecked {
                from: a.reserve.to_account_info(),
                mint: a.usdc_mint.to_account_info(),
                to: a.user_usdc.to_account_info(),
                authority: s.to_account_info(),
            },
            &[&[SYMBOL_SEED, &s.symbol, &[s.bump]]],
        ),
        usdc_out,
        a.usdc_mint.decimals,
    )?;

    let at_mark = math::value_at_mark(tokens, px).ok_or(SpotError::Overflow)?;
    let user = a.user.key();
    let wallet_bump = ctx.bumps.wallet;
    let s = &mut ctx.accounts.spot_symbol;
    // The burn above already failed if the user held fewer tokens; supply ≥ their balance.
    s.outstanding = s.outstanding.saturating_sub(tokens);
    s.usdc_out = s.usdc_out.saturating_add(usdc_out);
    s.spread_earned = s
        .spread_earned
        .saturating_add(at_mark.saturating_sub(usdc_out));
    let w = &mut ctx.accounts.wallet;
    touch_wallet(w, user, wallet_bump);
    w.net_usd = w.net_usd.saturating_sub(usdc_out);
    emit!(SpotFill {
        user,
        symbol: s.symbol,
        buy: false,
        tokens,
        usdc: usdc_out,
        price_e8: px,
        spread_bps: spread,
        price_ts: ctx.accounts.sim_market.relay_publish_ts,
    });
    Ok(())
}
