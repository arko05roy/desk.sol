# Project Name
desk.sol

# Short Description
Perps that refund your liquidation. Every trade can carry a prediction market on its own liquidation price, so the wick that takes your position pays you back, automatically. Tokenized-stock holders sell the refunds from a hedged vault, and that balance is their margin.

# Full Description

**Perps that refund your liquidation.** Every trade can carry a prediction market on its own liquidation price. If a wick takes the position, the market pays you, with no claim and no one to approve it.

### The problem

A leveraged position has a price where it is taken from you. On tokenized-stock perps that price is usually reached when the stock market is shut and the perp follows thin prints. In July, one off-hours SK hynix trade liquidated $57.4M of longs in seconds. The venue refunded them by hand and called it "not a precedent." Retail lost $344M to forced liquidations on Hyperliquid's ten biggest markets in 2026 (AFT), and none of it came back.

Insurance funds exist so the exchange survives your liquidation. Nothing is built so that you do.

Meanwhile the other side of the market, people holding tokenized stocks, has almost nothing to do with them: ~$607M on Solana, earning about 2% in lending vaults.

### What it is

One engine, five ways in:

- **Refunded trade.** Open a perp with "Refund if liquidated" on. desk.sol sizes your leverage so liquidation sits at the refund level and buys the market in the same transaction. Worst case is on the button: $100 at 10× is −$100 on a plain perp, −$43 here.
- **Protect.** Already in a trade? One tap reads your position's liquidation price on-chain and sells you its market. The position is never touched.
- **Import from Phoenix.** Paste a wallet and see your live Phoenix perps with their liquidation prices, from Phoenix's trader-state API. Read-only until mainnet routing.
- **Earn.** Deposit NVDAx or TSLAx. The vault holds it, shorts the same amount, seeds the refund markets and earns their premiums plus funding. Paid risk, priced by an AMM.
- **Trade from Earn.** The Earn balance is margin. Lock shares, the vault lends up to 85% of their value, go long or short. No USDC.

### Why a liquidation always pays

The refund is a pm-AMM market on one question: did price touch level L before the window closed?

Before selling it, the router runs the perp's own liquidation math one price tick beyond L and requires the position to still be safe there. Liquidation is monotone in price, so every price that can liquidate you is a price that resolves the market YES. If the check fails, the whole transaction reverts and nothing is charged.

YES tokens sit in a program-owned escrow. After resolution, `claim_cover` is permissionless and pays the trader directly. Checked over a grid of leverage × maintenance margin × size × entry × level, more than 1,000 cases with every price step scanned, and in LiteSVM against the real pm-AMM program.

A touch pays even without a liquidation. We'd rather over-pay than under-pay.

### Why the vault can lend

An Earn share is a stock plus a short of the same size, so it holds its dollar value as the stock moves. That makes it collateral that doesn't fall with your trade.

The margin trade is its own isolated position, owned by a per-trade account, so it can never lose more than its loan. The loan is capped below the locked shares' value. A loss burns the trader's locked shares at NAV, never anyone else's. In testing, a 10× long liquidated by a stranger moved the other depositor's balance by less than 0.5%. The loan is counted in NAV while it's out, so nobody's share price moves when the vault lends.

### Verified on devnet

| Step | Result |
|---|---|
| Open AMD long, 3×, $20 | liquidation $320.90 |
| Protect | $0.28 for $11.98 of YES at $420.92, check passed on-chain |
| AMD to $317.69 | position liquidated |
| Window closes, `claim_cover` | **$11.976076 paid**, exactly the YES held |

No action from the trader after the first signature. Transaction links in the repo.

### Why Solana

The perp, the market buy and the check that ties them together run in one transaction, or none of it does. The router reads the perp's account directly to authorize a trade on another program, with no oracle and no off-chain attestation. Refund windows run minutes to hours, which pm-AMM was built for, and settlement costs fractions of a cent.

### What is live

Four Anchor programs on devnet (router, Phoenix-priced perp engine, hedged vault, test tokenized stocks), the pm-AMM markets, workers that relay Phoenix prices on-chain every few seconds, create and resolve markets and pay claims, and the app. Phoenix has no devnet, so perps run on an engine priced by the live Phoenix mark.

Next: route to real Phoenix positions on mainnet, so Protect works inside Solflare or the Phoenix app. Then rolling cover that renews each window, and open liquidation markets anyone can trade, so speculators fund other traders' floors.
