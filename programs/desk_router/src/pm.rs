//! Minimal pm-AMM (Predict, `GV1FMGHR…N16y`) client: account parsing and the two CPIs the
//! router needs. Hand-written from the published IDL (`@pm-amm/sdk@0.2.0`, idl/pm_amm.json)
//! so the router doesn't depend on an unaudited crate.

use anchor_lang::{
    prelude::*,
    solana_program::{instruction::Instruction, program::invoke_signed},
};

const MARKET_DISC: [u8; 8] = [219, 190, 213, 55, 0, 227, 198, 154];
const SWAP_DISC: [u8; 8] = [248, 198, 158, 145, 225, 117, 135, 200];
const CLAIM_DISC: [u8; 8] = [161, 215, 24, 59, 14, 236, 242, 221];
/// `SwapDirection::UsdcToYes` / `UsdcToNo` (IDL enum order).
pub const USDC_TO_YES: u8 = 0;
pub const USDC_TO_NO: u8 = 1;

/// Fields of the pm-AMM `Market` account the router reads. Borsh layout offsets:
/// authority 8, market_id 40, collateral_mint 48, yes_mint 80, no_mint 112, vault 144,
/// start_ts 176, end_ts 184, … resolved 312, winning_side 313 (0 none, 1 YES, 2 NO).
pub struct PmMarket {
    pub authority: Pubkey,
    pub collateral_mint: Pubkey,
    pub yes_mint: Pubkey,
    pub no_mint: Pubkey,
    pub vault: Pubkey,
    pub end_ts: i64,
    pub resolved: bool,
    pub winning_side: u8,
}

fn pk(d: &[u8], at: usize) -> Pubkey {
    Pubkey::new_from_array(d[at..at + 32].try_into().unwrap())
}

impl PmMarket {
    pub fn load(ai: &AccountInfo, pm_program: &Pubkey) -> Option<Self> {
        if ai.owner != pm_program {
            return None;
        }
        let d = ai.try_borrow_data().ok()?;
        if d.len() < 314 || d[..8] != MARKET_DISC {
            return None;
        }
        Some(Self {
            authority: pk(&d, 8),
            collateral_mint: pk(&d, 48),
            yes_mint: pk(&d, 80),
            no_mint: pk(&d, 112),
            vault: pk(&d, 144),
            end_ts: i64::from_le_bytes(d[184..192].try_into().unwrap()),
            resolved: d[312] != 0,
            winning_side: d[313],
        })
    }
}

/// Accounts shared by `swap` and `claim_winnings`, in IDL order where they overlap.
pub struct PmAccounts<'a, 'info> {
    pub program: &'a AccountInfo<'info>,
    /// The token-account owner (the trade PDA). Signs via seeds.
    pub signer: &'a AccountInfo<'info>,
    pub market: &'a AccountInfo<'info>,
    pub collateral_mint: &'a AccountInfo<'info>,
    pub yes_mint: &'a AccountInfo<'info>,
    pub no_mint: &'a AccountInfo<'info>,
    pub vault: &'a AccountInfo<'info>,
    pub user_collateral: &'a AccountInfo<'info>,
    pub user_yes: &'a AccountInfo<'info>,
    pub user_no: &'a AccountInfo<'info>,
    pub token_program: &'a AccountInfo<'info>,
}

/// `swap(UsdcToYes, amount_in, min_output)`.
pub fn buy_yes<'info>(
    a: &PmAccounts<'_, 'info>,
    dao_usdc: &AccountInfo<'info>,
    creator_usdc: &AccountInfo<'info>,
    amount_in: u64,
    min_output: u64,
    seeds: &[&[u8]],
) -> Result<()> {
    buy(a, dao_usdc, creator_usdc, USDC_TO_YES, amount_in, min_output, seeds)
}

/// `swap(direction, amount_in, min_output)` for `USDC_TO_YES` or `USDC_TO_NO`.
pub fn buy<'info>(
    a: &PmAccounts<'_, 'info>,
    dao_usdc: &AccountInfo<'info>,
    creator_usdc: &AccountInfo<'info>,
    direction: u8,
    amount_in: u64,
    min_output: u64,
    seeds: &[&[u8]],
) -> Result<()> {
    require!(direction == USDC_TO_YES || direction == USDC_TO_NO, crate::error::RouterError::BadProtectionMarket);
    let mut data = SWAP_DISC.to_vec();
    data.push(direction);
    data.extend_from_slice(&amount_in.to_le_bytes());
    data.extend_from_slice(&min_output.to_le_bytes());
    let metas = vec![
        AccountMeta::new(a.signer.key(), true),
        AccountMeta::new(a.market.key(), false),
        AccountMeta::new_readonly(a.collateral_mint.key(), false),
        AccountMeta::new(a.yes_mint.key(), false),
        AccountMeta::new(a.no_mint.key(), false),
        AccountMeta::new(a.vault.key(), false),
        AccountMeta::new(a.user_collateral.key(), false),
        AccountMeta::new(a.user_yes.key(), false),
        AccountMeta::new(a.user_no.key(), false),
        AccountMeta::new(dao_usdc.key(), false),
        AccountMeta::new(creator_usdc.key(), false),
        AccountMeta::new_readonly(a.token_program.key(), false),
    ];
    let infos = [
        a.signer.clone(),
        a.market.clone(),
        a.collateral_mint.clone(),
        a.yes_mint.clone(),
        a.no_mint.clone(),
        a.vault.clone(),
        a.user_collateral.clone(),
        a.user_yes.clone(),
        a.user_no.clone(),
        dao_usdc.clone(),
        creator_usdc.clone(),
        a.token_program.clone(),
        a.program.clone(),
    ];
    invoke_signed(&Instruction { program_id: a.program.key(), accounts: metas, data }, &infos, &[seeds])?;
    Ok(())
}

/// `claim_winnings(amount)`.
pub fn claim<'info>(a: &PmAccounts<'_, 'info>, amount: u64, seeds: &[&[u8]]) -> Result<()> {
    let mut data = CLAIM_DISC.to_vec();
    data.extend_from_slice(&amount.to_le_bytes());
    let metas = vec![
        AccountMeta::new(a.signer.key(), true),
        AccountMeta::new_readonly(a.market.key(), false),
        AccountMeta::new_readonly(a.collateral_mint.key(), false),
        AccountMeta::new(a.yes_mint.key(), false),
        AccountMeta::new(a.no_mint.key(), false),
        AccountMeta::new(a.vault.key(), false),
        AccountMeta::new(a.user_yes.key(), false),
        AccountMeta::new(a.user_no.key(), false),
        AccountMeta::new(a.user_collateral.key(), false),
        AccountMeta::new_readonly(a.token_program.key(), false),
    ];
    let infos = [
        a.signer.clone(),
        a.market.clone(),
        a.collateral_mint.clone(),
        a.yes_mint.clone(),
        a.no_mint.clone(),
        a.vault.clone(),
        a.user_yes.clone(),
        a.user_no.clone(),
        a.user_collateral.clone(),
        a.token_program.clone(),
        a.program.clone(),
    ];
    invoke_signed(&Instruction { program_id: a.program.key(), accounts: metas, data }, &infos, &[seeds])?;
    Ok(())
}
