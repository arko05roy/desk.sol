use anchor_lang::prelude::*;

#[error_code]
pub enum RouterError {
    #[msg("Only the admin can do this")]
    NotAdmin,
    #[msg("New trades are paused")]
    Paused,
    #[msg("max_loss must be > 0 and within the per-trade cap")]
    MaxLossCap,
    #[msg("Margin and premium must be > 0")]
    ZeroAmount,
    #[msg("The trade would debit more than max_loss")]
    MaxLossExceeded,
    #[msg("Program is not the one pinned in Config")]
    WrongProgram,
    #[msg("Protection market is not a valid pm-AMM market from our market creator")]
    BadProtectionMarket,
    #[msg("Protection market is resolved or expired")]
    ProtectionClosed,
    #[msg("window_close must be in the future and no later than the protection market end")]
    BadWindow,
    #[msg("Only the keeper (after window close) or the trade's user can close")]
    NotKeeperOrUser,
    #[msg("force_close opens at window_close + grace")]
    GraceNotOver,
    #[msg("Perp leg is already closed")]
    PerpAlreadyClosed,
    #[msg("Perp position still exists on the sim")]
    PositionStillOpen,
    #[msg("Protection is already claimed")]
    ProtectionAlreadyClaimed,
    #[msg("Protection market is not resolved yet")]
    NotResolved,
    #[msg("Account does not belong to this trade")]
    AccountMismatch,
    #[msg("Math overflow")]
    Overflow,
}
