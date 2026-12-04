use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{self, Mint, Token, TokenAccount, TransferChecked},
};
use desk_perp_sim::{cpi::accounts as sim_acc, Side};

use super::TradeOpened;
use crate::{error::RouterError, pm, state::*};

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct OpenArgs {
    pub nonce: u64,
    pub moment_id: [u8; MOMENT_ID_LEN],
    pub side: Side,
    pub margin: u64,
    pub leverage_bps: u32,
    pub premium: u64,
    pub min_yes_out: u64,
    pub max_loss: u64,
    pub window_close: i64,
}

#[derive(Accounts)]
#[instruction(args: OpenArgs)]
pub struct OpenEventTrade<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        init, payer = user, space = 8 + EventTrade::INIT_SPACE,
        seeds = [TRADE_SEED, user.key().as_ref(), &args.moment_id, &args.nonce.to_le_bytes()], bump,
    )]
    pub trade: Box<Account<'info, EventTrade>>,
    #[account(mut, token::mint = mint, token::authority = user)]
    pub user_usdc: Box<Account<'info, TokenAccount>>,
    #[account(address = config.mint)]
    pub mint: Box<Account<'info, Mint>>,

    // ---- perp leg (accounts are checked by the sim itself)
    /// CHECK: pinned in Config.
    #[account(address = config.sim_program @ RouterError::WrongProgram)]
    pub sim_program: UncheckedAccount<'info>,
    /// CHECK: sim Config PDA.
    #[account(mut)]
    pub sim_config: UncheckedAccount<'info>,
    /// CHECK: SimMarket.
    #[account(mut)]
    pub sim_market: UncheckedAccount<'info>,
    /// CHECK: created by the sim at `["position", user, nonce]`.
    #[account(mut)]
    pub sim_position: UncheckedAccount<'info>,
    /// CHECK: sim LP vault.
    #[account(mut)]
    pub sim_vault: UncheckedAccount<'info>,
    /// CHECK: price account, if the market is Pyth-priced.
    pub oracle: Option<UncheckedAccount<'info>>,

    // ---- protection leg
    /// CHECK: pinned in Config.
    #[account(address = config.pm_program @ RouterError::WrongProgram)]
    pub pm_program: UncheckedAccount<'info>,
    /// CHECK: parsed and checked in the handler.
    #[account(mut)]
    pub pm_market: UncheckedAccount<'info>,
    #[account(mut)]
    pub yes_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub no_mint: Box<Account<'info, Mint>>,
    /// CHECK: equals the market's vault (checked in the handler and by pm-AMM).
    #[account(mut)]
    pub pm_vault: UncheckedAccount<'info>,
    #[account(init, payer = user, associated_token::mint = mint, associated_token::authority = trade)]
    pub escrow_usdc: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = user, associated_token::mint = yes_mint, associated_token::authority = trade)]
    pub escrow_yes: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = user, associated_token::mint = no_mint, associated_token::authority = trade)]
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

pub fn handle_open(mut ctx: Context<OpenEventTrade>, args: OpenArgs) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = &mut ctx.accounts;
    let cfg = &a.config;

    require!(!cfg.paused, RouterError::Paused);
    require!(args.max_loss > 0 && args.max_loss <= cfg.max_loss_cap, RouterError::MaxLossCap);
    require!(args.margin > 0 && args.premium > 0, RouterError::ZeroAmount);
    // Cheap pre-check; the balance check below is the real cap.
    let floor = args.margin.checked_add(args.premium).ok_or(RouterError::Overflow)?;
    require!(floor <= args.max_loss, RouterError::MaxLossExceeded);

    let m = pm::PmMarket::load(&a.pm_market, &cfg.pm_program).ok_or(RouterError::BadProtectionMarket)?;
    require!(
        m.authority == cfg.market_creator
            && m.collateral_mint == cfg.mint
            && m.yes_mint == a.yes_mint.key()
            && m.no_mint == a.no_mint.key()
            && m.vault == a.pm_vault.key(),
        RouterError::BadProtectionMarket
    );
    require!(!m.resolved && m.end_ts > now, RouterError::ProtectionClosed);
    require!(args.window_close > now && args.window_close <= m.end_ts, RouterError::BadWindow);

    let before = a.user_usdc.amount;
    let trade_key = a.trade.key();
    let user_key = a.user.key();

    // 1. Perp leg: the user owns the position, the trade PDA is its delegate.
    desk_perp_sim::cpi::open_isolated(
        CpiContext::new(
            a.sim_program.key(),
            sim_acc::OpenIsolated {
                payer: a.user.to_account_info(),
                owner: a.user.to_account_info(),
                config: a.sim_config.to_account_info(),
                market: a.sim_market.to_account_info(),
                position: a.sim_position.to_account_info(),
                owner_token: a.user_usdc.to_account_info(),
                vault: a.sim_vault.to_account_info(),
                mint: a.mint.to_account_info(),
                oracle: a.oracle.as_ref().map(|o| o.to_account_info()),
                token_program: a.token_program.to_account_info(),
                system_program: a.system_program.to_account_info(),
            },
        ),
        args.nonce,
        args.side,
        args.margin,
        args.leverage_bps,
        trade_key,
    )?;

    // 2. Premium into the trade's escrow, then buy YES with it.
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
    let nonce_b = args.nonce.to_le_bytes();
    let bump = [ctx.bumps.trade];
    let seeds: &[&[u8]] = &[TRADE_SEED, user_key.as_ref(), &args.moment_id, &nonce_b, &bump];
    pm::buy_yes(
        &pm::PmAccounts {
            program: &a.pm_program.to_account_info(),
            signer: &a.trade.to_account_info(),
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
        args.premium,
        args.min_yes_out,
        seeds,
    )?;

    // 3. The cap: what actually left the wallet.
    a.user_usdc.reload()?;
    a.escrow_yes.reload()?;
    let debit = before.checked_sub(a.user_usdc.amount).ok_or(RouterError::Overflow)?;
    require!(debit <= args.max_loss, RouterError::MaxLossExceeded);

    let t = &mut a.trade;
    t.user = user_key;
    t.moment_id = args.moment_id;
    t.nonce = args.nonce;
    t.side = args.side;
    t.sim_market = a.sim_market.key();
    t.perp_position = a.sim_position.key();
    t.pm_market = a.pm_market.key();
    t.max_loss = args.max_loss;
    t.margin = args.margin;
    t.leverage_bps = args.leverage_bps;
    t.premium = args.premium;
    t.yes_amount = a.escrow_yes.amount;
    t.debit = debit;
    t.perp_payout = 0;
    t.perp_payout_known = true;
    t.protection_payout = 0;
    t.window_close = args.window_close;
    t.opened_at = now;
    t.settled_at = 0;
    t.state = TradeState::Open;
    t.bump = ctx.bumps.trade;

    emit!(TradeOpened {
        trade: trade_key,
        user: user_key,
        moment_id: args.moment_id,
        side: args.side,
        max_loss: args.max_loss,
        debit,
        margin: args.margin,
        premium: args.premium,
        yes_amount: t.yes_amount,
        window_close: args.window_close,
    });
    Ok(())
}
