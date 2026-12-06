# desk.sol pitch (re-locked 2026-12-07): your stocks earn, and they're your margin

## Core idea
Earn = a stock + a short perp on it (hedged, earns funding). Trade from Earn = a second perp on top: lock Earn shares, the vault lends the margin, go long or short. No USDC.
Every trade can also carry a refund if liquidated: a prediction market on your own liquidation, bought in the same transaction.

## 10-second pitch
"Put a stock to Earn and it's hedged and earning. Want to trade? Go long or short straight from that balance. The vault lends you the margin against your shares, no USDC needed, and they keep earning while you trade."

## 3-second line
"Your stocks earn. And they're your margin."

## How-it-works line (judges)
"Your Earn balance is a stock plus a short perp, so it holds its value. Lock some of it, the vault lends up to 85% as margin, and opens your long or short as a separate, isolated perp. Profit goes to your wallet; a loss is paid in your locked shares, never more than the loan, never anyone else's."

## Landing page
1. Hero
   - H1: Your stocks earn. And they're your margin.
   - Sub: Put Nvidia to Earn: hedged, earning funding. When you want to trade it, go long or short from that balance. No USDC, no selling.
   - CTA: [ Start earning ]  [ Trade from Earn ]
2. The ticket (the money shot)
   - $1,000 NVDAx earning → Long NVDA 5x, $200 margin
   - Locked from Earn ~$240 · Vault lends $200.50 · USDC from you $0
   - Most you can lose: the loan, paid in your own shares
3. Why now (3 numbers)
   - NVDAx holders average ~$519, earning ~2% today (CoinShares, Jul 2026)
   - Phoenix: tokenized-stock margin "planned"; Ondo and Backpack already take stocks as margin
   - Drift takes yield-bearing syrupUSDC as margin, yield keeps running
4. And when a trade goes wrong
   - Refund if liquidated: a prediction market on your liquidation pays you. Worst case on the button.
5. Who's on the other side
   - The same holders: their Earn shares back the refund markets and earn the premiums. (Backtest APY, labelled.)
6. Rules: settled by Phoenix's price; loan ≤ 85% of what's locked; on-chain check that every liquidated refund is paid.

## 60-second demo
1. Earn: NVDAx in the vault, hedged, "Earning" with funding rate on screen.
2. Tap Trade: Long, 5x, slide margin. Show the preview: locked from Earn, vault lends, USDC from you $0, liquidation price, most you can lose.
3. Sign once. Show the transaction: vault loan + isolated perp, one tx.
4. Price moves (devnet, replayed via the price relay). Close: profit lands in the wallet, shares back in Earn.
5. Refund: a 10x trade with "Refund if liquidated" on, wick, the market pays out, no action.
Close: "Your stocks earn. And they're your margin."

## App emphasis (presentation only)
- Lead: Earn → Trade from Earn (the vault page's Trade tab).
- Then: refund if liquidated (Trade tab, worst case on the button).
- Don't mention in pitch: spot buying, pay-with-stock, "59 markets".

## Honesty rules
- "Most you can lose", not "can't lose". The loan is at most 85% of what's locked; a loss burns your locked shares.
- Say the tail risk if asked: a gap past 15% or a failed hedge can leave a gap the vault absorbs (logged as bad_debt).
- Devnet + test USDC in the demo, said out loud. "Backtest" next to any APY.
- Refund is a share of margin (default 60%), shown before signing.
