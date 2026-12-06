use anchor_lang::prelude::*;

pub const CONFIG_SEED: &[u8] = b"config";
pub const VAULT_SEED: &[u8] = b"vault";
pub const TOKENS_SEED: &[u8] = b"tokens";
pub const BUFFER_SEED: &[u8] = b"buffer";
pub const DEPOSITOR_SEED: &[u8] = b"dep";
/// System-owned PDA that is the vault's pm-AMM LP (it pays the LP position's rent, so it
/// can't be the data-carrying vault account). Seeds `["lp", vault]`.
pub const LP_SEED: &[u8] = b"lp";
pub const SEED_RECORD_SEED: &[u8] = b"seed";
/// Vault size before S3 added `seeded_out` (for `migrate_vault`).
pub const VAULT_V1_LEN: usize = 292;

pub const SYMBOL_LEN: usize = 16;
pub const BPS: u64 = 10_000;
pub const MAX_PRICE_AGE_CEILING_S: u32 = 120;

/// Global vault settings. One per program.
#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    /// Opens/closes the hedge and posts funding (the worker key).
    pub keeper: Pubkey,
    /// Collateral mint (mUSDC on devnet). Buffers hold it.
    pub usdc_mint: Pubkey,
    /// Leverage of the hedge short, bps of 1x (`VAULT_SHORT_LEV`, 20_000 = 2x).
    pub short_lev_bps: u32,
    /// Per-symbol cap on deposited tokens' value (`VAULT_MAX_USD`), base units.
    pub max_tokens_usd: u64,
    /// Oldest acceptable relayed mark, seconds.
    pub max_price_age_s: u32,
    /// A single `accrue_funding` may move at most this share of the short's notional.
    pub max_funding_bps: u16,
    /// Blocks deposits only. Withdrawals always work.
    pub paused: bool,
    pub bump: u8,
}

/// One holder vault per symbol. Seeds `["vault", symbol]`.
///
/// Assets: `tokens` (Token-2022 account of `<SYM>x`), `buffer` (USDC), and the hedge short
/// on the sim (`short_position`, owned by this PDA).
#[account]
#[derive(InitSpace)]
pub struct Vault {
    pub symbol: [u8; SYMBOL_LEN],
    /// desk_spot's SpotSymbol for this symbol; its mint is the token held here.
    pub spot_symbol: Pubkey,
    pub mint: Pubkey,
    pub sim_market: Pubkey,
    pub tokens: Pubkey,
    pub buffer: Pubkey,
    /// Shares outstanding, USD-denominated at 6 dp (first share = $1).
    pub total_shares: u64,
    /// Tokens owed back to token depositors (Σ Depositor.token_claim).
    pub token_claims: u64,
    pub has_short: bool,
    pub short_position: Pubkey,
    pub short_nonce: u64,
    /// Running counters, base units (evidence for the vault screen).
    /// Funding received (+) or paid (−) on the short.
    pub funding_total: i64,
    /// Realised P&L of closed shorts (payout − margin − fees), signed.
    pub short_pnl_total: i64,
    /// Sim taker fees paid opening/closing shorts.
    pub fees_total: u64,
    /// S3: refund costs earned and refunds paid out.
    pub refund_fees_total: u64,
    pub refunds_paid_total: u64,
    pub created_at: i64,
    pub bump: u8,
    pub tokens_bump: u8,
    pub buffer_bump: u8,
    /// S3: USDC out at cost and not yet returned: touch-market seeds, and margin loans to
    /// trades from Earn (`margin.rs`).
    /// Counted in NAV so shares stay fair while a seed is out.
    pub seeded_out: u64,
}

/// One touch market this vault seeded. Seeds `["seed", vault, market]`.
#[account]
#[derive(InitSpace)]
pub struct SeedRecord {
    pub vault: Pubkey,
    pub market: Pubkey,
    pub seeded: u64,
    /// USDC swept back to the buffer from this market so far.
    pub returned: u64,
    pub opened_at: i64,
    pub bump: u8,
}

/// One depositor in one vault. Seeds `["dep", vault, owner]`.
#[account]
#[derive(InitSpace)]
pub struct Depositor {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub shares: u64,
    /// Tokens this depositor put in and hasn't taken out; withdrawals return these first.
    pub token_claim: u64,
    /// USD value at deposit of what's still in (reduced pro rata on withdraw). Earned so far =
    /// current value − this.
    pub cost_usd: u64,
    pub bump: u8,
}

pub fn symbol_str(s: &[u8; SYMBOL_LEN]) -> &str {
    let n = s.iter().position(|b| *b == 0).unwrap_or(SYMBOL_LEN);
    core::str::from_utf8(&s[..n]).unwrap_or("")
}
