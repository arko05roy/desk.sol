use anchor_lang::prelude::*;

#[error_code]
pub enum SimError {
    #[msg("Only the admin can do this")]
    NotAdmin,
    #[msg("Only the position owner or its delegate can close")]
    NotOwnerOrDelegate,
    #[msg("Market is not active")]
    MarketInactive,
    #[msg("Leverage must be between 1x and the market maximum")]
    BadLeverage,
    #[msg("Margin must be greater than zero")]
    ZeroMargin,
    #[msg("Open interest cap reached")]
    OpenInterestCap,
    #[msg("Vault cannot reserve this position's maximum payout")]
    VaultInsufficient,
    #[msg("Price overrides are disabled on this deployment")]
    OverrideDisabled,
    #[msg("A Pyth price account is required")]
    OracleMissing,
    #[msg("Price account is not owned by the Pyth receiver")]
    OracleOwner,
    #[msg("Price account data is malformed")]
    OracleMalformed,
    #[msg("Price update is not fully verified")]
    OracleUnverified,
    #[msg("Price account is for a different feed")]
    OracleFeedMismatch,
    #[msg("Price is stale")]
    OracleStale,
    #[msg("Price is not positive")]
    OracleBadPrice,
    #[msg("Position is not liquidatable")]
    NotLiquidatable,
    #[msg("Withdrawal would dip into locked collateral")]
    WithdrawLocked,
    #[msg("Symbol must be 1–16 ASCII bytes")]
    BadSymbol,
    #[msg("Parameter out of range")]
    BadParam,
    #[msg("Only the oracle authority can post prices")]
    NotOracleAuthority,
    #[msg("Relayed price is from the future")]
    RelayFromFuture,
    #[msg("Each relayed price needs exactly one writable market account")]
    RelayAccounts,
    #[msg("Math overflow")]
    Overflow,
}
