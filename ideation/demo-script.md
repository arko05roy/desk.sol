# desk.sol: demo (to judges, ~90 seconds)

Corner of the screen the whole time: **Solana devnet · test USDC**. Explorer link after every step.

## 1. The trade (0:00–0:20)
*Screen: Trade tab, AMD.*
"Here's a normal perp. Long AMD, 3×, $20. Liquidation at $320.90. On any other venue, this is where the story ends if AMD wicks."

## 2. Protect (0:20–0:40)
*Screen: tap Protect, the market card.*
"One tap. desk.sol buys YES on one question: will AMD touch $420.92 before the window ends? It costs **28 cents**. It pays **$11.98**.
Before it sold me that, the router checked on-chain that any price that liquidates me also resolves this market YES. If that check fails, nothing happens."

## 3. The wick (0:40–1:00)
*Screen: price drops, position liquidated.*
"Now the bad night. AMD drops to $317.69. My perp is liquidated, exactly like it would be anywhere else."

## 4. Paid (1:00–1:15)
*Screen: market resolves, wallet balance.*
"The window ends. The market resolves YES. **$11.98** lands in my wallet. I didn't file anything. Nobody approved anything.
**28 cents in. $11.98 back.**"

## 5. Who paid me (1:15–1:30)
*Screen: Earn vault page, then the Trade tab on the vault.*
"That refund was sold by tokenized-stock holders in this vault. Their stock is hedged, so price doesn't hurt them, and they earn the premiums plus funding.
And their balance is their margin: lock shares, go long 5×, zero USDC. Their Tesla finally has a job."

Close: "desk.sol. Get liquidated, get paid."

---
Before recording:
- Steps 1–4 are the recorded devnet gate (2026-12-06, tx links in the README). Rerun gives different prices: read them off the screen.
- Step 5's Trade-from-Earn has not run on devnet yet. Seed the vault's USDC reserve and do one open and close first.
