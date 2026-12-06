# desk.sol: demo + pitch (2:30, ~400 spoken words)

Same flow as the README: one trade → the idea → stocks → who pays → a perp on a perp → close.

## 0:00–0:35 · One trade, start to finish (live demo, Solana devnet, test USDC)
*Screen: title card "desk.sol: get liquidated, get paid", then the app. Explorer link on each step.*

Let me show you one trade.
1. I go **long AMD at 3×** with **$20**. Liquidation sits at **$320.90**.
2. I tap **Protect**. desk.sol buys me a prediction market on one question: *will AMD touch $420.92 before the window ends?* YES costs **$0.28** and pays **$11.98**.
3. AMD crashes to **$317.69**. My perp is liquidated.
4. The window ends, the market resolves YES, and **$11.98 lands in my wallet**.

After that first tap, I did nothing. Nobody filed a claim. Nobody approved it.

## 0:35–1:00 · The idea
*Screen: the two tickets, plain perp vs desk.sol.*

Perps give you leverage, and one wick can take everything. Prediction markets cap what you can lose, and give you no leverage.
desk.sol puts both in one trade. **The perp is your bet. The prediction market is your floor.** You see the worst case before you sign: on a $100 trade at 10×, minus $100 on a plain perp, minus $43 on desk.sol.

And it always pays. Before selling a refund, the router runs the perp's own liquidation math one tick past the level, on-chain. If any price could liquidate you without resolving the market, the transaction reverts.
**Liquidated means touched. Touched means paid.**

## 1:00–1:25 · Built for stocks
*Screen: Trade tab, stock list, the SK hynix wick chart.*

desk.sol trades **59 Phoenix markets**: Nvidia, Tesla, AMD, gold, oil, FX, every day of the week.
That's where liquidations hurt most. When Nasdaq is closed, stock perps follow thin prints. In July, **one share** printed off-hours took SK hynix down 18% and liquidated **$57 million** of longs in seconds. The venue paid people back by hand and called it "not a precedent." On desk.sol, the refund is a market that has to pay.

## 1:25–1:45 · Who pays the refund: stock holders
*Screen: Earn vault page.*

Every refund needs a seller. On desk.sol it's people who hold the stock. They deposit it into **Earn**, the vault shorts the same amount so price moves cancel, and it sells the refunds and earns the premiums plus funding. Our 90-day backtest shows **52 to 95% APY**, labelled as a model.

## 1:45–2:15 · And their balance is their margin
*Screen: vault page, Trade tab: Long 5×, preview.*

An Earn balance is a stock plus a short perp, so it holds its value. That makes it good margin for a **second perp**. I lock some Earn shares, the vault lends the margin, and I go long. **USDC from me: zero.** My locked shares keep earning.
My trade can't lose more than the loan, the loan is always smaller than what I locked, and a loss is paid in my shares, never anyone else's.

## 2:15–2:30 · Close
*Screen: logo.*

Hold a stock, earn on it, back other traders' refunds, and trade it with leverage, from one balance. And when the wick comes, a market pays you.
**desk.sol: get liquidated, get paid.**

---

## Delivery notes
- On-screen corner throughout: "Solana devnet · test USDC".
- Pause after "Nobody approved it." and after "USDC from me: zero."
- Never say insurance, bet (for the refund), guaranteed or can't lose. Say refund, pays out, worst case, most you can lose.
- The AMD run is the recorded devnet gate (2026-12-06, links in the README). The Trade-from-Earn step needs a devnet run before recording; seed the vault's USDC reserve first.
- Revenue if asked: a builder fee on every perp and a 1% creator fee on every outcome market.
- Risk if asked: a gap past 15% or a failed hedge can leave a shortfall the vault absorbs, logged on-chain as bad_debt.
