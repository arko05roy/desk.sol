use anchor_lang::prelude::*;

use crate::{error::SimError, state::*};

/// One relayed price. `source_slot` is the slot on the source chain (Phoenix mainnet)
/// the price was read at, kept on-chain as public evidence.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug)]
pub struct RelayPrice {
    pub price_e8: u64,
    pub publish_ts: i64,
    pub source_slot: u64,
}

#[event]
pub struct PricesPosted {
    pub count: u16,
    pub skipped: u16,
}

/// How far ahead of the cluster clock a publish time may be (clock skew).
pub const MAX_FUTURE_SKEW_S: i64 = 30;

#[derive(Accounts)]
pub struct PostPrices<'info> {
    pub oracle_authority: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = oracle_authority @ SimError::NotOracleAuthority)]
    pub config: Account<'info, Config>,
    // remaining_accounts: one writable SimMarket per entry in `prices`, same order.
}

/// Batched price relay. A price no newer than the one on-chain is skipped, not an error,
/// so one repeated tick can't sink the whole batch.
pub fn handle_post_prices<'info>(
    ctx: Context<'info, PostPrices<'info>>,
    prices: Vec<RelayPrice>,
) -> Result<()> {
    require!(prices.len() == ctx.remaining_accounts.len(), SimError::RelayAccounts);
    let now = Clock::get()?.unix_timestamp;
    let (mut count, mut skipped) = (0u16, 0u16);
    for (info, p) in ctx.remaining_accounts.iter().zip(prices.iter()) {
        require!(info.is_writable, SimError::RelayAccounts);
        // Checks owner == this program and the SimMarket discriminator.
        let mut m: Account<SimMarket> = Account::try_from(info)?;
        require!(p.price_e8 > 0, SimError::OracleBadPrice);
        require!(p.publish_ts <= now + MAX_FUTURE_SKEW_S, SimError::RelayFromFuture);
        if p.publish_ts <= m.relay_publish_ts {
            skipped += 1;
            continue;
        }
        m.relay_price_e8 = p.price_e8;
        m.relay_publish_ts = p.publish_ts;
        m.relay_source_slot = p.source_slot;
        m.exit(&crate::ID)?;
        count += 1;
    }
    emit!(PricesPosted { count, skipped });
    Ok(())
}
