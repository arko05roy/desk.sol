<div align="center">

<img src="frontend/public/brand/hero.png" alt="desk.sol" width="100%" />

# desk.sol

### Get liquidated. Get paid.

desk.sol puts a prediction market on your perp's liquidation. Go long Nvidia at 10×, and desk.sol
buys you a market on your own wick. Get liquidated, and the market pays you back. Hold Tesla, and
your shares sell that refund to other traders, earn on it, and double as margin for your own perp.

<img src="frontend/public/partners/solana.svg" height="16" alt="Solana" /> Solana devnet &nbsp;·&nbsp; <img src="frontend/public/partners/phoenix-mark.svg" height="16" alt="Phoenix" /> Phoenix prices &nbsp;·&nbsp; pm-AMM prediction markets &nbsp;·&nbsp; one signature

</div>

---

## The problem

For as long as perps have existed, liquidations have been part of the deal. A wick touches your
liquidation price and everything is gone. Reports put retail's losses at **$344M** on
Hyperliquid's ten biggest markets in 2026 alone (AFT), and none of it came back.

On tokenized-stock perps it's worse, because the wick comes while Nasdaq sleeps. In July, **one**
off-hours SK hynix share liquidated **$57.4M** of longs in seconds. trade.xyz paid people back by
hand and called it *"not a precedent."* Insurance funds exist so the exchange survives your
liquidation. Nothing exists so that you do.

Tokenized stocks are one of the biggest assets on-chain now, about **$607M** on Solana alone, and
there's still no good use for them. Holders park them in vaults and earn about **2%**.
desk.sol lets them back their own perp: the shares earn by selling refunds to other traders, and
the same balance is margin for a long or short of their own.

## The fix

desk.sol makes the worst case part of the trade.

| Loop | You do this | desk.sol does this |
|---|---|---|
| **Trade with a floor** | Go long NVDA 10× with $100 | Buys YES on *"Will NVDA touch your liquidation price?"* in the same transaction. Worst case: **−$43**, not −$100. |
| **Get paid on the wick** | Nothing. You're asleep. | Price touches the level, you're liquidated, the market resolves YES, the money lands in your wallet. No claim, no approval. |
| **Protect** | Tap **Protect** on a trade you already have | Reads your liquidation price on-chain and buys you its market. Your position stays yours. |
| **This week** | Pick a side on "NVDA reports Wednesday" | Fixed max loss on the button. Settles itself. |
| **Earn** | Deposit your TSLAx | Hedges it, sells the refunds, pays you the premiums plus funding *(backtest 52–95% APY, a model)*. |
| **Trade from Earn** | Tap **Trade** on your vault, go long 5× | Lends you the margin against your Earn shares. **$0 USDC.** Your shares keep earning. |

> **Liquidated means touched. Touched means paid.** The router checks on-chain that every price
> that could liquidate you resolves the market YES, or the trade doesn't happen.

**A full run on devnet** · AMD · 2026-12-06

[Open 3×](https://explorer.solana.com/tx/Vhyv99JUi1bneofm2zcGsByTJriJdCXpRvoUuH1cuS3WjDwgAiMRVioaS1nA6x364SKJi2iEtX2MDfNZpZgM8pG?cluster=devnet) → [Protect, $0.28](https://explorer.solana.com/tx/57YbTZSVzDTcmxd3jf2ygtPkLoB4WJUkP3u6Ra9zXWGJZbMhCQsHabQAh8Ggn8YMSoj3FkMFtAPRRWnYihDpDMFy?cluster=devnet) → [Liquidated at $317.69](https://explorer.solana.com/tx/2kDaaaqTwuqF3LBCaWGBURedvRXCVUwjD95Us22FHtZFSu33PUbTEYBgLgd4HHbdZC1dUoaQrUFpbfu8PRnnhcTA?cluster=devnet) → [**Paid $11.98**](https://explorer.solana.com/tx/2nWvBjZZ5LrvzmwJxPyyoQ8TtFTwMdozP5nsBZiCToPSY2bgM3EjnUeTREdWRf8Jk568mzFic69T3GHu3tKmNhQj?cluster=devnet)

---

## Market

| **~543,000** | **~$607M** | **Sep 2026** | **Ondo · Backpack** |
|:---:|:---:|:---:|:---:|
| German retail traders using turbos: leverage with a known worst case (BaFin) | tokenized stocks on Solana, across ~1.89M holder addresses | Polymarket launches perps; Kalshi runs them as a separate account | already take tokenized stocks as margin. Phoenix: planned |

---

## Architecture

### A refunded trade

```mermaid
sequenceDiagram
    autonumber
    actor T as Trader
    participant R as desk_router
    participant P as Perp, Phoenix-priced
    participant M as pm-AMM touch market
    participant W as Workers

    T->>R: Protect (one signature)
    R->>P: read position: margin, size, entry
    R->>R: I2 check, liquidation price at or beyond level L
    R->>M: buy YES with the premium into a program-owned escrow
    Note over P: Price wicks through level L
    P-->>T: position liquidated
    W->>M: window ends, resolve YES (price touched L)
    W->>R: claim_cover (permissionless)
    R->>T: payout in USDC, no action from the trader
```

### Programs and services


```mermaid
flowchart LR
    subgraph onchain["Solana devnet"]
        router["desk_router: refunded trades, covers, I2"]
        perpsim["desk_perp_sim: Phoenix-priced perps"]
        pmamm["pm-AMM: touch markets"]
        vault["desk_vault: hedged tokenized-stock vault"]
        spot["desk_spot: test tokenized stocks"]
    end
    phoenix[("Phoenix API: prices, markets, trader state")]
    api["api: quote, build, cover"]
    workers["workers: relay, creator, resolver, claimers, invariants"]
    web["frontend: Next.js"]

    web --> api
    api --> router
    router --> perpsim
    router --> pmamm
    vault --> pmamm
    vault --> perpsim
    spot --> vault
    phoenix --> workers
    workers --> perpsim
    workers --> pmamm
    workers --> router
    phoenix --> api
```

<details>
<summary><b>Programs and workers</b></summary>

| Program | Devnet address | Role |
|---|---|---|
| `desk_router` | `CaTBesYqZ4siccy7bPcTPBvpJLQVv16Gf91uhVjhqfRE` | Atomic perp + refund open, `protect_position`, claims, I2 |
| `desk_perp_sim` | `FpDtebYJHyH9o2XvXn93zmCakbCkHRKaNmCbajB19vba` | Isolated-margin perps priced by the Phoenix relay (Phoenix has no devnet) |
| `desk_vault` | `HB4DGRJw3Bxgemg9Zc74fgw8EiKQzPyBaXi7azPsNpUy` | Tokenized-stock deposits, hedged short, funding, seeds refund markets, lends margin against Earn shares |
| `desk_spot` | `Cmk8HfFGD4wBNaFJtKGVns4ziAmLRo4bHnKPftSgHkNp` | Test tokenized stocks (the way into the vault on devnet) |
| pm-AMM | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` | Prediction markets (not ours) |

**Workers:** price relay (Phoenix → chain), market creator, resolver (replays every price post
against the rule), hour/refund/**cover** claimers, keeper closes, and an invariant checker that
recomputes I1–I3 and the vault's books every tick.

</details>

---

<details>
<summary><b>Repo map</b></summary>

```
programs/
  desk_router/        Anchor: open, register_refunded_trade, protect_position, claims
    src/instructions/cover.rs     ← "protect any position"
    tests/litesvm.rs              ← real pm-AMM in LiteSVM
  desk_perp_sim/      Phoenix-priced perp simulator
  desk_vault/         hedged holder vault
  desk_spot/          test tokenized stocks
packages/
  sdk/                @solana/kit clients (Codama-generated) + tx builders
  quote/              pricing: refund sizing, touch priors, liquidation math
  venues/             Phoenix, pm-AMM, sim adapters
  shared/ db/         types, schema
services/
  api/                Fastify: /perps, /refunded, /cover, /cover/phoenix, /earn, /earn/margin …
  workers/            relay, resolver, claimers, invariants, devnet gates
frontend/             Next.js landing + app (Trade, Earn, Your trades)
```

</details>

---

## Run it

```bash
pnpm install
cp .env.example .env          # RPC_URL, program IDs, MUSDC_MINT, DATABASE_URL, REDIS_URL
pnpm dev                      # Postgres + Redis (docker), migrations, API, workers, frontend
```

Open `http://localhost:3000/app`. You need devnet SOL ([faucet.solana.com](https://faucet.solana.com))
and test USDC (**Add funds** in the app).

**Tests**

```bash
anchor build && scripts/dump-fixtures.sh   # pm-AMM fixtures for LiteSVM
cargo test                                  # 54 Rust tests incl. LiteSVM + the I2 grid
pnpm test                                   # quote engine, API, workers
```

**Devnet gates** (spend devnet SOL; run with a short refund window):

```bash
# API with 10-minute windows
API_PORT=8788 REFUND_WINDOW_S=600 REFUND_WINDOW_ALIGN_S=300 REFUND_CUTOFF_S=180 pnpm --filter @desk/api dev
# protect → crash → paid
API=http://localhost:8788 SYMBOL=AMD LEV=3 pnpm --filter @desk/workers exec tsx src/hours/cover-e2e.ts
```

---

<div align="center">

**desk.sol** · Get liquidated. Get paid.

</div>
