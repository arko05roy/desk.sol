<div align="center">

<img src="frontend/public/brand/hero.png" alt="desk.sol" width="100%" />

# desk.sol

### Get liquidated. Get paid.

Leverage on tokenized stocks. Every perp comes with a prediction market on its own liquidation.

`Solana` · `Phoenix perps` · `pm-AMM prediction markets` · `Anchor` · `devnet`

</div>

---

## Idea

**The perp is your bet. The prediction market is your floor.**

Perps gave traders leverage and nothing to land on. Prediction markets gave traders a capped
loss and no leverage. desk.sol does what neither can alone: it puts the two in **one trade**.

You trade tokenized stocks with leverage on Phoenix perps. Next to your perp, desk.sol buys you
a prediction market on one question: *"Will AMD touch $420.92 before the window ends?"* That
level is your liquidation. YES costs a few cents. If a wick takes you out, the market resolves
YES and the money lands in your wallet. You don't file a claim. Nobody approves it. Nobody can
say no.

And it can't miss. Before desk.sol sells you a refund, the router runs your perp's own
liquidation math on-chain and checks that every price that could liquidate you resolves the market
YES. If it can't, the trade doesn't happen. **Liquidated means touched. Touched means paid.**

| NVDA Up 10×, $100 | Plain perp | desk.sol |
|---|:---:|:---:|
| **Worst case** | −$100 | **−$43**, shown before you sign |

The people selling those refunds are tokenized-stock holders, earning from a hedged vault. Their
balance never sits idle: it backs other traders' worst case, and it's margin for their own perp.
One balance that holds, earns, backs refunds and trades.

---

## Problem

You were right about the trade. NVDA closed higher. But at 3 a.m., while Nasdaq slept, one thin
print dragged the perp through your liquidation price, and by the time the market woke up your
position was gone. Not reduced. **Gone.** Your margin went to the exchange, and you got a
notification.

That isn't a rare accident. It's how perps work:

- **$344M** taken from retail by forced liquidations on Hyperliquid's ten biggest markets in 2026
  (AFT). Not a dollar of it came back.
- **One share.** That's all it took on trade.xyz in July: a single off-hours SK hynix print sent
  the perp down ~18% and liquidated **$57.4M** of longs in seconds.
- **"Not a precedent."** That's what trade.xyz said when it paid those traders back by hand. The
  refund was a favor, and the favor came with a warning not to expect another.
- **Insurance funds protect the exchange.** They exist so the venue survives your liquidation.
  Nothing on any venue exists so that *you* do.

Meanwhile the people holding tokenized stocks earn almost nothing: the average NVDAx holder has
about **$519** sitting there at **~2%**. To trade it with leverage, they sell it, or wire USDC to
someone else's app and start over.

Traders lose everything to a wick nobody can see coming. Holders earn nothing on what they own.
desk.sol fixes both with one trade.

---

## Market

| **~543,000** | **~$607M** | **Sep 2026** | **Ondo · Backpack** |
|:---:|:---:|:---:|:---:|
| German retail traders using turbos: leverage with a known worst case (BaFin) | tokenized stocks on Solana, across ~1.89M holder addresses | Polymarket launches perps; Kalshi runs them as a separate account | already take tokenized stocks as margin. Phoenix: planned |

---

## Features

| Feature | |
|---|---|
| **Trade with the refund on** | Perp + prediction market, one signature, worst case on the button |
| **Protect** | Add a refund to a trade you already have. Your position stays yours |
| **59 Phoenix markets** | Nvidia, Tesla, AMD, gold, oil, FX. Live Phoenix price, every day |
| **This week** | Earnings and macro moments. Pick a side, max loss on the button |
| **Import from Phoenix** | See your live Phoenix perps and their liquidation prices *(read-only)* |
| **Earn** | Deposit a tokenized stock. Hedged, sells the refunds, earns premiums + funding *(backtest 52–95% APY, a model)* |
| **Trade from Earn** | Your Earn balance is your margin. Vault lends up to 85%. **$0 USDC.** Loss paid in your own shares |

> **Liquidated means touched. Touched means paid.** The router checks on-chain that every price
> that could liquidate you resolves the market YES, or the trade reverts.

**A full run on devnet** · AMD · 2026-12-06

[Open 3×](https://explorer.solana.com/tx/Vhyv99JUi1bneofm2zcGsByTJriJdCXpRvoUuH1cuS3WjDwgAiMRVioaS1nA6x364SKJi2iEtX2MDfNZpZgM8pG?cluster=devnet) → [Protect, $0.28](https://explorer.solana.com/tx/57YbTZSVzDTcmxd3jf2ygtPkLoB4WJUkP3u6Ra9zXWGJZbMhCQsHabQAh8Ggn8YMSoj3FkMFtAPRRWnYihDpDMFy?cluster=devnet) → [Liquidated at $317.69](https://explorer.solana.com/tx/2kDaaaqTwuqF3LBCaWGBURedvRXCVUwjD95Us22FHtZFSu33PUbTEYBgLgd4HHbdZC1dUoaQrUFpbfu8PRnnhcTA?cluster=devnet) → [**Paid $11.98**](https://explorer.solana.com/tx/2nWvBjZZ5LrvzmwJxPyyoQ8TtFTwMdozP5nsBZiCToPSY2bgM3EjnUeTREdWRf8Jk568mzFic69T3GHu3tKmNhQj?cluster=devnet)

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
