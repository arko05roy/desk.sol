//! Price source, in order: the market's devnet override when set; then its
//! `price_source`: a relayed price posted by `config.oracle_authority`, or a Pyth pull
//! `PriceUpdateV2` account posted by the Pyth receiver. Both expire after
//! `config.max_price_age_s`.
//!
//! The account is parsed by hand (layout from pyth_solana_receiver_sdk::price_update)
//! so this program does not depend on a receiver SDK pinned to another Anchor version:
//!
//!   [0..8)   discriminator = sha256("account:PriceUpdateV2")[..8]
//!   [8..40)  write_authority: Pubkey
//!   verification_level: enum { Partial { num_signatures: u8 } = 0, Full = 1 }  (1 or 2 bytes)
//!   price_message: feed_id [u8;32], price i64, conf u64, exponent i32, publish_time i64,
//!                  prev_publish_time i64, ema_price i64, ema_conf u64
//!   posted_slot: u64

use anchor_lang::prelude::*;

use crate::{error::SimError, math::to_price_e8, state::{Config, PriceSource, SimMarket}};

#[derive(Debug, PartialEq, Eq)]
pub struct PythPrice {
    pub feed_id: [u8; 32],
    pub price: i64,
    pub exponent: i32,
    pub publish_time: i64,
    pub fully_verified: bool,
}

/// sha256("account:PriceUpdateV2")[..8]
const PRICE_UPDATE_V2_DISCRIMINATOR: [u8; 8] = [0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd];

fn discriminator() -> [u8; 8] {
    PRICE_UPDATE_V2_DISCRIMINATOR
}

fn read<const N: usize>(data: &[u8], at: &mut usize) -> Result<[u8; N]> {
    let end = at.checked_add(N).ok_or(SimError::OracleMalformed)?;
    let s = data.get(*at..end).ok_or(SimError::OracleMalformed)?;
    *at = end;
    let mut out = [0u8; N];
    out.copy_from_slice(s);
    Ok(out)
}

pub fn parse_price_update(data: &[u8]) -> Result<PythPrice> {
    require!(data.get(..8) == Some(&discriminator()[..]), SimError::OracleMalformed);
    let mut at = 8 + 32; // skip write_authority
    let [tag] = read::<1>(data, &mut at)?;
    let fully_verified = match tag {
        0 => {
            read::<1>(data, &mut at)?; // num_signatures
            false
        }
        1 => true,
        _ => return err!(SimError::OracleMalformed),
    };
    let feed_id = read::<32>(data, &mut at)?;
    let price = i64::from_le_bytes(read::<8>(data, &mut at)?);
    let _conf = read::<8>(data, &mut at)?;
    let exponent = i32::from_le_bytes(read::<4>(data, &mut at)?);
    let publish_time = i64::from_le_bytes(read::<8>(data, &mut at)?);
    Ok(PythPrice { feed_id, price, exponent, publish_time, fully_verified })
}

/// Current price of `market` in 8 dp.
pub fn load_price(
    config: &Config,
    market: &SimMarket,
    oracle: Option<&AccountInfo>,
    now: i64,
) -> Result<u64> {
    if market.override_price_e8 > 0 {
        require!(config.allow_override, SimError::OverrideDisabled);
        return Ok(market.override_price_e8);
    }
    if market.price_source == PriceSource::Relay {
        require!(market.relay_price_e8 > 0, SimError::OracleMissing);
        let age = now.saturating_sub(market.relay_publish_ts);
        require!(age <= config.max_price_age_s as i64, SimError::OracleStale);
        return Ok(market.relay_price_e8);
    }
    let acc = oracle.ok_or(SimError::OracleMissing)?;
    require_keys_eq!(*acc.owner, config.pyth_receiver, SimError::OracleOwner);
    let p = parse_price_update(&acc.try_borrow_data()?)?;
    require!(p.fully_verified, SimError::OracleUnverified);
    require!(p.feed_id == market.feed_id, SimError::OracleFeedMismatch);
    let age = now.saturating_sub(p.publish_time);
    require!(age <= config.max_price_age_s as i64, SimError::OracleStale);
    to_price_e8(p.price, p.exponent).ok_or_else(|| error!(SimError::OracleBadPrice))
}

#[cfg(test)]
pub(crate) fn encode_price_update(feed_id: [u8; 32], price: i64, expo: i32, ts: i64, full: bool) -> Vec<u8> {
    let mut v = discriminator().to_vec();
    v.extend_from_slice(&[7u8; 32]);
    if full {
        v.push(1);
    } else {
        v.extend_from_slice(&[0, 5]);
    }
    v.extend_from_slice(&feed_id);
    v.extend_from_slice(&price.to_le_bytes());
    v.extend_from_slice(&1u64.to_le_bytes());
    v.extend_from_slice(&expo.to_le_bytes());
    v.extend_from_slice(&ts.to_le_bytes());
    v.extend_from_slice(&(ts - 1).to_le_bytes());
    v.extend_from_slice(&price.to_le_bytes());
    v.extend_from_slice(&1u64.to_le_bytes());
    v.extend_from_slice(&42u64.to_le_bytes());
    v.resize(134, 0);
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_full_and_partial() {
        let f = [9u8; 32];
        let p = parse_price_update(&encode_price_update(f, 18_312_345, -5, 1_700_000_000, true)).unwrap();
        assert_eq!(p, PythPrice { feed_id: f, price: 18_312_345, exponent: -5, publish_time: 1_700_000_000, fully_verified: true });
        let q = parse_price_update(&encode_price_update(f, 1, -8, 5, false)).unwrap();
        assert!(!q.fully_verified);
        assert_eq!(q.publish_time, 5);
    }

    #[test]
    fn rejects_garbage() {
        assert!(parse_price_update(&[0u8; 134]).is_err());
        let mut short = encode_price_update([1; 32], 1, -8, 1, true);
        short.truncate(60);
        assert!(parse_price_update(&short).is_err());
    }
}
