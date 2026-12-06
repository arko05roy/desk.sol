# desk.sol: product pitch (to judges, ~2 min, ~300 spoken words)

## Hook
Get liquidated. Get paid.
desk.sol puts a prediction market on your perp's liquidation. You go long Nvidia at 10×, a wick takes you out at 3 a.m., and you wake up to a refund.

## Why we built it
Liquidations are as old as perps. A wick touches your price and everything is gone.
Retail lost **$344 million** that way on Hyperliquid's ten biggest markets this year. Refunded: zero.
On tokenized-stock perps it's worse, because the wick comes while Nasdaq sleeps. In July, **one** off-hours SK hynix share liquidated **$57 million** of longs in seconds. The venue paid people back by hand and called it "not a precedent."
Insurance funds exist so the exchange survives your liquidation. Nothing exists so that you do. We built that thing.

## What it is
**The perp is your bet. The prediction market is your floor.**
When you open a trade, desk.sol buys YES on one question: will price touch your liquidation level? Same transaction, one signature. $100 at 10×: worst case minus $100 on a plain perp, minus $43 on desk.sol, shown before you sign.
And it can't miss. The router runs your perp's own liquidation math on-chain before selling the refund. If any price could liquidate you without resolving the market YES, the trade doesn't happen. Liquidated means touched. Touched means paid.

## Who's on the other side
Tokenized-stock holders. About **$607 million** of tokenized stocks sit on Solana earning around 2%. On desk.sol, holders deposit into Earn, the vault hedges them, and they earn by selling refunds to traders.
And that balance is their margin. Lock Earn shares, the vault lends, go long or short. Zero USDC. Your Tesla finally has a job.

## Market
- People already pay for a floor: **543,000** German retail traders use turbo certificates, leverage with a known worst case.
- Perps and prediction markets are merging: Polymarket launched perps, Kalshi runs them as a separate account. We run them as one trade.
- Venues are moving to tokenized stocks as margin: Ondo and Backpack do it, Phoenix says it's planned. We take a hedged one that keeps earning.

## Close
Traders get a floor. Holders get a job for their stocks. One trade, on Phoenix prices, on Solana.
**desk.sol: get liquidated, get paid.**

---
Notes: say "devnet, test USDC" once. Never say insurance (for us), guaranteed or can't lose. If asked about revenue: builder fee per perp, 1% creator fee per market. If asked about risk: a gap past 15% leaves a shortfall the vault absorbs, logged on-chain as bad_debt.
