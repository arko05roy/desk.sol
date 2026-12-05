use anchor_lang::{prelude::*, system_program};
use anchor_spl::{
    token_2022::Token2022,
    token_interface::{
        self, token_metadata_initialize, Mint, TokenAccount, TokenInterface,
        TokenMetadataInitialize, TransferChecked,
    },
};
use desk_perp_sim::{PriceSource, SimMarket};

const MULTISIG_LEN: usize = 355;

use crate::{error::SpotError, math::value_at_mark, state::*, trade::load_mark};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug)]
pub struct ConfigArgs {
    pub oracle_authority: Pubkey,
    pub spread_session_bps: u16,
    pub spread_offhours_bps: u16,
    pub max_wallet_usd: u64,
    pub max_price_age_s: u32,
    pub paused: bool,
}

fn apply(cfg: &mut Config, a: &ConfigArgs) -> Result<()> {
    require!(
        a.spread_session_bps <= MAX_SPREAD_BPS
            && a.spread_offhours_bps <= MAX_SPREAD_BPS
            && a.spread_session_bps <= a.spread_offhours_bps
            && a.max_wallet_usd > 0
            && a.max_price_age_s > 0
            && a.max_price_age_s <= MAX_PRICE_AGE_CEILING_S,
        SpotError::BadParams
    );
    cfg.oracle_authority = a.oracle_authority;
    cfg.spread_session_bps = a.spread_session_bps;
    cfg.spread_offhours_bps = a.spread_offhours_bps;
    cfg.max_wallet_usd = a.max_wallet_usd;
    cfg.max_price_age_s = a.max_price_age_s;
    cfg.paused = a.paused;
    Ok(())
}

// ------------------------------------------------------------------ config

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
    let cfg = &mut ctx.accounts.config;
    cfg.admin = ctx.accounts.admin.key();
    cfg.usdc_mint = ctx.accounts.usdc_mint.key();
    cfg.session_open = false;
    cfg.bump = ctx.bumps.config;
    apply(cfg, &args)
}

#[derive(Accounts)]
pub struct AdminConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ SpotError::NotAdmin)]
    pub config: Account<'info, Config>,
}

pub fn handle_set_params(ctx: Context<AdminConfig>, args: ConfigArgs) -> Result<()> {
    apply(&mut ctx.accounts.config, &args)
}

#[derive(Accounts)]
pub struct SetSession<'info> {
    pub oracle_authority: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = oracle_authority @ SpotError::NotOracleAuthority)]
    pub config: Account<'info, Config>,
}

pub fn handle_set_session(ctx: Context<SetSession>, open: bool) -> Result<()> {
    ctx.accounts.config.session_open = open;
    Ok(())
}

// ------------------------------------------------------------------ symbols

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct InitSymbolArgs {
    pub symbol: [u8; SYMBOL_LEN],
    /// Metadata name, e.g. "NVIDIA (desk test)".
    pub name: String,
    pub uri: String,
    pub max_outstanding_usd: u64,
}

#[derive(Accounts)]
#[instruction(args: InitSymbolArgs)]
pub struct InitSymbol<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ SpotError::NotAdmin, has_one = usdc_mint)]
    pub config: Box<Account<'info, Config>>,
    pub sim_market: Box<Account<'info, SimMarket>>,
    #[account(init, payer = admin, space = 8 + SpotSymbol::INIT_SPACE, seeds = [SYMBOL_SEED, &args.symbol], bump)]
    pub spot_symbol: Box<Account<'info, SpotSymbol>>,
    #[account(
        init,
        payer = admin,
        seeds = [MINT_SEED, &args.symbol],
        bump,
        mint::decimals = TOKEN_DECIMALS,
        mint::authority = spot_symbol,
        mint::token_program = token_2022_program,
        extensions::metadata_pointer::authority = spot_symbol,
        extensions::metadata_pointer::metadata_address = mint,
    )]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init,
        payer = admin,
        seeds = [RESERVE_SEED, &args.symbol],
        bump,
        token::mint = usdc_mint,
        token::authority = spot_symbol,
        token::token_program = usdc_token_program,
    )]
    pub reserve: Box<InterfaceAccount<'info, TokenAccount>>,
    pub usdc_mint: Box<InterfaceAccount<'info, Mint>>,
    pub usdc_token_program: Interface<'info, TokenInterface>,
    pub token_2022_program: Program<'info, Token2022>,
    pub system_program: Program<'info, System>,
}

pub fn handle_init_symbol(ctx: Context<InitSymbol>, args: InitSymbolArgs) -> Result<()> {
    let a = &ctx.accounts;
    let sym = symbol_str(&args.symbol);
    require!(
        !sym.is_empty() && sym.len() <= SYMBOL_LEN - 1 && sym.bytes().all(|b| b.is_ascii_graphic()),
        SpotError::BadSymbol
    );
    require!(a.sim_market.symbol == args.symbol, SpotError::BadSymbol);
    require!(
        a.sim_market.price_source == PriceSource::Relay,
        SpotError::NoPrice
    );
    require!(
        args.name.len() <= 64 && args.uri.len() <= 200 && args.max_outstanding_usd > 0,
        SpotError::BadParams
    );

    let ticker = format!("{sym}x");
    let bump = ctx.bumps.spot_symbol;
    let seeds: &[&[u8]] = &[SYMBOL_SEED, &args.symbol, &[bump]];

    // Token-2022 reallocs the mint for the metadata TLV but doesn't fund it: top up first.
    // TLV header 4 + update_authority 32 + mint 32 + 3 × (len 4 + bytes) + empty vec 4.
    let extra = 4 + 32 + 32 + 12 + 4 + args.name.len() + ticker.len() + args.uri.len();
    let mint_ai = a.mint.to_account_info();
    let mut new_len = mint_ai.data_len() + extra;
    // Token-2022 pads an account that would be exactly Multisig::LEN (355) by 2 bytes,
    // so it can't be mistaken for a multisig.
    if new_len == MULTISIG_LEN {
        new_len += 2;
    }
    let need = Rent::get()?
        .minimum_balance(new_len)
        .saturating_sub(mint_ai.lamports());
    if need > 0 {
        system_program::transfer(
            CpiContext::new(
                a.system_program.key(),
                system_program::Transfer {
                    from: a.admin.to_account_info(),
                    to: mint_ai.clone(),
                },
            ),
            need,
        )?;
    }
    token_metadata_initialize(
        CpiContext::new_with_signer(
            a.token_2022_program.key(),
            TokenMetadataInitialize {
                program_id: a.token_2022_program.to_account_info(),
                metadata: mint_ai.clone(),
                update_authority: a.spot_symbol.to_account_info(),
                mint_authority: a.spot_symbol.to_account_info(),
                mint: mint_ai,
            },
            &[seeds],
        ),
        args.name.clone(),
        ticker,
        args.uri.clone(),
    )?;

    let s = &mut ctx.accounts.spot_symbol;
    s.symbol = args.symbol;
    s.sim_market = ctx.accounts.sim_market.key();
    s.mint = ctx.accounts.mint.key();
    s.reserve = ctx.accounts.reserve.key();
    s.max_outstanding_usd = args.max_outstanding_usd;
    s.outstanding = 0;
    s.usdc_in = 0;
    s.usdc_out = 0;
    s.spread_earned = 0;
    s.active = true;
    s.bump = bump;
    s.mint_bump = ctx.bumps.mint;
    s.reserve_bump = ctx.bumps.reserve;
    Ok(())
}

#[derive(Accounts)]
pub struct SetSymbol<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ SpotError::NotAdmin)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [SYMBOL_SEED, &spot_symbol.symbol], bump = spot_symbol.bump)]
    pub spot_symbol: Account<'info, SpotSymbol>,
}

pub fn handle_set_symbol(
    ctx: Context<SetSymbol>,
    max_outstanding_usd: u64,
    active: bool,
) -> Result<()> {
    require!(max_outstanding_usd > 0, SpotError::BadParams);
    let s = &mut ctx.accounts.spot_symbol;
    s.max_outstanding_usd = max_outstanding_usd;
    s.active = active;
    Ok(())
}

// ------------------------------------------------------------------ reserve

#[derive(Accounts)]
pub struct Reserve<'info> {
    pub signer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = usdc_mint)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [SYMBOL_SEED, &spot_symbol.symbol], bump = spot_symbol.bump, has_one = reserve, has_one = sim_market)]
    pub spot_symbol: Box<Account<'info, SpotSymbol>>,
    pub sim_market: Box<Account<'info, SimMarket>>,
    #[account(mut)]
    pub reserve: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = usdc_mint)]
    pub other: Box<InterfaceAccount<'info, TokenAccount>>,
    pub usdc_mint: Box<InterfaceAccount<'info, Mint>>,
    pub usdc_token_program: Interface<'info, TokenInterface>,
}

/// Anyone. Tops up a symbol's reserve from `other` (signer's account).
pub fn handle_fund_reserve(ctx: Context<Reserve>, amount: u64) -> Result<()> {
    require!(amount > 0, SpotError::ZeroAmount);
    let a = &ctx.accounts;
    token_interface::transfer_checked(
        CpiContext::new(
            a.usdc_token_program.key(),
            TransferChecked {
                from: a.other.to_account_info(),
                mint: a.usdc_mint.to_account_info(),
                to: a.reserve.to_account_info(),
                authority: a.signer.to_account_info(),
            },
        ),
        amount,
        a.usdc_mint.decimals,
    )
}

/// Admin. Takes surplus out of a reserve; refused if it would leave the reserve under
/// tokens outstanding × mark (I4).
pub fn handle_withdraw_reserve(ctx: Context<Reserve>, amount: u64) -> Result<()> {
    require!(amount > 0, SpotError::ZeroAmount);
    let a = &ctx.accounts;
    require_keys_eq!(a.signer.key(), a.config.admin, SpotError::NotAdmin);
    let px = load_mark(&a.config, &a.sim_market, Clock::get()?.unix_timestamp)?;
    let liability = value_at_mark(a.spot_symbol.outstanding, px).ok_or(SpotError::Overflow)?;
    let left = a
        .reserve
        .amount
        .checked_sub(amount)
        .ok_or(SpotError::UnderBacked)?;
    require!(left >= liability, SpotError::UnderBacked);
    let s = &a.spot_symbol;
    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            a.usdc_token_program.key(),
            TransferChecked {
                from: a.reserve.to_account_info(),
                mint: a.usdc_mint.to_account_info(),
                to: a.other.to_account_info(),
                authority: s.to_account_info(),
            },
            &[&[SYMBOL_SEED, &s.symbol, &[s.bump]]],
        ),
        amount,
        a.usdc_mint.decimals,
    )
}
