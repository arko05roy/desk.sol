use anchor_lang::prelude::*;
use anchor_spl::{
    token_2022::Token2022,
    token_interface::{Mint, TokenAccount, TokenInterface},
};
use desk_spot::SpotSymbol;

use crate::{error::VaultError, state::*};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug)]
pub struct ConfigArgs {
    pub keeper: Pubkey,
    pub short_lev_bps: u32,
    pub max_tokens_usd: u64,
    pub max_price_age_s: u32,
    pub max_funding_bps: u16,
    pub paused: bool,
}

fn apply(c: &mut Config, a: &ConfigArgs) -> Result<()> {
    require!(
        a.short_lev_bps >= 10_000
            && a.short_lev_bps <= 50_000
            && a.max_tokens_usd > 0
            && a.max_price_age_s > 0
            && a.max_price_age_s <= MAX_PRICE_AGE_CEILING_S
            && a.max_funding_bps <= 100,
        VaultError::BadParams
    );
    c.keeper = a.keeper;
    c.short_lev_bps = a.short_lev_bps;
    c.max_tokens_usd = a.max_tokens_usd;
    c.max_price_age_s = a.max_price_age_s;
    c.max_funding_bps = a.max_funding_bps;
    c.paused = a.paused;
    Ok(())
}

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    pub usdc_mint: InterfaceAccount<'info, Mint>,
    pub system_program: Program<'info, System>,
}

pub fn handle_init_config(ctx: Context<InitConfig>, args: ConfigArgs) -> Result<()> {
    let c = &mut ctx.accounts.config;
    c.admin = ctx.accounts.admin.key();
    c.usdc_mint = ctx.accounts.usdc_mint.key();
    c.bump = ctx.bumps.config;
    apply(c, &args)
}

#[derive(Accounts)]
pub struct AdminConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VaultError::NotAdmin)]
    pub config: Account<'info, Config>,
}

pub fn handle_set_params(ctx: Context<AdminConfig>, args: ConfigArgs) -> Result<()> {
    apply(&mut ctx.accounts.config, &args)
}

/// Admin. One vault per desk_spot symbol, with its token and USDC accounts.
#[derive(Accounts)]
pub struct InitVault<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VaultError::NotAdmin, has_one = usdc_mint)]
    pub config: Box<Account<'info, Config>>,
    #[account(has_one = mint)]
    pub spot_symbol: Box<Account<'info, SpotSymbol>>,
    #[account(init, payer = admin, space = 8 + Vault::INIT_SPACE, seeds = [VAULT_SEED, &spot_symbol.symbol], bump)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(
        init,
        payer = admin,
        seeds = [TOKENS_SEED, &spot_symbol.symbol],
        bump,
        token::mint = mint,
        token::authority = vault,
        token::token_program = token_2022_program,
    )]
    pub tokens: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init,
        payer = admin,
        seeds = [BUFFER_SEED, &spot_symbol.symbol],
        bump,
        token::mint = usdc_mint,
        token::authority = vault,
        token::token_program = usdc_token_program,
    )]
    pub buffer: Box<InterfaceAccount<'info, TokenAccount>>,
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    pub usdc_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_2022_program: Program<'info, Token2022>,
    pub usdc_token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

pub fn handle_init_vault(ctx: Context<InitVault>) -> Result<()> {
    let sp = &ctx.accounts.spot_symbol;
    let v = &mut ctx.accounts.vault;
    v.symbol = sp.symbol;
    v.spot_symbol = sp.key();
    v.mint = sp.mint;
    v.sim_market = sp.sim_market;
    v.tokens = ctx.accounts.tokens.key();
    v.buffer = ctx.accounts.buffer.key();
    v.created_at = Clock::get()?.unix_timestamp;
    v.bump = ctx.bumps.vault;
    v.tokens_bump = ctx.bumps.tokens;
    v.buffer_bump = ctx.bumps.buffer;
    Ok(())
}
