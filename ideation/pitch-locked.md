# desk.sol pitch (re-locked 2026-12-07): get liquidated, get paid

Matches the README flow: one trade → the idea → stocks → who pays → a perp on a perp.

## Core idea
Every desk.sol perp can carry a prediction market on its own liquidation. The perp is the bet; the prediction market is the floor. Stock holders sell those refunds from a hedged vault, and that same balance is their margin for a perp of their own.

## 3-second line
"Get liquidated. Get paid."

## 10-second pitch
"desk.sol puts a prediction market on your perp's liquidation. Leverage on stocks, and if a wick takes you out, the market pays you back. No claim, no approval."

## How-it-works line (judges)
"When you protect a trade, the router checks on-chain that every price that could liquidate you resolves the market YES, then buys you YES in the same transaction. Liquidated means touched, touched means paid. The sellers are stock holders in a hedged vault, and their balance doubles as margin."

## The story, in order
1. **One trade:** long AMD 3×, $20 → Protect → YES for $0.28 that pays $11.98 → AMD crashes to $317.69 → liquidated → $11.98 in the wallet, no action. (Devnet, 2026-12-06.)
2. **The idea:** perps = leverage, can wipe you out; prediction markets = capped loss, no leverage. One trade, worst case on the button (−$100 vs −$43 on $100 at 10×). "Liquidated means touched. Touched means paid."
3. **Built for stocks:** 59 Phoenix markets, every day. Off-hours wicks are worst: one SK hynix share took the perp down ~18% and liquidated $57.4M (Jul 2026); paid back by hand, "not a precedent."
4. **Who pays:** stock holders in Earn. Vault shorts the same amount, sells the refunds, earns premiums + funding. (Backtest 52–95% APY, labelled.)
5. **A perp on a perp:** Earn balance = stock + short, holds its value → margin for a second perp. Lock shares, vault lends ≤ 85%, go long or short, $0 USDC. Loss paid in your own shares only.
6. **Close:** "Hold it, earn on it, back refunds, trade it, from one balance. Get liquidated, get paid."

## Landing page
1. Hero: H1 "Get liquidated. Get paid." · Sub "Leverage on stocks, where every perp comes with a prediction market on its own liquidation." · CTA [ Open a trade ]
2. The one-trade story (5 steps, devnet links).
3. Side-by-side ticket: plain perp −$100 vs desk.sol −$43.
4. Built for stocks: markets list + the SK hynix wick.
5. Who pays: Earn, then "And their balance is their margin."
6. Rules: settled by Phoenix's price; on-chain check that every liquidated refund is paid; loan ≤ 85% of what's locked.

## 60-second demo
1. AMD long 3×, $20. Protect. Show the market question and YES $0.28 → $11.98.
2. Crash, liquidation, YES resolves, $11.98 in the wallet (recorded devnet gate).
3. Earn vault: hedged, earning.
4. Trade tab on the vault: Long 5×, preview shows USDC from you $0. Sign once.
Close: "Get liquidated. Get paid."

## App emphasis
- Lead: Trade with Protect / refund on, worst case on the button.
- Then: stocks (Phoenix markets, This week).
- Then: Earn → Trade from Earn.
- Don't mention in pitch: spot buying, pay-with-stock.

## Honesty rules
- "Worst case" / "most you can lose", not "can't lose". Refund is a share of margin (default 60%), shown before signing.
- A touch pays even without a liquidation (say it if asked).
- Devnet + test USDC, said out loud. "Backtest" next to any APY.
- Trade from Earn tail risk if asked: a gap past 15% or a failed hedge leaves a shortfall the vault absorbs (bad_debt).
