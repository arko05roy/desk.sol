//! S3: the vault backs refunds (PRD-stocks §3.2 "Income 2", §3.3).
//!
//! The vault is the LP of its symbol's touch markets. pm-AMM's `deposit_liquidity` makes the
//! signer pay the LP position's rent, so the LP is a system-owned PDA `["lp", vault]` (kept
//! topped up with SOL by the keeper), not the vault account itself.
//!
//! `pm_lp` makes one whitelisted pm-AMM call as that PDA, and afterwards sweeps every USDC the
//! PDA holds back to the buffer, so nothing a market returns can stay outside the vault:
//!   deposit_liquidity (seed: buffer → LP USDC → market) · withdraw_liquidity · redeem_pair ·
//!   claim_winnings · claim_lp_residuals.
//! `close_seed` (market resolved) books the market's result: returned − seeded ≥ 0 is refund
//! costs earned; < 0 is refunds paid out of the vault.

use anchor_lang::{
    prelude::*,
    solana_program::{
        instruction::{AccountMeta, Instruction},
        program::invoke_signed,
    },
};
use anchor_spl::token_interface::{
    self as ti, Mint, TokenAccount, TokenInterface, TransferChecked,
};

use crate::{error::VaultError, state::*};

/// pm-AMM program (devnet/mainnet id, same as desk_router's).
pub const PM_PROGRAM: Pubkey = pubkey!("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const DEPOSIT: [u8; 8] = [245, 99, 59, 25, 151, 71, 233, 249];
const WITHDRAW: [u8; 8] = [149, 158, 33, 185, 47, 243, 253, 31];
const REDEEM: [u8; 8] = [157, 102, 125, 192, 31, 48, 165, 114];
const CLAIM_WINNINGS: [u8; 8] = [161, 215, 24, 59, 14, 236, 242, 221];
const CLAIM_RESIDUALS: [u8; 8] = [245, 137, 197, 230, 204, 93, 183, 28];
/// pm-AMM Market: discriminator, and `resolved` at byte 312.
const MARKET_DISC: [u8; 8] = [219, 190, 213, 55, 0, 227, 198, 154];

#[derive(Accounts)]
pub struct PmLp<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = keeper @ VaultError::NotKeeper)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [VAULT_SEED, &vault.symbol], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    /// CHECK: system-owned PDA, the pm-AMM LP; signs via seeds.
    #[account(mut, seeds = [LP_SEED, vault.key().as_ref()], bump)]
    pub lp: UncheckedAccount<'info>,
    #[account(
        init_if_needed, payer = keeper, space = 8 + SeedRecord::INIT_SPACE,
        seeds = [SEED_RECORD_SEED, vault.key().as_ref(), market.key().as_ref()], bump,
    )]
    pub record: Box<Account<'info, SeedRecord>>,
    /// CHECK: owner and discriminator checked in the handler.
    pub market: UncheckedAccount<'info>,
    #[account(mut, address = vault.buffer @ VaultError::AccountMismatch)]
    pub buffer: Box<InterfaceAccount<'info, TokenAccount>>,
    /// The LP PDA's USDC account (any account it owns; the ATA in practice).
    #[account(mut, token::mint = usdc_mint, token::authority = lp)]
    pub lp_usdc: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(address = config.usdc_mint @ VaultError::AccountMismatch)]
    pub usdc_mint: Box<InterfaceAccount<'info, Mint>>,
    /// CHECK: address-checked.
    #[account(address = PM_PROGRAM)]
    pub pm_program: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
    // remaining_accounts: the pm-AMM call's accounts, in IDL order (signer = `lp`).
}

/// `data` is the pm-AMM instruction data (discriminator + args).
pub fn handle_pm_lp<'info>(ctx: Context<'info, PmLp<'info>>, data: Vec<u8>) -> Result<()> {
    require!(data.len() >= 8, VaultError::PmCallNotAllowed);
    let disc: [u8; 8] = data[..8].try_into().unwrap();
    require!(
        [DEPOSIT, WITHDRAW, REDEEM, CLAIM_WINNINGS, CLAIM_RESIDUALS].contains(&disc),
        VaultError::PmCallNotAllowed
    );
    let a = &ctx.accounts;
    require!(*a.market.owner == PM_PROGRAM, VaultError::AccountMismatch);
    require!(
        a.market.try_borrow_data()?.get(..8) == Some(&MARKET_DISC[..]),
        VaultError::AccountMismatch
    );
    let rest = ctx.remaining_accounts;
    // Every allowed call: [0] signer (the LP), [1] market.
    require!(
        rest.len() >= 2 && rest[0].key() == a.lp.key() && rest[1].key() == a.market.key(),
        VaultError::AccountMismatch
    );

    let vault_key = a.vault.key();
    let sym = a.vault.symbol;
    let vault_bump = a.vault.bump;
    let lp_bump = ctx.bumps.lp;
    let lp_key = ctx.accounts.lp.key();
    let now = Clock::get()?.unix_timestamp;

    let r = &mut ctx.accounts.record;
    if r.vault == Pubkey::default() {
        r.vault = vault_key;
        r.market = ctx.accounts.market.key();
        r.opened_at = now;
        r.bump = ctx.bumps.record;
    }

    // Seed: buffer → the LP's USDC account, then pm-AMM pulls it in.
    if disc == DEPOSIT {
        require!(data.len() >= 16, VaultError::PmCallNotAllowed);
        let amount = u64::from_le_bytes(data[8..16].try_into().unwrap());
        require!(
            amount > 0 && amount <= ctx.accounts.buffer.amount,
            VaultError::BufferShort
        );
        let seeds: &[&[u8]] = &[VAULT_SEED, &sym, &[vault_bump]];
        ti::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.buffer.to_account_info(),
                    mint: ctx.accounts.usdc_mint.to_account_info(),
                    to: ctx.accounts.lp_usdc.to_account_info(),
                    authority: ctx.accounts.vault.to_account_info(),
                },
                &[seeds],
            ),
            amount,
            ctx.accounts.usdc_mint.decimals,
        )?;
        let r = &mut ctx.accounts.record;
        r.seeded = r.seeded.checked_add(amount).ok_or(VaultError::Overflow)?;
        let v = &mut ctx.accounts.vault;
        v.seeded_out = v
            .seeded_out
            .checked_add(amount)
            .ok_or(VaultError::Overflow)?;
    }

    let ix = Instruction {
        program_id: PM_PROGRAM,
        accounts: rest
            .iter()
            .map(|ai| AccountMeta {
                pubkey: ai.key(),
                is_signer: ai.is_signer || ai.key() == lp_key,
                is_writable: ai.is_writable,
            })
            .collect(),
        data,
    };
    let mut infos: Vec<AccountInfo> = rest.to_vec();
    infos.push(ctx.accounts.pm_program.to_account_info());
    invoke_signed(&ix, &infos, &[&[LP_SEED, vault_key.as_ref(), &[lp_bump]]])?;

    // Sweep: whatever USDC the LP holds goes back to the buffer.
    ctx.accounts.lp_usdc.reload()?;
    let back = ctx.accounts.lp_usdc.amount;
    if back > 0 {
        ti::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.lp_usdc.to_account_info(),
                    mint: ctx.accounts.usdc_mint.to_account_info(),
                    to: ctx.accounts.buffer.to_account_info(),
                    authority: ctx.accounts.lp.to_account_info(),
                },
                &[&[LP_SEED, vault_key.as_ref(), &[lp_bump]]],
            ),
            back,
            ctx.accounts.usdc_mint.decimals,
        )?;
        let r = &mut ctx.accounts.record;
        let open = r.seeded.saturating_sub(r.returned);
        r.returned = r.returned.checked_add(back).ok_or(VaultError::Overflow)?;
        let v = &mut ctx.accounts.vault;
        v.seeded_out = v.seeded_out.saturating_sub(back.min(open));
    }
    let r = &ctx.accounts.record;
    emit!(SeedMoved {
        vault: vault_key,
        market: r.market,
        call: disc,
        seeded: r.seeded,
        returned: r.returned
    });
    Ok(())
}

#[derive(Accounts)]
pub struct CloseSeed<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = keeper @ VaultError::NotKeeper)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [VAULT_SEED, &vault.symbol], bump = vault.bump)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(
        mut, close = keeper, has_one = vault @ VaultError::AccountMismatch, has_one = market @ VaultError::AccountMismatch,
        seeds = [SEED_RECORD_SEED, vault.key().as_ref(), market.key().as_ref()], bump = record.bump,
    )]
    pub record: Box<Account<'info, SeedRecord>>,
    /// CHECK: owner, discriminator and `resolved` checked in the handler.
    pub market: UncheckedAccount<'info>,
}

/// After the market resolved and everything was claimed: book the result and close the record.
pub fn handle_close_seed(ctx: Context<CloseSeed>) -> Result<()> {
    let m = &ctx.accounts.market;
    require!(*m.owner == PM_PROGRAM, VaultError::AccountMismatch);
    {
        let d = m.try_borrow_data()?;
        require!(
            d.len() >= 314 && d[..8] == MARKET_DISC,
            VaultError::AccountMismatch
        );
        require!(d[312] != 0, VaultError::NotResolved);
    }
    let r = &ctx.accounts.record;
    let (seeded, returned) = (r.seeded, r.returned);
    let v = &mut ctx.accounts.vault;
    v.seeded_out = v.seeded_out.saturating_sub(seeded.saturating_sub(returned));
    if returned >= seeded {
        v.refund_fees_total = v
            .refund_fees_total
            .checked_add(returned - seeded)
            .ok_or(VaultError::Overflow)?;
    } else {
        v.refunds_paid_total = v
            .refunds_paid_total
            .checked_add(seeded - returned)
            .ok_or(VaultError::Overflow)?;
    }
    emit!(SeedClosed {
        vault: v.key(),
        market: m.key(),
        seeded,
        returned
    });
    Ok(())
}

#[derive(Accounts)]
pub struct MigrateVault<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ VaultError::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
    /// CHECK: a v1 vault (owner + size checked); grown in place.
    #[account(mut, owner = crate::ID)]
    pub vault: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

/// Grows a pre-S3 vault to the current layout; the new `seeded_out` starts at 0.
pub fn handle_migrate_vault(ctx: Context<MigrateVault>) -> Result<()> {
    let ai = ctx.accounts.vault.to_account_info();
    require!(ai.data_len() == VAULT_V1_LEN, VaultError::AlreadyMigrated);
    require!(
        ai.try_borrow_data()?[..8] == *Vault::DISCRIMINATOR,
        VaultError::AccountMismatch
    );
    let new_len = 8 + Vault::INIT_SPACE;
    let need = Rent::get()?
        .minimum_balance(new_len)
        .saturating_sub(ai.lamports());
    if need > 0 {
        anchor_lang::system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                anchor_lang::system_program::Transfer {
                    from: ctx.accounts.admin.to_account_info(),
                    to: ai.clone(),
                },
            ),
            need,
        )?;
    }
    ai.resize(new_len)?;
    ai.try_borrow_mut_data()?[VAULT_V1_LEN..].fill(0);
    Ok(())
}

#[event]
pub struct SeedMoved {
    pub vault: Pubkey,
    pub market: Pubkey,
    pub call: [u8; 8],
    pub seeded: u64,
    pub returned: u64,
}

#[event]
pub struct SeedClosed {
    pub vault: Pubkey,
    pub market: Pubkey,
    pub seeded: u64,
    pub returned: u64,
}
