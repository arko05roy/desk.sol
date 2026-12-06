# desk.sol: demo + pitch (2:30, ~410 spoken words)

## 0:00–0:20 · The problem
*Screen: title card "desk.sol: perps that pay you back", then the liquidation stat.*

Perpetual futures give traders leverage, and liquidation takes it all away. In 2026, retail traders lost **$344 million** to forced liquidations on Hyperliquid's ten largest markets. None of it was returned.

## 0:20–0:40 · Today's answer is a favor
*Screen: SpaceX (Ventuals, May) and SK hynix (trade.xyz, July) wick charts.*

When venues do compensate traders, it's manual and discretionary. After the SK hynix wick in July, trade.xyz paid traders back by hand and called it "a one-time measure, not a precedent." We believe liquidation protection should be a contract, not a favor.

## 0:40–1:05 · The product
*Screen: Trade tab.*

desk.sol puts a prediction market on every perp's liquidation.
You trade US stocks, gold, oil and FX with leverage on **Phoenix prices**, every day of the week. Alongside the perp, desk.sol buys a **pm-AMM outcome market** on one question: *will price touch your liquidation level before the window ends?*
If it does, the market resolves YES and pays out in USDC. And if you already hold a position, one tap on **Protect** adds it after the fact.

## 1:05–1:40 · Live demo (Solana devnet, test USDC)
*Screen: app, explorer links on each step.*

1. I open an **AMD long**: **$20 margin at 3×**, so **$60 of exposure**. Entry **$447.77**, liquidation **$320.90**.
2. I tap **Protect**. The refund level is **$420.92**. Cover costs **$0.28** and pays **$11.98**, **60% of my margin**.
3. Price crashes to **$317.69**. The position is liquidated.
4. The window closes, the market resolves YES, and **$11.98 arrives in my wallet**, with no action from me.

**$0.28 in. $11.98 back.**

## 1:40–2:00 · The guarantee
*Screen: the invariant, one transaction.*

Before selling cover, our router runs the perp's own liquidation math one price tick past the level. If any price could liquidate the position without resolving the market, the transaction reverts and nothing is charged.
**Liquidated means touched, and touched means paid.** The perp, the market and that proof settle in **one Solana transaction**.

## 2:00–2:20 · The market
*Screen: three numbers.*

- **Demand:** traders already pay for floors. Germany has about **543,000** retail turbo-certificate traders, and Nexus Mutual has over **$9.5 million** in active leveraged-liquidation cover.
- **Supply:** on Solana, **JLP** shows LPs will back roughly **$770 million** against traders. desk.sol's sellers are stock holders: they deposit shares, we hedge them, and they earn the cover premiums plus funding. Our 90-day backtest shows **52–95% APY**, labelled as a model. And that balance is their margin: lock shares, the vault lends, go long or short, no USDC needed.
- **Revenue:** a builder fee on every perp, and a **1% creator fee** on every outcome market.

## 2:20–2:30 · Close
*Screen: logo.*

Phoenix for the leverage. Prediction markets for the floor. One transaction.
**desk.sol: get liquidated, get paid.**

---

## Delivery notes
- On-screen corner throughout the demo: "Solana devnet · test USDC".
- Pause after "with no action from me."
- Never say insurance, bet, guaranteed or can't lose. Say cover, refund, pays out, worst case.
- Record the demo in the app with the same steps and amounts; rerun gives slightly different prices, so read them off the screen.
