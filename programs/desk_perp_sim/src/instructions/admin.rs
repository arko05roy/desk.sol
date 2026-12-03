use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

use crate::{error::SimError, state::*};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct MarketParams {
    pub feed_id: [u8; 32],
    pub max_leverage_bps: u32,
    pub mm_bps: u16,
    pub taker_fee_bps: u16,
    pub max_open_interest: u64,
    pub max_profit_bps: u32,
    pub price_source: PriceSource,
    pub active: bool,
}

impl MarketParams {
    fn validate(&self) -> Result<()> {
        // 1x..100x, mm < 1/maxLev so a max-leverage position isn't born liquidatable.
        require!((10_000..=1_000_000).contains(&self.max_leverage_bps), SimError::BadParam);
        require!(self.mm_bps > 0 && self.mm_bps < 5_000, SimError::BadParam);
        require!(
            (self.mm_bps as u64) * (self.max_leverage_bps as u64) < 10_000 * 10_000,
            SimError::BadParam
        );
        require!(self.taker_fee_bps <= 100, SimError::BadParam);
        require!((1..=100_000).contains(&self.max_profit_bps), SimError::BadParam);
        Ok(())
    }

    fn apply(&self, m: &mut SimMarket) {
        m.feed_id = self.feed_id;
        m.max_leverage_bps = self.max_leverage_bps;
        m.mm_bps = self.mm_bps;
        m.taker_fee_bps = self.taker_fee_bps;
        m.max_open_interest = self.max_open_interest;
        m.max_profit_bps = self.max_profit_bps;
        m.price_source = self.price_source;
        m.active = self.active;
    }
}

pub fn symbol_bytes(symbol: &str) -> Result<[u8; SYMBOL_LEN]> {
    let b = symbol.as_bytes();
    require!(
        !b.is_empty() && b.len() <= SYMBOL_LEN && b.iter().all(|c| c.is_ascii_graphic()),
        SimError::BadSymbol
    );
    let mut out = [0u8; SYMBOL_LEN];
    out[..b.len()].copy_from_slice(b);
    Ok(out)
}

// ---------------------------------------------------------------- init_config

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    pub mint: Account<'info, Mint>,
    #[account(
        init, payer = admin, seeds = [VAULT_SEED], bump,
        token::mint = mint, token::authority = config,
    )]
    pub vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn handle_init_config(
    ctx: Context<InitConfig>,
    oracle_authority: Pubkey,
    pyth_receiver: Pubkey,
    max_price_age_s: u32,
    allow_override: bool,
) -> Result<()> {
    require!(max_price_age_s > 0, SimError::BadParam);
    let c = &mut ctx.accounts.config;
    c.admin = ctx.accounts.admin.key();
    c.mint = ctx.accounts.mint.key();
    c.vault = ctx.accounts.vault.key();
    c.pyth_receiver = pyth_receiver;
    c.oracle_authority = oracle_authority;
    c.max_price_age_s = max_price_age_s;
    c.allow_override = allow_override;
    c.locked = 0;
    c.bump = ctx.bumps.config;
    c.vault_bump = ctx.bumps.vault;
    Ok(())
}

// ---------------------------------------------------------------- markets

#[derive(Accounts)]
#[instruction(symbol: String)]
pub struct InitMarket<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ SimError::NotAdmin)]
    pub config: Account<'info, Config>,
    #[account(
        init, payer = admin, space = 8 + SimMarket::INIT_SPACE,
        seeds = [MARKET_SEED, &symbol_bytes(&symbol)?], bump,
    )]
    pub market: Account<'info, SimMarket>,
    pub system_program: Program<'info, System>,
}

pub fn handle_init_market(ctx: Context<InitMarket>, symbol: String, params: MarketParams) -> Result<()> {
    params.validate()?;
    let m = &mut ctx.accounts.market;
    m.symbol = symbol_bytes(&symbol)?;
    m.open_interest = 0;
    m.override_price_e8 = 0;
    m.relay_price_e8 = 0;
    m.relay_publish_ts = 0;
    m.relay_source_slot = 0;
    m.bump = ctx.bumps.market;
    params.apply(m);
    Ok(())
}

#[derive(Accounts)]
pub struct AdminMarket<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ SimError::NotAdmin)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [MARKET_SEED, &market.symbol], bump = market.bump)]
    pub market: Account<'info, SimMarket>,
}

pub fn handle_update_market(ctx: Context<AdminMarket>, params: MarketParams) -> Result<()> {
    params.validate()?;
    params.apply(&mut ctx.accounts.market);
    Ok(())
}

/// Devnet only. `price_e8 = 0` clears the override and returns the market to Pyth.
pub fn handle_set_price_override(ctx: Context<AdminMarket>, price_e8: u64) -> Result<()> {
    require!(ctx.accounts.config.allow_override, SimError::OverrideDisabled);
    ctx.accounts.market.override_price_e8 = price_e8;
    Ok(())
}

#[derive(Accounts)]
pub struct AdminConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ SimError::NotAdmin)]
    pub config: Account<'info, Config>,
}

/// Rotates the relayer key.
pub fn handle_set_oracle_authority(ctx: Context<AdminConfig>, oracle_authority: Pubkey) -> Result<()> {
    ctx.accounts.config.oracle_authority = oracle_authority;
    Ok(())
}

// ---------------------------------------------------------------- vault

#[derive(Accounts)]
pub struct FundVault<'info> {
    pub funder: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, token::mint = config.mint, token::authority = funder)]
    pub funder_token: Account<'info, TokenAccount>,
    #[account(mut, address = config.vault)]
    pub vault: Account<'info, TokenAccount>,
    #[account(address = config.mint)]
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

/// Anyone can add LP liquidity. It is a donation to the vault, withdrawable only by admin.
pub fn handle_fund_vault(ctx: Context<FundVault>, amount: u64) -> Result<()> {
    require!(amount > 0, SimError::BadParam);
    let a = &ctx.accounts;
    token::transfer_checked(
        CpiContext::new(
            a.token_program.key(),
            TransferChecked {
                from: a.funder_token.to_account_info(),
                mint: a.mint.to_account_info(),
                to: a.vault.to_account_info(),
                authority: a.funder.to_account_info(),
            },
        ),
        amount,
        a.mint.decimals,
    )
}

#[derive(Accounts)]
pub struct WithdrawVault<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ SimError::NotAdmin)]
    pub config: Account<'info, Config>,
    #[account(mut, token::mint = config.mint)]
    pub to: Account<'info, TokenAccount>,
    #[account(mut, address = config.vault)]
    pub vault: Account<'info, TokenAccount>,
    #[account(address = config.mint)]
    pub mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
}

pub fn handle_withdraw_vault(ctx: Context<WithdrawVault>, amount: u64) -> Result<()> {
    let a = &ctx.accounts;
    let free = a.vault.amount.checked_sub(a.config.locked).ok_or(SimError::Overflow)?;
    require!(amount <= free, SimError::WithdrawLocked);
    let seeds: &[&[u8]] = &[CONFIG_SEED, &[a.config.bump]];
    token::transfer_checked(
        CpiContext::new_with_signer(
            a.token_program.key(),
            TransferChecked {
                from: a.vault.to_account_info(),
                mint: a.mint.to_account_info(),
                to: a.to.to_account_info(),
                authority: a.config.to_account_info(),
            },
            &[seeds],
        ),
        amount,
        a.mint.decimals,
    )
}
