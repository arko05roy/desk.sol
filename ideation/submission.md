# Project Name
desk.sol

# Short Description
Get liquidated. Get paid. desk.sol puts a prediction market on your perp's liquidation: a wick takes you out, the market pays you back, in one Solana transaction. Tokenized-stock holders sell those refunds, earn on them, and use the same balance as margin.

# Full Description

## Get liquidated. Get paid.

Go long Nvidia at 10×. Get wicked out at 3 a.m. Wake up to a refund.

desk.sol puts a **prediction market on your perp's liquidation**. The perp is your bet. The prediction market is your floor. One trade, one signature.

## Why

- **Liquidations are as old as perps.** A wick touches your price and everything is gone.
- **$344M.** Lost by retail on Hyperliquid's ten biggest markets in 2026. Refunded: $0.
- **One share.** One off-hours SK hynix print liquidated **$57.4M** of longs in seconds. The venue paid people back by hand and called it *"not a precedent."*
- **Insurance funds protect the exchange.** Nothing exists so that *you* survive your liquidation.
- **Tokenized stocks do nothing.** ~$607M on Solana, parked in vaults for ~2%.

## How it works

| You do this | desk.sol does this |
|---|---|
| Long NVDA 10×, $100 | Buys YES on *"Will NVDA touch your liquidation price?"* in the same transaction. Worst case **−$43**, not −$100. |
| Nothing. You're asleep. | Price touches, you're liquidated, market resolves YES, money lands. No claim. No approval. |
| Tap **Protect** on a trade you already have | Reads your liquidation price on-chain and buys its market. |
| Deposit your TSLAx into **Earn** | Hedges it, sells refunds to traders, pays you premiums plus funding. |
| Tap **Trade** on your vault | Lends you margin against your Earn shares. **$0 USDC.** Shares keep earning. |

**Liquidated means touched. Touched means paid.** Before selling a refund, the router runs your perp's own liquidation math on-chain. If any price could liquidate you without resolving the market YES, the trade doesn't happen.

## It works

Real devnet run, AMD, 3×, $20:
Open → Protect for **$0.28** → AMD crashes to $317.69, liquidated → market resolves YES → **$11.98** in the wallet. Nobody touched anything.

**$0.28 in. $11.98 back.** Transaction links in the repo.

## Market

- **543,000** German retail traders already pay for leverage with a known worst case (turbos).
- Polymarket and Kalshi now sell perps, as a separate tab. desk.sol makes them one trade.
- Ondo and Backpack take tokenized stocks as margin; Phoenix says it's planned. desk.sol takes a *hedged* one that keeps earning.

## Built

- 4 Anchor programs on Solana devnet: router (perp + refund in one tx), Phoenix-priced perps, hedged tokenized-stock vault with margin loans, test tokenized stocks
- pm-AMM prediction markets, tested in LiteSVM against the real program
- Workers relay live Phoenix prices on-chain, create and resolve markets, pay claims
- Next.js app: Trade, Earn, Your trades

Everything here was built during the hackathon. Devnet, test USDC; prices, markets and trader state are real Phoenix.
