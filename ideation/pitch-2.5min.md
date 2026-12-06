# desk.sol: demo + pitch (2:30, ~400 spoken words)

## 0:00–0:20 · The problem
*Screen: title card "desk.sol: your stocks earn, and they're your margin", then the idle-stock stat.*

Tokenized stocks on Solana mostly sit still. The average NVDAx holder has about **$519** in it, earning around **2%**. And to trade it with leverage, you sell it, or bring USDC to a different app.

## 0:20–0:40 · Where perps are heading
*Screen: Ondo, Backpack, Phoenix "planned", Drift syrupUSDC.*

Venues are starting to take stocks as margin: Ondo and Backpack already do, and Phoenix has said it's planned. Drift lets yield-bearing dollars back a trade while they keep earning. Nobody does it with a **hedged** stock that keeps earning while you trade.

## 0:40–1:05 · The product
*Screen: Earn vault page.*

desk.sol has two layers.
**Earn:** you deposit a stock, the vault holds it and shorts the same amount on a Phoenix-priced perp. Price moves cancel, and you earn funding.
**Trade from Earn:** a second perp on top. You lock some of those Earn shares, the vault lends you the margin, up to **85%** of what you lock, and you go long or short. **No USDC.** Your locked shares keep earning.

## 1:05–1:40 · Live demo (Solana devnet, test USDC)
*Screen: app, explorer links on each step.*

1. I have **NVDAx earning** in the vault, hedged.
2. I tap **Trade**: **Long, 5×**, slide the margin. The preview shows what's locked from Earn, what the vault lends, and **USDC from me: zero**.
3. One signature: the vault's loan and my perp open in **one transaction**.
4. Price moves up. I close: the loan goes back to the vault, **profit lands in my wallet**, and my shares are back in Earn.

## 1:40–2:00 · Why it's safe
*Screen: the rule, one line each.*

My trade is a separate, isolated perp, so it can never lose more than the loan. The loan is always smaller than what I locked. And the shares I locked are hedged, so they hold their value while I trade.
**If I lose, it's paid in my own shares, never anyone else's.** We tested exactly that: a liquidated trade burned only the trader's shares, and the other depositors held within half a percent.

## 2:00–2:20 · And when a wick hits
*Screen: refund ticket.*

Any trade can also carry **refund if liquidated**: a prediction market on your own liquidation, bought in the same transaction. On devnet, **$0.28 of cover paid back $11.98** when the wick came, with no action from the trader. And the sellers of that cover are the same Earn holders, earning the premiums.
**Revenue:** a builder fee on every perp, and a **1% creator fee** on every outcome market.

## 2:20–2:30 · Close
*Screen: logo.*

Hold it, hedge it, trade it, from one balance.
**desk.sol: your stocks earn, and they're your margin.**

---

## Delivery notes
- On-screen corner throughout the demo: "Solana devnet · test USDC".
- Pause after "USDC from me: zero."
- Never say insurance, bet, guaranteed or can't lose. Say cover, refund, pays out, most you can lose.
- Record the demo in the app with the same steps; rerun gives slightly different prices, so read them off the screen.
- If asked about risk: a gap past 15% or a failed hedge can leave a shortfall the vault absorbs, logged on-chain as bad_debt.
