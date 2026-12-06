# Project Name
desk.sol

# Short Description
desk.sol is a perps app on Solana where every trade can come with a prediction market on its own liquidation. If you get liquidated, the market pays you back. Tokenized-stock holders sell these refunds, earn from them, and can use the same balance as margin.

# Full Description

desk.sol is a perpetual futures app on Solana that pays you back when you get liquidated.

## How it works

When you open a perp on desk.sol (for example, long NVDA at 10×), desk.sol also buys you a prediction market in the same transaction. The market asks one question: **"Will the price touch your liquidation level before the window ends?"**

- If the price never gets there, your trade carries on as normal. The refund cost a few cents.
- If a wick liquidates you, the price has touched that level, so the market resolves YES and pays you. The money goes straight to your wallet. You don't file a claim and nobody has to approve it.

Before selling a refund, desk.sol checks on-chain that any price which could liquidate you will also resolve the market YES. If that isn't true, the trade doesn't go through. So a liquidation always means a payout.

You see your worst case before you sign. On a $100 trade at 10×, a plain perp can lose $100. On desk.sol the worst case is about $43.

You can also tap **Protect** on a trade you already have to add a refund to it.

## Who is on the other side

The refunds are sold by people who hold tokenized stocks (like TSLAx or NVDAx). They deposit them into desk.sol's Earn vault. The vault hedges them with a short, so price moves cancel out, and earns the refund premiums plus funding.

Their Earn balance also works as margin. A holder can lock part of it and open their own long or short without bringing any USDC.

## Why we built it

- Liquidations wipe traders out, and nothing on perps protects the trader. Retail lost $344M to liquidations on Hyperliquid's ten biggest markets in 2026.
- Tokenized-stock perps are hit hardest when the stock market is closed. In July, one off-hours SK hynix trade liquidated $57.4M of longs in seconds, and the refund the venue paid was a one-off.
- Tokenized stocks on Solana mostly sit idle, earning around 2%.

desk.sol gives traders a floor and gives tokenized-stock holders a way to earn from what they hold.

## Where it stands

Live on Solana devnet with test USDC, using real Phoenix prices and pm-AMM prediction markets. In a full devnet run, a $0.28 refund on an AMD trade paid out $11.98 after the position was liquidated.
