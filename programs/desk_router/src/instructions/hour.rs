//! v2: Hourly Up/Down positions and refunded trades (PRD v2 §3, §5.2).

use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{self, Mint, Token, TokenAccount, TransferChecked},
};
use desk_perp_sim::{
    math,
    state::{SimMarket, SimPosition},
    Side,
};

use crate::{error::RouterError, pm, state::*};

// ------------------------------------------------------------------ events

#[event]
pub struct HourBookCreated {
    pub hour_book: Pubkey,
    pub symbol: [u8; SYMBOL_LEN],
    pub hour_start: i64,
    pub end_ts: i64,
    pub open_e8: u64,
    pub updown_market: Pubkey,
    pub session_flags: u8,
}

#[event]
pub struct TouchMarketSet {
    pub hour_book: Pubkey,
    pub dir: TouchDir,
    pub market: Pubkey,
    pub level_e8: u64,
}

#[event]
pub struct HourTaken {
    pub position: Pubkey,
    pub user: Pubkey,
    pub hour_book: Pubkey,
    pub side: Side,
    pub amount: u64,
    pub debit: u64,
    pub tokens: u64,
}

#[event]
pub struct HourPaid {
    pub position: Pubkey,
    pub user: Pubkey,
    pub won: bool,
    pub payout: u64,
}

#[event]
pub struct RefundedTradeOpened {
    pub trade: Pubkey,
    pub hour_book: Pubkey,
    pub side: Side,
    pub level_e8: u64,
    pub liq_price_e8: u64,
}

// ------------------------------------------------------------------ hour config (admin)

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct HourConfigArgs {
    pub hourly_cutoff_s: u32,
    pub refund_cutoff_s: u32,
    pub refund_close_lead_s: u32,
    pub max_hour_amount: u64,
}

#[derive(Accounts)]
pub struct SetHourConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ RouterError::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        init_if_needed, payer = admin, space = 8 + HourConfig::INIT_SPACE,
        seeds = [HOUR_CONFIG_SEED], bump,
    )]
    pub hour_config: Box<Account<'info, HourConfig>>,
    pub system_program: Program<'info, System>,
}

pub fn handle_set_hour_config(ctx: Context<SetHourConfig>, args: HourConfigArgs) -> Result<()> {
    require!(args.max_hour_amount > 0, RouterError::HourAmountCap);
    // The refund cutoff must leave the keeper its close lead.
    require!(args.refund_cutoff_s > args.refund_close_lead_s, RouterError::RefundWindow);
    let h = &mut ctx.accounts.hour_config;
    h.hourly_cutoff_s = args.hourly_cutoff_s;
    h.refund_cutoff_s = args.refund_cutoff_s;
    h.refund_close_lead_s = args.refund_close_lead_s;
    h.max_hour_amount = args.max_hour_amount;
    h.bump = ctx.bumps.hour_config;
    Ok(())
}

// ------------------------------------------------------------------ hour books (market creator)

/// The pm-AMM market is ours, in our mint, live, and ends at `end_ts`.
fn check_our_market(ai: &AccountInfo, cfg: &Config, end_ts: i64, now: i64) -> Result<pm::PmMarket> {
    let m = pm::PmMarket::load(ai, &cfg.pm_program).ok_or(RouterError::BadProtectionMarket)?;
    require!(m.authority == cfg.market_creator && m.collateral_mint == cfg.mint, RouterError::BadProtectionMarket);
    require!(!m.resolved && m.end_ts == end_ts && end_ts > now, RouterError::BadHour);
    Ok(m)
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitHourBookArgs {
    pub symbol: [u8; SYMBOL_LEN],
    pub hour_start: i64,
    pub end_ts: i64,
    pub session_flags: u8,
}

#[derive(Accounts)]
#[instruction(args: InitHourBookArgs)]
pub struct InitHourBook<'info> {
    #[account(mut, address = config.market_creator @ RouterError::NotMarketCreator)]
    pub market_creator: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        init, payer = market_creator, space = 8 + HourBook::INIT_SPACE,
        seeds = [HOUR_SEED, &args.symbol, &args.hour_start.to_le_bytes()], bump,
    )]
    pub hour_book: Box<Account<'info, HourBook>>,
    #[account(owner = config.sim_program @ RouterError::WrongProgram)]
    pub sim_market: Box<Account<'info, SimMarket>>,
    /// CHECK: parsed and checked in the handler. The system program here means "no Up/Down
    /// market": a refund-only window (PRD V8).
    pub updown_market: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub fn handle_init_hour_book(mut ctx: Context<InitHourBook>, args: InitHourBookArgs) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = &mut ctx.accounts;
    let len = args.end_ts.checked_sub(args.hour_start).ok_or(RouterError::Overflow)?;
    require!((MIN_HOUR_LEN_S..=MAX_HOUR_LEN_S).contains(&len), RouterError::BadHour);
    // Created at its start (the tick runs every minute), never ahead of time or late.
    require!(now >= args.hour_start - 120 && now < args.end_ts, RouterError::BadHour);
    require!(a.sim_market.symbol == args.symbol && a.sim_market.active, RouterError::BadSimMarket);
    let updown = if a.updown_market.key() == anchor_lang::system_program::ID {
        Pubkey::default()
    } else {
        check_our_market(&a.updown_market, &a.config, args.end_ts, now)?;
        a.updown_market.key()
    };

    // The open price is the sim's price right now: the relay post earlier in this
    // transaction (or the devnet override in test mode).
    let s = &a.sim_market;
    let (open_e8, open_ts) = if s.override_price_e8 > 0 { (s.override_price_e8, now) } else { (s.relay_price_e8, s.relay_publish_ts) };
    require!(open_e8 > 0, RouterError::NoPrice);

    let b = &mut a.hour_book;
    b.symbol = args.symbol;
    b.hour_start = args.hour_start;
    b.end_ts = args.end_ts;
    b.sim_market = a.sim_market.key();
    b.open_e8 = open_e8;
    b.open_publish_ts = open_ts;
    b.updown_market = updown;
    b.down_level_e8 = 0;
    b.up_level_e8 = 0;
    b.touch_down_market = Pubkey::default();
    b.touch_up_market = Pubkey::default();
    b.session_flags = args.session_flags;
    b.bump = ctx.bumps.hour_book;
    emit!(HourBookCreated {
        hour_book: b.key(),
        symbol: b.symbol,
        hour_start: b.hour_start,
        end_ts: b.end_ts,
        open_e8,
        updown_market: b.updown_market,
        session_flags: b.session_flags,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct SetTouchMarket<'info> {
    #[account(address = config.market_creator @ RouterError::NotMarketCreator)]
    pub market_creator: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub hour_book: Box<Account<'info, HourBook>>,
    /// CHECK: parsed and checked in the handler.
    pub touch_market: UncheckedAccount<'info>,
}

pub fn handle_set_touch_market(mut ctx: Context<SetTouchMarket>, dir: TouchDir, level_e8: u64) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = &mut ctx.accounts;
    let b = &mut a.hour_book;
    check_our_market(&a.touch_market, &a.config, b.end_ts, now)?;
    let market = a.touch_market.key();
    require!(market != b.updown_market, RouterError::BadProtectionMarket);
    match dir {
        TouchDir::Down => {
            require!(b.touch_down_market == Pubkey::default(), RouterError::TouchAlreadySet);
            require!(level_e8 > 0 && level_e8 < b.open_e8, RouterError::BadLevel);
            require!(market != b.touch_up_market, RouterError::BadProtectionMarket);
            b.touch_down_market = market;
            b.down_level_e8 = level_e8;
        }
        TouchDir::Up => {
            require!(b.touch_up_market == Pubkey::default(), RouterError::TouchAlreadySet);
            require!(level_e8 > b.open_e8, RouterError::BadLevel);
            require!(market != b.touch_down_market, RouterError::BadProtectionMarket);
            b.touch_up_market = market;
            b.up_level_e8 = level_e8;
        }
    }
    emit!(TouchMarketSet { hour_book: b.key(), dir, market, level_e8 });
    Ok(())
}

// ------------------------------------------------------------------ Hourly positions

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct TakeHourArgs {
    pub nonce: u64,
    pub side: Side,
    pub amount: u64,
    pub min_out: u64,
}

#[derive(Accounts)]
#[instruction(args: TakeHourArgs)]
pub struct TakeHour<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [HOUR_CONFIG_SEED], bump = hour_config.bump)]
    pub hour_config: Box<Account<'info, HourConfig>>,
    pub hour_book: Box<Account<'info, HourBook>>,
    #[account(
        init, payer = user, space = 8 + HourPosition::INIT_SPACE,
        seeds = [HOUR_POSITION_SEED, user.key().as_ref(), hour_book.key().as_ref(), &args.nonce.to_le_bytes()], bump,
    )]
    pub position: Box<Account<'info, HourPosition>>,
    #[account(mut, token::mint = mint, token::authority = user)]
    pub user_usdc: Box<Account<'info, TokenAccount>>,
    #[account(address = config.mint)]
    pub mint: Box<Account<'info, Mint>>,
    /// CHECK: pinned in Config.
    #[account(address = config.pm_program @ RouterError::WrongProgram)]
    pub pm_program: UncheckedAccount<'info>,
    /// CHECK: the hour's Up/Down market; parsed in the handler.
    #[account(mut, address = hour_book.updown_market @ RouterError::AccountMismatch)]
    pub pm_market: UncheckedAccount<'info>,
    #[account(mut)]
    pub yes_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub no_mint: Box<Account<'info, Mint>>,
    /// CHECK: equals the market's vault (checked in the handler and by pm-AMM).
    #[account(mut)]
    pub pm_vault: UncheckedAccount<'info>,
    #[account(init, payer = user, associated_token::mint = mint, associated_token::authority = position)]
    pub escrow_usdc: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = user, associated_token::mint = yes_mint, associated_token::authority = position)]
    pub escrow_yes: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = user, associated_token::mint = no_mint, associated_token::authority = position)]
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

pub fn handle_take_hour(mut ctx: Context<TakeHour>, args: TakeHourArgs) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = &mut ctx.accounts;
    require!(!a.config.paused, RouterError::Paused);
    require!(args.amount > 0 && args.amount <= a.hour_config.max_hour_amount, RouterError::HourAmountCap);
    let cutoff = a.hour_book.end_ts.checked_sub(a.hour_config.hourly_cutoff_s as i64).ok_or(RouterError::Overflow)?;
    require!(now < cutoff, RouterError::HourCutoff);

    let m = pm::PmMarket::load(&a.pm_market, &a.config.pm_program).ok_or(RouterError::BadProtectionMarket)?;
    require!(
        m.yes_mint == a.yes_mint.key() && m.no_mint == a.no_mint.key() && m.vault == a.pm_vault.key(),
        RouterError::AccountMismatch
    );
    require!(!m.resolved && m.end_ts > now, RouterError::ProtectionClosed);

    let before = a.user_usdc.amount;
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
        args.amount,
        a.mint.decimals,
    )?;

    let user_key = a.user.key();
    let book_key = a.hour_book.key();
    let nonce_b = args.nonce.to_le_bytes();
    let bump = [ctx.bumps.position];
    let seeds: &[&[u8]] = &[HOUR_POSITION_SEED, user_key.as_ref(), book_key.as_ref(), &nonce_b, &bump];
    let direction = match args.side {
        Side::Up => pm::USDC_TO_YES,
        Side::Down => pm::USDC_TO_NO,
    };
    pm::buy(
        &pm::PmAccounts {
            program: &a.pm_program.to_account_info(),
            signer: &a.position.to_account_info(),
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
        direction,
        args.amount,
        args.min_out,
        seeds,
    )?;

    // I1: what actually left the wallet.
    a.user_usdc.reload()?;
    a.escrow_yes.reload()?;
    a.escrow_no.reload()?;
    let debit = before.checked_sub(a.user_usdc.amount).ok_or(RouterError::Overflow)?;
    require!(debit <= args.amount, RouterError::DebitExceedsAmount);
    let tokens = match args.side {
        Side::Up => a.escrow_yes.amount,
        Side::Down => a.escrow_no.amount,
    };

    let p = &mut a.position;
    p.user = user_key;
    p.hour_book = book_key;
    p.nonce = args.nonce;
    p.side = args.side;
    p.amount = args.amount;
    p.tokens = tokens;
    p.debit = debit;
    p.payout = 0;
    p.state = HourPositionState::Open;
    p.opened_at = now;
    p.settled_at = 0;
    p.bump = ctx.bumps.position;
    emit!(HourTaken { position: p.key(), user: user_key, hour_book: book_key, side: args.side, amount: args.amount, debit, tokens });
    Ok(())
}

#[derive(Accounts)]
pub struct ClaimHour<'info> {
    /// Anyone (the claimer worker). Pays nothing but the tx fee.
    pub caller: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    pub hour_book: Box<Account<'info, HourBook>>,
    #[account(mut, has_one = user @ RouterError::AccountMismatch, has_one = hour_book @ RouterError::AccountMismatch)]
    pub position: Box<Account<'info, HourPosition>>,
    /// CHECK: equals position.user; receives the escrow rent.
    #[account(mut)]
    pub user: UncheckedAccount<'info>,
    #[account(mut, token::mint = mint, token::authority = user)]
    pub user_usdc: Box<Account<'info, TokenAccount>>,
    #[account(address = config.mint)]
    pub mint: Box<Account<'info, Mint>>,
    /// CHECK: pinned in Config.
    #[account(address = config.pm_program @ RouterError::WrongProgram)]
    pub pm_program: UncheckedAccount<'info>,
    /// CHECK: the hour's Up/Down market; parsed in the handler.
    #[account(address = hour_book.updown_market @ RouterError::AccountMismatch)]
    pub pm_market: UncheckedAccount<'info>,
    #[account(mut)]
    pub yes_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub no_mint: Box<Account<'info, Mint>>,
    /// CHECK: equals the market's vault (checked in the handler and by pm-AMM).
    #[account(mut)]
    pub pm_vault: UncheckedAccount<'info>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = position)]
    pub escrow_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, associated_token::mint = yes_mint, associated_token::authority = position)]
    pub escrow_yes: Box<Account<'info, TokenAccount>>,
    #[account(mut, associated_token::mint = no_mint, associated_token::authority = position)]
    pub escrow_no: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

pub fn handle_claim_hour(mut ctx: Context<ClaimHour>) -> Result<()> {
    let a = &mut ctx.accounts;
    require!(a.position.state == HourPositionState::Open, RouterError::AlreadyPaid);
    let m = pm::PmMarket::load(&a.pm_market, &a.config.pm_program).ok_or(RouterError::BadProtectionMarket)?;
    require!(
        m.yes_mint == a.yes_mint.key() && m.no_mint == a.no_mint.key() && m.vault == a.pm_vault.key(),
        RouterError::AccountMismatch
    );
    require!(m.resolved, RouterError::NotResolved);
    let p = &a.position;
    let won = matches!((p.side, m.winning_side), (Side::Up, 1) | (Side::Down, 2));

    let nonce_b = p.nonce.to_le_bytes();
    let bump = [p.bump];
    let seeds: &[&[u8]] = &[HOUR_POSITION_SEED, p.user.as_ref(), p.hour_book.as_ref(), &nonce_b, &bump];
    let pos_ai = a.position.to_account_info();
    let winning = match p.side {
        Side::Up => a.escrow_yes.amount,
        Side::Down => a.escrow_no.amount,
    };
    if won && winning > 0 {
        pm::claim(
            &pm::PmAccounts {
                program: &a.pm_program.to_account_info(),
                signer: &pos_ai,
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
            winning,
            seeds,
        )?;
    }
    let payout = super::escrow::pay_out_and_close(
        &super::escrow::Escrow {
            owner: &pos_ai,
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

    let p = &mut a.position;
    p.payout = payout;
    p.state = HourPositionState::Paid;
    p.settled_at = Clock::get()?.unix_timestamp;
    emit!(HourPaid { position: p.key(), user: p.user, won, payout });
    Ok(())
}

// ------------------------------------------------------------------ refunded trades

/// The refund-level check (I2), with the sim's own math and rounding: one price unit beyond
/// the level, the position must not be liquidatable. Liquidation is monotone in price, so
/// every price that liquidates it is at or beyond the level, i.e. a touch.
pub fn liquidation_clears_level(side: Side, margin: u64, notional: u64, mm_bps: u16, entry_e8: u64, level_e8: u64) -> Result<bool> {
    let probe = match side {
        Side::Up => {
            if entry_e8 <= level_e8 {
                return Ok(false);
            }
            level_e8.checked_add(1).ok_or(RouterError::Overflow)?
        }
        Side::Down => {
            if entry_e8 >= level_e8 || level_e8 == 0 {
                return Ok(false);
            }
            level_e8 - 1
        }
    };
    let pnl = math::pnl(side.into(), notional, entry_e8, probe).ok_or(RouterError::Overflow)?;
    Ok(!math::is_liquidatable(margin, notional, mm_bps as u64, pnl))
}

#[derive(Accounts)]
pub struct RegisterRefundedTrade<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(seeds = [HOUR_CONFIG_SEED], bump = hour_config.bump)]
    pub hour_config: Box<Account<'info, HourConfig>>,
    pub hour_book: Box<Account<'info, HourBook>>,
    #[account(has_one = user @ RouterError::AccountMismatch)]
    pub trade: Box<Account<'info, EventTrade>>,
    #[account(address = trade.sim_market @ RouterError::AccountMismatch)]
    pub sim_market: Box<Account<'info, SimMarket>>,
    #[account(address = trade.perp_position @ RouterError::AccountMismatch)]
    pub sim_position: Box<Account<'info, SimPosition>>,
    #[account(
        init, payer = user, space = 8 + RefundLink::INIT_SPACE,
        seeds = [REFUND_SEED, trade.key().as_ref()], bump,
    )]
    pub link: Box<Account<'info, RefundLink>>,
    pub system_program: Program<'info, System>,
}

/// Runs right after `open_event_trade` in the same transaction. Any failure reverts the open.
pub fn handle_register_refunded_trade(mut ctx: Context<RegisterRefundedTrade>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = &mut ctx.accounts;
    let (t, b, h) = (&a.trade, &a.hour_book, &a.hour_config);
    require!(t.state == TradeState::Open && t.opened_at == now, RouterError::NotJustOpened);
    require!(b.sim_market == t.sim_market, RouterError::BadSimMarket);

    let (market, level) = match t.side {
        Side::Up => (b.touch_down_market, b.down_level_e8),
        Side::Down => (b.touch_up_market, b.up_level_e8),
    };
    require!(market != Pubkey::default() && t.pm_market == market, RouterError::NotTouchMarket);

    let refund_cutoff = b.end_ts.checked_sub(h.refund_cutoff_s as i64).ok_or(RouterError::Overflow)?;
    require!(now < refund_cutoff, RouterError::HourCutoff);
    let close_by = b.end_ts.checked_sub(h.refund_close_lead_s as i64).ok_or(RouterError::Overflow)?;
    require!(t.window_close > now && t.window_close <= close_by, RouterError::RefundWindow);

    let pos = &a.sim_position;
    require!(
        liquidation_clears_level(t.side, pos.margin, pos.notional, a.sim_market.mm_bps, pos.entry_price_e8, level)?,
        RouterError::LiquidationInsideLevel
    );
    let liq = math::liq_price(t.side.into(), pos.margin, pos.notional, a.sim_market.mm_bps as u64, pos.entry_price_e8).unwrap_or(0);

    let l = &mut a.link;
    l.trade = t.key();
    l.hour_book = b.key();
    l.level_e8 = level;
    l.liq_price_e8 = liq;
    l.bump = ctx.bumps.link;
    emit!(RefundedTradeOpened { trade: t.key(), hour_book: b.key(), side: t.side, level_e8: level, liq_price_e8: liq });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    const E: u64 = 100_00000000;
    const USDC: u64 = 1_000_000;

    /// Mirrors the sim's open: notional = margin × leverage.
    fn n(margin: u64, lev_bps: u64) -> u64 {
        math::notional(margin, lev_bps).unwrap()
    }

    /// $10 at 10x, mm 2.5%: textbook liquidation after a 7.5% move ($92.50 / $107.50). I2 needs
    /// the level between entry and the liquidation price (liq ≤ down_level for a long), so a
    /// liquidation has always touched it first. The sim floors PnL against the trader, so the
    /// real liquidation price sits a hair inside $92.50 / $107.50: a level of exactly the
    /// textbook price must be refused, which a closed-form check would accept.
    #[test]
    fn long_level_check() {
        let (m, no) = (10 * USDC, n(10 * USDC, 100_000));
        assert!(liquidation_clears_level(Side::Up, m, no, 250, E, 93_00000000).unwrap());
        assert!(liquidation_clears_level(Side::Up, m, no, 250, E, 92_50000099).unwrap());
        assert!(!liquidation_clears_level(Side::Up, m, no, 250, E, 92_50000098).unwrap());
        assert!(!liquidation_clears_level(Side::Up, m, no, 250, E, 92_50000000).unwrap());
        assert!(!liquidation_clears_level(Side::Up, m, no, 250, E, 92_00000000).unwrap());
        assert!(!liquidation_clears_level(Side::Up, m, no, 250, E, E).unwrap());
    }

    #[test]
    fn short_level_check() {
        let (m, no) = (10 * USDC, n(10 * USDC, 100_000));
        assert!(liquidation_clears_level(Side::Down, m, no, 250, E, 107_00000000).unwrap());
        assert!(!liquidation_clears_level(Side::Down, m, no, 250, E, 107_50000000).unwrap());
        assert!(!liquidation_clears_level(Side::Down, m, no, 250, E, 108_00000000).unwrap());
        assert!(!liquidation_clears_level(Side::Down, m, no, 250, E, 99_00000000).unwrap());
    }

    /// I2 core, exhaustively over a grid: whenever the check passes, no price strictly
    /// inside the level liquidates the position (scan every price step near the level).
    #[test]
    fn passing_check_means_no_liquidation_inside_level() {
        let mut checked = 0;
        for lev in [20_000u64, 50_000, 100_000, 150_000, 200_000] {
            for mm in [50u16, 250, 333, 500] {
                for margin in [1_000_003u64, 10 * USDC, 77_777_777] {
                    let no = n(margin, lev);
                    for entry in [108_450_000u64, 13_344_000_000, 378_590_000_000] {
                        for lvl_bps in (50..=1_500).step_by(37) {
                            for side in [Side::Up, Side::Down] {
                                let level = match side {
                                    Side::Up => entry - entry * lvl_bps / 10_000,
                                    Side::Down => entry + entry * lvl_bps / 10_000,
                                };
                                if !liquidation_clears_level(side, margin, no, mm, entry, level).unwrap() {
                                    continue;
                                }
                                checked += 1;
                                let step = (entry / 5_000).max(1);
                                let mut p = level;
                                for _ in 0..6_000 {
                                    p = match side {
                                        Side::Up => p + step,
                                        Side::Down => p - step,
                                    };
                                    if (side == Side::Up && p >= entry) || (side == Side::Down && p <= entry) {
                                        break;
                                    }
                                    let pnl = math::pnl(side.into(), no, entry, p).unwrap();
                                    assert!(
                                        !math::is_liquidatable(margin, no, mm as u64, pnl),
                                        "liquidatable inside level: {side:?} lev {lev} mm {mm} m {margin} e {entry} lvl {level} p {p}"
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
        assert!(checked > 1_000, "only {checked} passing cases");
    }
}
