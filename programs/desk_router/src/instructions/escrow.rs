//! Paying out a PDA-owned escrow (USDC + YES + NO token accounts), shared by v1
//! `claim_protection` and v2 `claim_hour`.

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Burn, CloseAccount, TokenAccount, TransferChecked};

pub(crate) struct Escrow<'a, 'info> {
    /// The PDA that owns the escrow accounts; signs with `seeds`.
    pub owner: &'a AccountInfo<'info>,
    pub usdc: &'a AccountInfo<'info>,
    pub yes: &'a AccountInfo<'info>,
    pub no: &'a AccountInfo<'info>,
    pub mint: &'a AccountInfo<'info>,
    pub mint_decimals: u8,
    pub yes_mint: &'a AccountInfo<'info>,
    pub no_mint: &'a AccountInfo<'info>,
    pub user_usdc: &'a AccountInfo<'info>,
    /// Receives the escrow rent and any rent pm-AMM sent to the owner PDA.
    pub user: &'a AccountInfo<'info>,
    pub token_program: &'a AccountInfo<'info>,
}

/// pm-AMM's `claim_winnings` burns the claimed tokens and closes the holder's YES/NO
/// accounts itself, so only accounts that still exist are touched.
fn live(ai: &AccountInfo) -> bool {
    ai.lamports() > 0 && ai.owner == &token::ID
}

fn amount(ai: &AccountInfo) -> Result<u64> {
    Ok(TokenAccount::try_deserialize(&mut &ai.try_borrow_data()?[..])?.amount)
}

/// Burns leftover outcome tokens (worthless after resolution), forwards every unit of USDC
/// in the escrow to the user, closes the escrow accounts and hands back extra rent, keeping
/// the owner PDA rent-exempt. Returns the USDC paid.
pub(crate) fn pay_out_and_close(e: &Escrow, seeds: &[&[u8]]) -> Result<u64> {
    let signer_seeds = [seeds];
    let tp = e.token_program.key();

    for (ai, mint) in [(e.yes, e.yes_mint), (e.no, e.no_mint)] {
        if !live(ai) {
            continue;
        }
        let n = amount(ai)?;
        if n > 0 {
            token::burn(
                CpiContext::new_with_signer(
                    tp,
                    Burn { mint: mint.clone(), from: ai.clone(), authority: e.owner.clone() },
                    &signer_seeds,
                ),
                n,
            )?;
        }
    }

    let payout = if live(e.usdc) { amount(e.usdc)? } else { 0 };
    if payout > 0 {
        token::transfer_checked(
            CpiContext::new_with_signer(
                tp,
                TransferChecked { from: e.usdc.clone(), mint: e.mint.clone(), to: e.user_usdc.clone(), authority: e.owner.clone() },
                &signer_seeds,
            ),
            payout,
            e.mint_decimals,
        )?;
    }
    for ai in [e.usdc, e.yes, e.no] {
        if !live(ai) {
            continue;
        }
        token::close_account(CpiContext::new_with_signer(
            tp,
            CloseAccount { account: ai.clone(), destination: e.user.clone(), authority: e.owner.clone() },
            &signer_seeds,
        ))?;
    }

    let keep = Rent::get()?.minimum_balance(e.owner.data_len());
    let extra = e.owner.lamports().saturating_sub(keep);
    if extra > 0 {
        **e.owner.try_borrow_mut_lamports()? -= extra;
        **e.user.try_borrow_mut_lamports()? += extra;
    }
    Ok(payout)
}
