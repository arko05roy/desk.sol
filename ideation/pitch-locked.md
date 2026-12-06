# desk.sol pitch (locked 2026-12-06): leverage, with a worst case

## Core idea
Every desk.sol trade = a Phoenix perp (the leverage) + a prediction market (the cap on your loss), bought in one transaction.
Perps: leverage, but one wick wipes you out. Prediction markets: capped loss, but no leverage. desk.sol fuses them.

## 10-second pitch
"Perps give you leverage but can wipe you out. Prediction markets cap your loss but give you no leverage. desk.sol fuses them into one trade: leverage on stocks, with your worst case shown before you click."

## 3-second line
"Leverage, with a worst case."

## How-it-works line (judges)
"Each trade opens a Phoenix perp and buys a prediction market on one question, 'will this trade get liquidated?', in the same transaction. If it does, the market pays you. So your worst case is known up front."

## Landing page
1. Hero
   - H1: Leverage, with a worst case.
   - Sub: Trade Nvidia, gold and oil with leverage on Solana. Every trade comes with its own prediction market that pays you if you're liquidated, so you see the most you can lose before you click.
   - CTA: [ Open a trade ]
2. Side-by-side ticket (the money shot)
   - Perp alone:            NVDA up 10x · $100 · worst case −$100
   - desk.sol (perp + PM):  NVDA up 10x · $100 · worst case −$40
3. Why now (3 numbers)
   - $344M lost by retail to forced liquidations on Hyperliquid's top markets (AFT 2026)
   - Polymarket and Kalshi now sell perps, as a separate tab (Sep 2026)
   - ~543,000 German retail traders use leverage-with-a-worst-case products (turbos; BaFin)
4. Two ways to trade (same engine)
   - Trade: any stock, commodity or currency, leverage, worst case on the button
   - This week: earnings moments, a side and a fixed max loss, settles itself
5. Who's on the other side (one line + link)
   - Stock holders sell the protection from a hedged vault and earn the fees. (Backtest APY, labelled.)
   - And their Earn balance is their margin: lock shares, the vault lends, go long or short. No USDC needed.
6. Rules: settled by Phoenix's price, rules published before trading, on-chain check that every liquidated trade is paid.

## 60-second demo
1. Open NVDA up 10x, $100. Show two tickets: plain perp worst case −$100; desk.sol worst case −$40 (refund $60, cost included).
2. Sign once. Show the transaction: Phoenix perp + prediction market in one tx.
3. A price drop liquidates it (devnet, test USDC, replayed via the price relay). The prediction market resolves YES and $60 lands in the wallet, no action.
4. Earnings moment: "NVDA reports Wednesday", same engine, max loss on the button.
5. One line: "Who sells the protection? Stock holders, from a hedged vault, earning the fee."
Close: "Perps and prediction markets, one trade."

## App emphasis (presentation only, no new features)
- Lead: Trade tab with refund on by default, worst case on the button; This week.
- Backstage: Stocks / Earn (answers "who pays"), plus Trade from Earn (holders' balance is their margin).
- One-liner if asked: "Your stocks earn by backing other traders' worst case, and they double as your margin." 
- Don't mention in pitch: spot buying, pay-with-stock, "59 markets".

## Honesty rules
- "Worst case", not "can't lose". Refund is a share of margin (default 60%), shown before signing.
- Devnet + test USDC in the demo, said out loud. "Backtest" next to any APY.
