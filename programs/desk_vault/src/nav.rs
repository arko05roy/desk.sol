//! Vault valuation. Pure functions; amounts are 6-dp base units, prices 8 dp.
//!
//! NAV = tokens × mark + buffer + short value, where short value is what closing the short
//! now would pay out (the sim's own `payout` formula, so NAV never counts money the sim
//! wouldn't hand back).

use desk_perp_sim::math::{self as sm, Dir};

const E8: u128 = 100_000_000;

pub fn token_value(tokens: u64, mark_e8: u64) -> Option<u64> {
    u64::try_from((tokens as u128).checked_mul(mark_e8 as u128)? / E8).ok()
}

/// Tokens worth `usd` at `mark`, rounded down.
pub fn tokens_for_value(usd: u64, mark_e8: u64) -> Option<u64> {
    if mark_e8 == 0 {
        return None;
    }
    u64::try_from((usd as u128).checked_mul(E8)? / mark_e8 as u128).ok()
}

pub struct Short {
    pub margin: u64,
    pub notional: u64,
    pub entry_e8: u64,
    pub max_profit: u64,
    pub taker_fee_bps: u16,
}

/// What closing a short now would pay the vault.
pub fn short_value(s: &Short, mark_e8: u64) -> Option<u64> {
    let pnl = sm::pnl(Dir::Down, s.notional, s.entry_e8, mark_e8)?;
    let fee = sm::bps_of_ceil(s.notional, s.taker_fee_bps as u64)?;
    Some(sm::payout(s.margin, pnl, fee, s.max_profit))
}

pub fn nav(tokens: u64, buffer: u64, short: u64, mark_e8: u64) -> Option<u64> {
    token_value(tokens, mark_e8)?
        .checked_add(buffer)?
        .checked_add(short)
}

/// Shares minted for `value` added to a vault worth `nav` with `total` shares. The first
/// deposit (or an empty vault) mints 1 share per base unit of USD.
pub fn shares_for(value: u64, nav: u64, total: u64) -> Option<u64> {
    if total == 0 || nav == 0 {
        return Some(value);
    }
    u64::try_from((value as u128).checked_mul(total as u128)? / nav as u128).ok()
}

/// USD value of `shares`, rounded down.
pub fn value_of(shares: u64, nav: u64, total: u64) -> Option<u64> {
    if total == 0 {
        return Some(0);
    }
    u64::try_from((shares as u128).checked_mul(nav as u128)? / total as u128).ok()
}

/// Withdrawal split: tokens first (up to the depositor's claim for these shares and what's
/// worth `value`), the rest in USDC. If the buffer can't cover that USDC, the shortfall is
/// paid in more tokens at mark, as far as the vault holds them. Returns (tokens_out,
/// usdc_out); the caller still checks usdc_out ≤ buffer.
pub fn split(
    value: u64,
    claim: u64,
    tokens_held: u64,
    buffer: u64,
    mark_e8: u64,
) -> Option<(u64, u64)> {
    let by_value = tokens_for_value(value, mark_e8)?;
    let mut t = claim.min(tokens_held).min(by_value);
    let mut usdc = value.checked_sub(token_value(t, mark_e8)?)?;
    if usdc > buffer {
        let extra = tokens_for_value(usdc - buffer, mark_e8)?
            .saturating_add(1)
            .min(tokens_held - t);
        t += extra;
        usdc = usdc.saturating_sub(token_value(extra, mark_e8)?);
    }
    Some((t, usdc))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PX: u64 = 100 * 100_000_000;

    #[test]
    fn delta_neutral_nav() {
        // 10 tokens at $100, $600 buffer, short $1,000 notional at 2x ($500 margin, from buffer).
        let short = Short {
            margin: 500_000_000,
            notional: 1_000_000_000,
            entry_e8: PX,
            max_profit: 250_000_000,
            taker_fee_bps: 0,
        };
        let tokens = 10_000_000;
        let buffer = 100_000_000;
        let n0 = nav(tokens, buffer, short_value(&short, PX).unwrap(), PX).unwrap();
        assert_eq!(n0, 1_600_000_000);
        for px in [90 * 100_000_000u64, 110 * 100_000_000, 120 * 100_000_000] {
            let n = nav(tokens, buffer, short_value(&short, px).unwrap(), px).unwrap();
            assert!((n as i128 - n0 as i128).abs() <= 1, "px {px}: {n} vs {n0}");
        }
    }

    #[test]
    fn shares_round_trip() {
        let s = shares_for(500, 1_600, 1_600).unwrap();
        assert_eq!(s, 500);
        assert_eq!(value_of(s, 2_100, 2_100), Some(500));
        // Rounding never lets a depositor take out more than they put in.
        let s = shares_for(333, 1_000, 999).unwrap();
        assert!(value_of(s, 1_333, 999 + s).unwrap() <= 333);
    }

    #[test]
    fn split_tokens_first() {
        // Worth $1,050 with a 10-token claim at $100: 10 tokens + $50.
        let big = u64::MAX;
        assert_eq!(
            split(1_050_000_000, 10_000_000, 50_000_000, big, PX),
            Some((10_000_000, 50_000_000))
        );
        // Worth $950 (a loss): 9.5 tokens, no USDC.
        assert_eq!(
            split(950_000_000, 10_000_000, 50_000_000, big, PX),
            Some((9_500_000, 0))
        );
        // A USDC-only depositor (desk seed) gets USDC.
        assert_eq!(
            split(200_000_000, 0, 50_000_000, big, PX),
            Some((0, 200_000_000))
        );
        // Buffer short by $50: that part comes as 0.5 token (+1 base unit, rounding up).
        let (t, u) = split(200_000_000, 0, 50_000_000, 150_000_000, PX).unwrap();
        assert_eq!(t, 500_001);
        assert!(u <= 150_000_000 && token_value(t, PX).unwrap() + u <= 200_000_000);
    }
}
