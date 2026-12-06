# Project Name
desk.sol

# Short Description
desk.sol is a perps app on Solana where every trade can come with a prediction market on its own liquidation. If you get liquidated, the market pays you back. Tokenized-stock holders sell these refunds, earn from them, and can use the same balance as margin.

# Full Description

> **desk.sol is a perpetual futures app on Solana that pays you back when you get liquidated.**

---

### How it works

| Step | What happens |
|:---:|---|
| **1** | You open a perp, e.g. **long NVDA at 10×** |
| **2** | In the same transaction, desk.sol buys YES on *"Will price touch your liquidation level?"* |
| **3a** | Price never gets there → your trade carries on. The refund cost a few cents. |
| **3b** | A wick liquidates you → the market resolves **YES** → money lands in your wallet |

- **No claim.** Nobody has to approve it.
- **Can't miss.** Before selling a refund, desk.sol checks on-chain that every price that could liquidate you also resolves the market YES. Otherwise the trade doesn't go through.
- **Protect.** Add a refund to a trade you already have, in one tap.

### Worst case, before you sign

| $100 at 10× | Plain perp | desk.sol |
|---|:---:|:---:|
| Liquidated | −$100 | −$100 |
| Refund from the market | — | **+$60** |
| Refund cost | — | −$3 |
| **Worst case** | **−$100** | **−$43** |

---

### Who's on the other side

| | Tokenized-stock holders (TSLAx, NVDAx…) |
|---|---|
| **Deposit** | Into desk.sol's **Earn** vault |
| **Hedged** | The vault shorts the same amount, so price moves cancel out |
| **Earn** | Refund premiums + funding |
| **Trade** | Their Earn balance is their margin: lock part of it, go long or short, **$0 USDC** |

---

### Why we built it

| | |
|---|---|
| **$344M** | lost by retail to liquidations on Hyperliquid's ten biggest markets in 2026. None refunded. |
| **$57.4M** | of longs liquidated in seconds by **one** off-hours SK hynix trade. The venue's refund was a one-off. |
| **~2%** | what tokenized stocks on Solana earn sitting in vaults today. |

**Traders get a floor. Holders get a use for what they own.**

---

### Where it stands

- Live on **Solana devnet** (test USDC), real **Phoenix** prices, **pm-AMM** prediction markets
- Full devnet run on AMD: **$0.28** refund → position liquidated → **$11.98** paid out
