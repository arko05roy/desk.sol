//! Pricing. Prices are 8 dp per whole token; USDC and tokens are both 6 dp, so
//! `usdc = tokens × price_e8 / 1e8`.

use crate::state::BPS;

const E8: u128 = 100_000_000;

/// Tokens minted for `usdc_in` at `mark × (1 + spread)`. Rounds down (issuer's favour).
pub fn tokens_for_usdc(usdc_in: u64, price_e8: u64, spread_bps: u16) -> Option<u64> {
    let num = (usdc_in as u128)
        .checked_mul(E8)?
        .checked_mul(BPS as u128)?;
    let den = (price_e8 as u128).checked_mul(BPS as u128 + spread_bps as u128)?;
    if den == 0 {
        return None;
    }
    u64::try_from(num / den).ok()
}

/// USDC paid for `tokens` at `mark × (1 − spread)`. Rounds down (issuer's favour).
pub fn usdc_for_tokens(tokens: u64, price_e8: u64, spread_bps: u16) -> Option<u64> {
    let bps = (BPS as u128).checked_sub(spread_bps as u128)?;
    let v = (tokens as u128)
        .checked_mul(price_e8 as u128)?
        .checked_mul(bps)?
        / (E8 * BPS as u128);
    u64::try_from(v).ok()
}

/// `tokens × mark`, rounded up (liability side).
pub fn value_at_mark(tokens: u64, price_e8: u64) -> Option<u64> {
    let v = (tokens as u128).checked_mul(price_e8 as u128)?;
    u64::try_from(v.div_ceil(E8)).ok()
}

/// UTC Saturday or Sunday. Unix day 0 (1970-01-01) was a Thursday.
pub fn is_weekend_utc(ts: i64) -> bool {
    let wd = (ts.div_euclid(86_400) + 4).rem_euclid(7); // 0 = Sunday
    wd == 0 || wd == 6
}

#[cfg(test)]
mod tests {
    use super::*;

    const PX: u64 = 182_40_000_000; // $182.40

    #[test]
    fn buy_then_sell_never_profits_the_user() {
        for usdc in [1u64, 5_000_000, 20_000_000, 1_000_000_000] {
            for s in [0u16, 30, 80] {
                let t = tokens_for_usdc(usdc, PX, s).unwrap();
                let back = usdc_for_tokens(t, PX, s).unwrap();
                assert!(back <= usdc, "usdc={usdc} s={s}");
                // Value at mark of what was minted never exceeds what was paid (I4).
                assert!(t as u128 * PX as u128 / E8 <= usdc as u128);
            }
        }
    }

    #[test]
    fn hundred_dollars_of_nvda() {
        // $100 at $182.40 with 30 bps ⇒ 0.546 NVDAx.
        let t = tokens_for_usdc(100_000_000, PX, 30).unwrap();
        assert_eq!(t, 546_605);
        assert_eq!(value_at_mark(1_000_000, PX), Some(182_400_000));
    }

    #[test]
    fn weekend() {
        assert!(!is_weekend_utc(0)); // Thu
        assert!(is_weekend_utc(2 * 86_400)); // Sat 1970-01-03
        assert!(is_weekend_utc(3 * 86_400 + 86_399)); // Sun
        assert!(!is_weekend_utc(4 * 86_400)); // Mon
        assert!(is_weekend_utc(1_797_033_600)); // 2026-12-12, a Saturday
        assert!(!is_weekend_utc(1_796_947_200)); // 2026-12-11, a Friday
    }
}
