# pm-AMM protection liquidity (B3)

Generated 2026-12-03T19:26:02.291Z by `scripts/pm-liquidity.ts` from devnet market `4hVdkwcoZBqntE754itvsXneLmD4LY7a9Gi3r8vjsiTr`.

Setup: Predict pm-AMM, GAP market seeded at YES = 20%, created 72h before expiry (the T-48h creation lead plus window and buffer). The base market was seeded with 10 mUSDC and scaled linearly to each seed size, which is exact for this curve because L, reserves and vault are all linear in the first deposit. Quotes use the program-exact `quoteSwap` (fee included, accrued to the quote time).

Columns: **YES out** is the payout in $ if the gap happens. **Avg price** is premium / YES. **Impact** is avg price versus the pool's marginal price before the trade. **Fee** is the 2% USDC-leg fee (half to desk.sol as creator).

## Buying window open (T-24h, ~40h left)

Marginal YES price before trade: 20.00%

| Seed \ Premium | $5 | $10 | $25 | $50 |
|---|---|---|---|---|
| $500 | 23.50 YES · avg 21.3¢ · +6.4% · fee $0.10 | 45.22 YES · avg 22.1¢ · +10.6% · fee $0.20 | 102.39 YES · avg 24.4¢ · +22.1% · fee $0.50 | 179.99 YES · avg 27.8¢ · +38.9% · fee $1.00 |
| $1,000 | 23.98 YES · avg 20.9¢ · +4.3% · fee $0.10 | 46.99 YES · avg 21.3¢ · +6.4% · fee $0.20 | 111.03 YES · avg 22.5¢ · +12.6% · fee $0.50 | 204.79 YES · avg 24.4¢ · +22.1% · fee $1.00 |
| $2,500 | 24.29 YES · avg 20.6¢ · +2.9% · fee $0.10 | 48.16 YES · avg 20.8¢ · +3.8% · fee $0.20 | 117.48 YES · avg 21.3¢ · +6.4% · fee $0.50 | 226.11 YES · avg 22.1¢ · +10.6% · fee $1.00 |
| $5,000 | 24.39 YES · avg 20.5¢ · +2.5% · fee $0.10 | 48.58 YES · avg 20.6¢ · +2.9% · fee $0.20 | 119.90 YES · avg 20.9¢ · +4.3% · fee $0.50 | 234.95 YES · avg 21.3¢ · +6.4% · fee $1.00 |

## Buying near event (~16h left)

Marginal YES price before trade: 20.00%

| Seed \ Premium | $5 | $10 | $25 | $50 |
|---|---|---|---|---|
| $500 | 22.97 YES · avg 21.8¢ · +8.8% · fee $0.10 | 43.41 YES · avg 23.0¢ · +15.2% · fee $0.20 | 94.59 YES · avg 26.4¢ · +32.1% · fee $0.50 | 160.35 YES · avg 31.2¢ · +55.9% · fee $1.00 |
| $1,000 | 23.69 YES · avg 21.1¢ · +5.5% · fee $0.10 | 45.94 YES · avg 21.8¢ · +8.8% · fee $0.20 | 105.75 YES · avg 23.6¢ · +18.2% · fee $0.50 | 189.18 YES · avg 26.4¢ · +32.1% · fee $1.00 |
| $2,500 | 24.17 YES · avg 20.7¢ · +3.4% · fee $0.10 | 47.70 YES · avg 21.0¢ · +4.8% · fee $0.20 | 114.84 YES · avg 21.8¢ · +8.8% · fee $0.50 | 217.04 YES · avg 23.0¢ · +15.2% · fee $1.00 |
| $5,000 | 24.33 YES · avg 20.5¢ · +2.7% · fee $0.10 | 48.34 YES · avg 20.7¢ · +3.4% · fee $0.20 | 118.47 YES · avg 21.1¢ · +5.5% · fee $0.50 | 229.68 YES · avg 21.8¢ · +8.8% · fee $1.00 |

## Buying late (1h left)

Marginal YES price before trade: 20.00%

| Seed \ Premium | $5 | $10 | $25 | $50 |
|---|---|---|---|---|
| $500 | 19.72 YES · avg 25.4¢ · +26.8% · fee $0.10 | 34.03 YES · avg 29.4¢ · +46.9% · fee $0.20 | 64.50 YES · avg 38.8¢ · +93.8% · fee $0.50 | 100.23 YES · avg 49.9¢ · +149.4% · fee $1.00 |
| $1,000 | 21.70 YES · avg 23.0¢ · +15.2% · fee $0.10 | 39.44 YES · avg 25.4¢ · +26.8% · fee $0.20 | 80.18 YES · avg 31.2¢ · +55.9% · fee $0.50 | 129.01 YES · avg 38.8¢ · +93.8% · fee $1.00 |
| $2,500 | 23.25 YES · avg 21.5¢ · +7.5% · fee $0.10 | 44.37 YES · avg 22.5¢ · +12.7% · fee $0.20 | 98.59 YES · avg 25.4¢ · +26.8% · fee $0.50 | 170.15 YES · avg 29.4¢ · +46.9% · fee $1.00 |
| $5,000 | 23.85 YES · avg 21.0¢ · +4.8% · fee $0.10 | 46.50 YES · avg 21.5¢ · +7.5% · fee $0.20 | 108.52 YES · avg 23.0¢ · +15.2% · fee $0.50 | 197.19 YES · avg 25.4¢ · +26.8% · fee $1.00 |

## Answer to brand.md §16.3 (how much to seed per protection market)

- Starting YES price 20.0% at window open.
- The smallest tested seed that keeps a $50 premium under 10% price impact at window open is **$5,000**.
- Impact rises as expiry nears because pm-AMM liquidity decays as sqrt(T-t). The quote engine must cap premium by current pool depth, not by the seed size, and re-quote every 15 s (PRD §5.3).
- Each open trade buys on the same pool, so impact compounds across users within a moment. Per-moment open interest caps (PRD §2.5) should be set from these numbers.
