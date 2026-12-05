use anchor_lang::prelude::*;

#[error_code]
pub enum SpotError {
    #[msg("Only the admin can do this")]
    NotAdmin,
    #[msg("Only the oracle authority can do this")]
    NotOracleAuthority,
    #[msg("Bad parameter")]
    BadParams,
    #[msg("Symbol must be 1-16 ASCII bytes and match the sim market")]
    BadSymbol,
    #[msg("Sim market has no relayed price, or is not relay-priced")]
    NoPrice,
    #[msg("Relayed price is too old")]
    StalePrice,
    #[msg("Buys are paused")]
    Paused,
    #[msg("Symbol is inactive")]
    Inactive,
    #[msg("Amount must be > 0")]
    ZeroAmount,
    #[msg("Above the per-wallet buy cap")]
    WalletCap,
    #[msg("Above the symbol's outstanding cap")]
    SymbolCap,
    #[msg("Fill is worse than the minimum you signed for")]
    Slippage,
    #[msg("Reserve can't pay this sell")]
    ReserveShort,
    #[msg("Withdrawal would leave the reserve under its liability")]
    UnderBacked,
    #[msg("Math overflow")]
    Overflow,
}
