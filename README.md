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

desk.sol lets you trade tokenized stocks with leverage on Phoenix perps. Every perp can carry a
prediction market on its own liquidation: *"Will AMD touch $420.92 before the window ends?"*
You buy YES for a few cents. If a wick liquidates you, the market resolves YES and pays you.
No claim, no approval.

```
NVDA Up 10×, $100      Plain perp   desk.sol
Worst case             −$100        −$43   (shown on the button)
```

The sellers are tokenized-stock holders in a hedged vault, and that same balance is their
margin for a perp of their own.

---

## Problem

- **Liquidation takes everything.** Retail lost **$344M** to forced liquidations on
  Hyperliquid's ten biggest markets (AFT, 2026). None of it came back.
- **Tokenized-stock perps wick off-hours.** When Nasdaq is closed, prices follow thin prints.
  One SK hynix share took its perp down ~18% on trade.xyz and liquidated **$57.4M** of longs in
  seconds (Jul 2026).
- **Refunds are favors.** trade.xyz paid people back by hand and called it *"not a precedent."*
  Insurance funds protect the exchange, not the trader.
- **Tokenized stocks sit idle.** The average NVDAx holder has ~$519 in it, earning ~2%. To trade
  it with leverage, you sell it or bring USDC somewhere else.

---

## Market

- **People already pay for a floor.** ~543,000 German retail traders use turbo certificates,
  leverage with a known worst case (BaFin). Nexus Mutual sells leveraged-liquidation cover.
- **Tokenized stocks on Solana:** ~$607M supply across ~1.89M holder addresses; xStocks alone
  has 57k+ holders and $3B on-chain volume.
- **Perps and prediction markets are merging.** Polymarket launched perps (Sep 2026); Kalshi
  runs perps next to its markets, as a separate account.
- **Tokenized stocks as margin is where venues are heading.** Ondo and Backpack take them;
  Phoenix has said it's planned.

---

## Features

| | What it does |
|---|---|
| **Trade with the refund on** | Pick a tokenized stock, a side and leverage. Perp + prediction market in **one signature**. The worst case is on the button. |
| **Protect** | Already in a trade? Tap **Protect**. desk.sol reads your position's liquidation price on-chain and sells you its market. The position stays yours. |
| **59 Phoenix markets** | Nvidia, Tesla, AMD, gold, oil, FX, at the live Phoenix price, every day of the week. |
| **This week** | Earnings and macro moments ("NVDA reports Wednesday"): pick a side, max loss on the button. |
| **Import from Phoenix** | Paste a wallet, see your live Phoenix perps and their liquidation prices. *Read-only until mainnet routing.* |
| **Earn** | Deposit a tokenized stock. The vault shorts the same amount so price moves cancel, sells the refunds, and earns the premiums plus funding (90-day backtest 52–95% APY, a model, `docs/s5-apy.md`). |
| **Trade from Earn** | Your Earn balance is your margin: lock shares, the vault lends up to 85%, go long or short on a second perp. **$0 USDC.** A loss is paid in your own shares, never more than the loan. |

**Liquidated means touched. Touched means paid.** Before selling a refund, the router checks
on-chain that every price that could liquidate you resolves the market YES. If not, it reverts.

**A full run on devnet** (2026-12-06, AMD):

| Step | Result | Transaction |
|---|---|---|
| Open a plain 3× perp, no refund | entry $447.77 · liquidation $320.90 | [`Vhyv99JU…`](https://explorer.solana.com/tx/Vhyv99JUi1bneofm2zcGsByTJriJdCXpRvoUuH1cuS3WjDwgAiMRVioaS1nA6x364SKJi2iEtX2MDfNZpZgM8pG?cluster=devnet) |
| Protect it afterwards | paid **$0.28** for **$11.98** of YES · level $420.92 · I2 passed on-chain | [`57YbTZSV…`](https://explorer.solana.com/tx/57YbTZSVzDTcmxd3jf2ygtPkLoB4WJUkP3u6Ra9zXWGJZbMhCQsHabQAh8Ggn8YMSoj3FkMFtAPRRWnYihDpDMFy?cluster=devnet) |
| Crash + liquidation (outside the router) | price $317.69 → position liquidated | [`2kDaaaqT…`](https://explorer.solana.com/tx/2kDaaaqTwuqF3LBCaWGBURedvRXCVUwjD95Us22FHtZFSu33PUbTEYBgLgd4HHbdZC1dUoaQrUFpbfu8PRnnhcTA?cluster=devnet) |
| Window ends, market resolves, `claim_cover` | **$11.976076 paid**, exactly the YES bought | [`2nWvBjZZ…`](https://explorer.solana.com/tx/2nWvBjZZ5LrvzmwJxPyyoQ8TtFTwMdozP5nsBZiCToPSY2bgM3EjnUeTREdWRf8Jk568mzFic69T3GHu3tKmNhQj?cluster=devnet) |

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

### Why Solana

This product is **atomic composability** made concrete: a perp position, an outcome-market buy
and a safety check that reads one program's state to authorize a trade on another, **in one
transaction**, or nothing happens.

- **One signature.** Open a perp and buy its liquidation market together. If either leg or the
  I2 check fails, both revert.
- **Programs read each other's state.** `protect_position` reads a perp position's margin,
  size and entry directly from the perp program's account. No oracle, no off-chain attestation.
- **Fast markets.** Refund windows are minutes-to-hours long; pm-AMM was designed for exactly
  these short-lived outcome markets.
- **Prices from Phoenix.** Markets settle on the same Phoenix mark the perp uses, relayed
  on-chain every few seconds.

---

## Repo map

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

## Honest limits

- **Devnet, test USDC.** Phoenix has no devnet, so perps run on a simulator priced by the live
  Phoenix feed. Real Phoenix positions are shown read-only until mainnet routing.
- **The refund is a share of margin** (60% by default), not your whole loss. The worst case is
  shown before you sign.
- **A touch pays even without a liquidation.** The market asks "did price touch the level?",
  so if price touches it and recovers, you still get paid.
- **Windows end.** A refund covers one window (minutes to 4 hours); it doesn't renew yet.
- **Trading from Earn has one tail risk.** If the hedge itself fails or price gaps more than 15%
  while a trade is open, the locked shares can be worth less than the loan. The vault eats the
  gap and logs it on-chain as `bad_debt`. A liquidated trade is settled by tapping **Settle**
  (no keeper does it yet).

---

## What's next

- **Mainnet Phoenix routing:** protect real Phoenix positions in Solflare, the Phoenix app or anywhere else.
- **Rolling cover** that renews itself window after window.
- **Saved before liquidation:** a level set just above liquidation, with the payout topping up
  margin in the same transaction, so the wick never closes the trade.
- **Open liquidation markets** anyone can trade, so speculators fund other traders' cover.

---

<div align="center">

**desk.sol** · Perps that pay you back. Settled on Solana.

</div>
