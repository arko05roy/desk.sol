//! Pure position math. No accounts, no Anchor: unit- and property-tested.
//!
//! Units: collateral amounts are u64 base units (6 dp). Prices are u64 with 8 decimals
//! (`PRICE_DECIMALS`). Leverage is in basis points of 1x (`10_000` = 1x).
//!
//! The model is notional-based: a position of notional `N` opened at `entry` holds
//! `N / entry` of the underlying, so its PnL at `mark` is `N * (mark - entry) / entry`
//! for UP and the negative of that for DOWN.

pub const BPS: u64 = 10_000;
pub const PRICE_DECIMALS: i32 = 8;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dir {
    Up,
    Down,
}

/// Notional = margin × leverage. `None` on overflow.
pub fn notional(margin: u64, leverage_bps: u64) -> Option<u64> {
    let n = (margin as u128).checked_mul(leverage_bps as u128)? / BPS as u128;
    u64::try_from(n).ok()
}

/// `amount × bps / 10_000`, rounded up (fees round against the trader).
pub fn bps_of_ceil(amount: u64, bps: u64) -> Option<u64> {
    let n = (amount as u128).checked_mul(bps as u128)?;
    u64::try_from(n.div_ceil(BPS as u128)).ok()
}

/// Signed PnL in collateral base units. Rounds toward the trader's loss.
pub fn pnl(dir: Dir, notional: u64, entry: u64, mark: u64) -> Option<i128> {
    if entry == 0 {
        return None;
    }
    let n = notional as i128;
    let diff = mark as i128 - entry as i128;
    let signed = match dir {
        Dir::Up => diff,
        Dir::Down => -diff,
    };
    let num = n.checked_mul(signed)?;
    let e = entry as i128;
    // floor division so a loss is never understated by rounding
    Some(num.div_euclid(e))
}

/// Equity = margin + pnl (may be negative before the cap).
pub fn equity(margin: u64, pnl: i128) -> i128 {
    margin as i128 + pnl
}

/// Liquidatable when equity is at or below maintenance margin on entry notional.
pub fn is_liquidatable(margin: u64, notional: u64, mm_bps: u64, pnl: i128) -> bool {
    let maint = (notional as u128 * mm_bps as u128 / BPS as u128) as i128;
    equity(margin, pnl) <= maint
}

/// What leaves the vault for the owner on close.
///
/// `payout = clamp(margin + pnl - close_fee, 0, margin + max_profit)`.
/// Floor at 0 is the hard cap: the owner can never lose more than `margin`
/// (plus the open fee, paid separately at open). The ceiling is the vault reserve
/// taken at open, so the LP vault can always pay.
pub fn payout(margin: u64, pnl: i128, close_fee: u64, max_profit: u64) -> u64 {
    let raw = equity(margin, pnl) - close_fee as i128;
    let ceil = margin as i128 + max_profit as i128;
    raw.clamp(0, ceil) as u64
}

/// Price at which `is_liquidatable` first becomes true (8 dp), for display.
/// UP: entry × (1 − (margin − maint)/N). DOWN: entry × (1 + (margin − maint)/N).
pub fn liq_price(dir: Dir, margin: u64, notional: u64, mm_bps: u64, entry: u64) -> Option<u64> {
    if notional == 0 {
        return None;
    }
    let maint = notional as i128 * mm_bps as i128 / BPS as i128;
    let buffer = margin as i128 - maint; // collateral that can be lost before liquidation
    let delta = (entry as i128).checked_mul(buffer)? / notional as i128;
    let p = match dir {
        Dir::Up => entry as i128 - delta,
        Dir::Down => entry as i128 + delta,
    };
    u64::try_from(p.max(0)).ok()
}

/// Rescales a Pyth price (`price × 10^expo`) to 8 decimals. `None` if non-positive or overflow.
pub fn to_price_e8(price: i64, expo: i32) -> Option<u64> {
    if price <= 0 {
        return None;
    }
    let p = price as i128;
    let shift = PRICE_DECIMALS + expo; // 10^expo → 10^-8
    let v = if shift >= 0 {
        p.checked_mul(10i128.checked_pow(shift as u32)?)?
    } else {
        p / 10i128.checked_pow((-shift) as u32)?
    };
    u64::try_from(v).ok().filter(|v| *v > 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    const E: u64 = 100_00000000; // $100.00000000

    #[test]
    fn ten_x_up_five_percent() {
        let n = notional(10_000_000, 100_000).unwrap(); // $10 at 10x
        assert_eq!(n, 100_000_000);
        assert_eq!(pnl(Dir::Up, n, E, 105_00000000).unwrap(), 5_000_000);
        assert_eq!(pnl(Dir::Up, n, E, 95_00000000).unwrap(), -5_000_000);
        assert_eq!(pnl(Dir::Down, n, E, 95_00000000).unwrap(), 5_000_000);
    }

    #[test]
    fn liquidation_boundary() {
        // $10 margin, 10x, 5% mm → maint $5, so liquidation after a $5 loss = −5%.
        let (m, n, mm) = (10_000_000, 100_000_000, 500);
        let lp = liq_price(Dir::Up, m, n, mm, E).unwrap();
        assert_eq!(lp, 95_00000000);
        assert!(is_liquidatable(m, n, mm, pnl(Dir::Up, n, E, lp).unwrap()));
        assert!(!is_liquidatable(m, n, mm, pnl(Dir::Up, n, E, lp + 1_000000).unwrap()));
        assert_eq!(liq_price(Dir::Down, m, n, mm, E).unwrap(), 105_00000000);
    }

    #[test]
    fn gap_through_zero_pays_nothing_never_negative() {
        let (m, n) = (10_000_000, 200_000_000); // 20x
        let p = pnl(Dir::Up, n, E, 50_00000000).unwrap(); // −50% gap = −$100
        assert_eq!(payout(m, p, 100_000, n), 0);
    }

    #[test]
    fn pyth_rescale() {
        assert_eq!(to_price_e8(18_312_345, -5), Some(183_12345000));
        assert_eq!(to_price_e8(1_831_234_567_890, -10), Some(183_12345678));
        assert_eq!(to_price_e8(183, 0), Some(183_00000000));
        assert_eq!(to_price_e8(0, -8), None);
        assert_eq!(to_price_e8(-5, -8), None);
    }

    proptest! {
        /// The cap: whatever the price does, the vault never pays the owner less than 0
        /// (so the owner's loss is ≤ margin) nor more than the reserve.
        #[test]
        fn loss_never_exceeds_margin(
            margin in 1u64..1_000_000_000_000,
            lev in 10_000u64..=200_000,
            entry in 1u64..10_000_000_000_000,
            mark in 0u64..20_000_000_000_000,
            fee_bps in 0u64..=100,
            up in any::<bool>(),
        ) {
            let dir = if up { Dir::Up } else { Dir::Down };
            let n = notional(margin, lev).unwrap();
            let p = pnl(dir, n, entry, mark).unwrap();
            let fee = bps_of_ceil(n, fee_bps).unwrap();
            let out = payout(margin, p, fee, n);
            let loss = margin as i128 - out as i128;
            prop_assert!(loss <= margin as i128);
            prop_assert!(out as u128 <= margin as u128 + n as u128);
        }

        /// PnL rounding never understates a loss versus exact rational math.
        #[test]
        fn pnl_rounds_against_trader(
            n in 1u64..1_000_000_000_000,
            entry in 1u64..10_000_000_000_000,
            mark in 0u64..20_000_000_000_000,
        ) {
            let p = pnl(Dir::Up, n, entry, mark).unwrap();
            let exact_num = n as i128 * (mark as i128 - entry as i128);
            prop_assert!(p * entry as i128 <= exact_num);
            prop_assert!((p + 1) * entry as i128 > exact_num);
        }
    }
}
