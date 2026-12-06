<div align="center">

<img src="frontend/public/brand/hero.png" alt="desk.sol" width="100%" />

# desk.sol

### Get liquidated. Get paid.

Leverage on stocks. Every perp comes with a prediction market on its own liquidation.

`Solana` · `Phoenix perps` · `pm-AMM prediction markets` · `Anchor` · `devnet`

</div>

---

## One trade

> Long **AMD 3×**, $20. Tap **Protect**.
> You get YES on *"Will AMD touch $420.92?"* for **$0.28**.
> AMD crashes. You're liquidated.
> The market resolves YES. **$11.98** hits your wallet.

No claim. No approval. Real devnet run, links [below](#proof).

---

## The idea

**The perp is your bet. The prediction market is your floor.**

```
NVDA Up 10×, $100      Plain perp   desk.sol
Worst case             −$100        −$43   (shown on the button)
```

Before selling a refund, the router checks on-chain that every price that could liquidate you
resolves the market YES. If not, it reverts. **Liquidated means touched. Touched means paid.**

---

## Built for stocks

59 Phoenix markets (Nvidia, Tesla, gold, oil, FX), every day of the week. Off-hours is when stock
perps wick: one SK hynix share once liquidated **$57.4M** of longs in seconds.

**Trade with the refund on** · **Protect** an open trade · plain perps · **This week** earnings
moments · import your **Phoenix** positions (read-only).

---

## Who pays: stock holders

Holders put stock into **Earn**. The vault shorts the same amount, so price moves cancel, and
sells the refunds. They earn the premiums plus funding (90-day backtest: 52–95% APY, a model,
`docs/s5-apy.md`).

**And their balance is their margin.** Lock Earn shares, the vault lends, go long or short on a
second perp. **$0 USDC.** A loss is paid in your own shares, never more than the loan.

```
$1,000 NVDAx earning → Long 5×, $200 margin
Locked ~$240 · Vault lends $200.50 · You pay $0
+10% → +$99 to you      −10% → ~$100 of your shares burned
```

---

## How a refunded trade works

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

## Proof

**The refund, on devnet** (`services/workers/src/hours/cover-e2e.ts`, 2026-12-06):

| Step | Result | Transaction |
|---|---|---|
| Open a plain 3× perp, no refund | entry $447.77 · liquidation $320.90 | [`Vhyv99JU…`](https://explorer.solana.com/tx/Vhyv99JUi1bneofm2zcGsByTJriJdCXpRvoUuH1cuS3WjDwgAiMRVioaS1nA6x364SKJi2iEtX2MDfNZpZgM8pG?cluster=devnet) |
| Protect it afterwards | paid **$0.28** for **$11.98** of YES · level $420.92 · I2 passed on-chain | [`57YbTZSV…`](https://explorer.solana.com/tx/57YbTZSVzDTcmxd3jf2ygtPkLoB4WJUkP3u6Ra9zXWGJZbMhCQsHabQAh8Ggn8YMSoj3FkMFtAPRRWnYihDpDMFy?cluster=devnet) |
| Crash + liquidation (outside the router) | price $317.69 → position liquidated | [`2kDaaaqT…`](https://explorer.solana.com/tx/2kDaaaqTwuqF3LBCaWGBURedvRXCVUwjD95Us22FHtZFSu33PUbTEYBgLgd4HHbdZC1dUoaQrUFpbfu8PRnnhcTA?cluster=devnet) |
| Window ends, market resolves, `claim_cover` | **$11.976076 paid**, exactly the YES bought | [`2nWvBjZZ…`](https://explorer.solana.com/tx/2nWvBjZZ5LrvzmwJxPyyoQ8TtFTwMdozP5nsBZiCToPSY2bgM3EjnUeTREdWRf8Jk568mzFic69T3GHu3tKmNhQj?cluster=devnet) |


Tested over 1,000+ cases, in LiteSVM against the real pm-AMM, and on devnet. Trading from Earn
is deployed and tested in LiteSVM (`trade_from_earn`); its devnet run is next.

---

## Why Solana

This product is **atomic composability** made concrete: a perp position, an outcome-market buy
and a safety proof that reads one program's state to authorize a trade on another, **in one
transaction**, or nothing happens.

- **One signature.** Open a perp and buy its liquidation market together. If either leg or the
  I2 proof fails, both revert.
- **Programs read each other's state.** `protect_position` reads a perp position's margin,
  size and entry directly from the perp program's account. No oracle, no off-chain attestation.
- **Fast markets.** Refund windows are minutes-to-hours long; pm-AMM was designed for exactly
  these short-lived outcome markets.
- **Prices from Phoenix.** Markets settle on the same Phoenix mark the perp uses, relayed
  on-chain every few seconds.

---

## Architecture

```mermaid
flowchart LR
    subgraph onchain["Solana devnet"]
        router["desk_router: refunded trades, covers, I2"]
        perpsim["desk_perp_sim: Phoenix-priced perps"]
        pmamm["pm-AMM: touch markets"]
        vault["desk_vault: hedged stock vault"]
        spot["desk_spot: test stock tokens"]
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
| `desk_vault` | `HB4DGRJw3Bxgemg9Zc74fgw8EiKQzPyBaXi7azPsNpUy` | Stock deposits, hedged short, funding, seeds refund markets, lends margin against Earn shares |
| `desk_spot` | `Cmk8HfFGD4wBNaFJtKGVns4ziAmLRo4bHnKPftSgHkNp` | Test stock tokens (the way into the vault on devnet) |
| pm-AMM | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` | Prediction markets (not ours) |

**Workers:** price relay (Phoenix → chain), market creator, resolver (replays every price post
against the rule), hour/refund/**cover** claimers, keeper closes, and an invariant checker that
recomputes I1–I3 and the vault's books every tick.

---

## Repo map

```
programs/
  desk_router/        Anchor: open, register_refunded_trade, protect_position, claims
    src/instructions/cover.rs     ← "protect any position"
    tests/litesvm.rs              ← real pm-AMM in LiteSVM
  desk_perp_sim/      Phoenix-priced perp simulator
  desk_vault/         hedged holder vault
  desk_spot/          test stock tokens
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
