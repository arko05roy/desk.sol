# desk.sol: demo + pitch (2:30, ~260 spoken words)

## 0:00–0:35 · One trade (live, devnet)
*Screen: the app, explorer link each step.*

Long AMD, 3×, $20. I tap **Protect**: YES on "will AMD touch $420.92?" for **$0.28**.
AMD crashes. I'm liquidated. The market resolves YES. **$11.98** in my wallet.
No claim. No approval.

## 0:35–1:00 · The idea
*Screen: two tickets.*

Perps give leverage and can wipe you out. Prediction markets cap your loss.
**The perp is your bet. The prediction market is your floor.** $100 at 10×: worst case minus $100 on a plain perp, minus $43 here.
The router checks on-chain that every liquidation price resolves the market YES, or it reverts.
**Liquidated means touched. Touched means paid.**

## 1:00–1:20 · Built for stocks
*Screen: stock list, SK hynix wick.*

59 Phoenix markets, every day. Off-hours is when stock perps wick: one SK hynix share liquidated **$57 million** in seconds. Here, the refund is a market that has to pay.

## 1:20–1:40 · Who pays
*Screen: Earn vault.*

Stock holders. They put stock into Earn, the vault hedges it, sells the refunds, and they earn the premiums plus funding.

## 1:40–2:15 · A perp on a perp
*Screen: vault Trade tab, Long 5×.*

And that balance is their margin. Lock Earn shares, the vault lends, go long. **USDC from me: zero.** A loss comes out of my own shares, never anyone else's.

## 2:15–2:30 · Close
Hold it, earn on it, trade it, from one balance.
**desk.sol: get liquidated, get paid.**

---

## Notes
- Corner: "Solana devnet · test USDC". Pause after "No approval."
- Never say insurance, guaranteed, can't lose.
- Run Trade-from-Earn once on devnet before recording (seed the vault's USDC first).
- If asked: revenue = builder fee per perp + 1% creator fee per market. Risk = a gap past 15% leaves a shortfall the vault absorbs (bad_debt).
