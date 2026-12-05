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
    // ---- v2 (hours)
    #[msg("Only the market creator can do this")]
    NotMarketCreator,
    #[msg("Hour must last 5 to 60 minutes, be live, and end with its pm-AMM market")]
    BadHour,
    #[msg("Sim market does not match the hour's symbol or is inactive")]
    BadSimMarket,
    #[msg("Sim market has no price")]
    NoPrice,
    #[msg("This hour's touch market is already set")]
    TouchAlreadySet,
    #[msg("Touch level must sit beyond the hour's open price")]
    BadLevel,
    #[msg("This hour stopped taking new positions")]
    HourCutoff,
    #[msg("Amount must be > 0 and within the per-position cap")]
    HourAmountCap,
    #[msg("The position would debit more than its amount")]
    DebitExceedsAmount,
    #[msg("Position is already paid")]
    AlreadyPaid,
    #[msg("Trade is not on this hour's touch market for its side")]
    NotTouchMarket,
    #[msg("Refunded trades must close before the hour's touch window ends")]
    RefundWindow,
    #[msg("Liquidation price sits inside the refund level")]
    LiquidationInsideLevel,
    #[msg("Refunded trades are registered in the transaction that opens them")]
    NotJustOpened,
}
