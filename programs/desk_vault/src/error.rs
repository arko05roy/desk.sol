use anchor_lang::prelude::*;

#[error_code]
pub enum VaultError {
    #[msg("Only the admin can do this")]
    NotAdmin,
    #[msg("Only the keeper can do this")]
    NotKeeper,
    #[msg("Bad parameter")]
    BadParams,
    #[msg("Sim market has no fresh relayed price")]
    NoPrice,
    #[msg("Relayed price is too old")]
    StalePrice,
    #[msg("Deposits are paused")]
    Paused,
    #[msg("Amount must be > 0")]
    ZeroAmount,
    #[msg("Above the vault's deposit cap")]
    VaultCap,
    #[msg("Fill is worse than the minimum you signed for")]
    Slippage,
    #[msg("Not enough shares")]
    NotEnoughShares,
    #[msg("The buffer can't pay the USDC part of this withdrawal right now")]
    BufferShort,
    #[msg("The vault's short position must be passed")]
    ShortMissing,
    #[msg("A short is already open")]
    ShortOpen,
    #[msg("No short is open")]
    NoShort,
    #[msg("The short still exists on the sim")]
    ShortStillOpen,
    #[msg("Funding above the per-call cap")]
    FundingCap,
    #[msg("Account does not belong to this vault")]
    AccountMismatch,
    #[msg("Not an allowed pm-AMM call")]
    PmCallNotAllowed,
    #[msg("The touch market isn't resolved yet")]
    NotResolved,
    #[msg("Vault account already migrated")]
    AlreadyMigrated,
    #[msg("Pledge more Earn shares: the margin loan can be at most 85% of their value")]
    PledgeTooSmall,
    #[msg("The vault can't lend that much margin right now")]
    LendShort,
    #[msg("Only the trade's owner can do this")]
    NotOwner,
    #[msg("The position is still open on the sim")]
    PositionStillOpen,
    #[msg("Math overflow")]
    Overflow,
}
