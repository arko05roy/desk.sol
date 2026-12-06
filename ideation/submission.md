# Project Name
desk.sol

# Short Description
desk.sol is a perps app on Solana where every trade can come with a prediction market on its own liquidation. If you get liquidated, the market pays you back. Tokenized-stock holders sell these refunds, earn from them, and can use the same balance as margin.

# Full Description

> **desk.sol is a perpetual futures app on Solana that pays you back when you get liquidated.**

### How it works

1. You open a perp, e.g. **long NVDA at 10×**.
2. In the same transaction, desk.sol buys YES on *"Will price touch your liquidation level?"*
3. Price never gets there → your trade carries on. The refund cost a few cents.
4. A wick liquidates you → the market resolves **YES** → money lands in your wallet. **No claim, no approval.**

Before selling a refund, desk.sol checks on-chain that every price that could liquidate you also resolves the market YES. If not, the trade doesn't go through.

| $100 at 10× | Plain perp | desk.sol |
|---|:---:|:---:|
| Liquidated | −$100 | −$100 |
| Refund from the market | — | **+$60** |
| Refund cost | — | −$3 |
| **Worst case** | **−$100** | **−$43** |

### What you can do

- **Trade with the refund on**: perp + prediction market, one signature, worst case on the button
- **Protect**: add a refund to a trade you already have, in one tap
- **Import from Phoenix**: paste your wallet and see your live Phoenix perps with their liquidation prices
- **Earn**: deposit tokenized stocks (TSLAx, NVDAx…). The vault hedges them, sells the refunds, and pays holders the premiums plus funding
- **Trade from Earn**: use your Earn balance as margin. Lock part of it, go long or short, **$0 USDC**

### Why we built it

- **$344M** lost by retail to liquidations on Hyperliquid's ten biggest markets in 2026. None refunded.
- **$57.4M** of longs liquidated in seconds by **one** off-hours SK hynix trade. The venue's refund was a one-off.
- **~2%** is all tokenized stocks on Solana earn sitting in vaults today.

**Traders get a floor. Holders get a use for what they own.**

### Where it stands

- Live on **Solana devnet** (test USDC), real **Phoenix** prices, **pm-AMM** prediction markets
- Full devnet run on AMD: **$0.28** refund → position liquidated → **$11.98** paid out
