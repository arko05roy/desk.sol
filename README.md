<div align="center">

<img src="frontend/public/brand/hero.png" alt="desk.sol" width="100%" />

# desk.sol

### Your stocks earn. And they're your margin.

**Put a stock to Earn and it's hedged and earning funding. Want to trade? Go long or short
straight from that balance, with no USDC. The vault lends the margin against your shares.**
And if a wick liquidates you, a prediction market pays you back. Enforced on-chain.

`Solana` · `Phoenix perps` · `pm-AMM prediction markets` · `Anchor` · `devnet`

</div>

---

## The 10-second version

Your Earn balance is a stock **plus a short perp on the same stock**, so price moves cancel and it
earns funding. desk.sol lets you open **a second perp on top of it**:

> *Lock some Earn shares. The vault lends you the margin. Go long or short.*

```
You have $1,000 of NVDAx earning.  Long NVDA 5x, $200 margin.

  Locked from Earn   ~$240 of shares   (still hedged, still earning)
  Vault lends        $200.50           (margin + fee, up to 85% of what's locked)
  USDC from you      $0

  NVDA +10%  →  +$99 to your wallet, shares back in Earn
  NVDA −10%  →  ~$100 of your locked shares burned, the rest back
  Liquidated →  at most the loan, paid in your own shares. Nobody else's.
```

**Why it holds together:** the shares you lock are hedged by the first perp, so they keep their
value while the second perp trades. The loan is always smaller than what's locked, and your
trade is isolated, so it can never lose more than the loan.

---

## Why this needs to exist

**Stock tokens sit idle.** The average NVDAx holder has about $519 in it (CoinShares, Jul 2026),
and the yield on offer is around 2% (lending-based vaults). To trade it, you sell it or bring
USDC somewhere else.

- **Stocks as margin is where perps are heading.** Ondo Perps and Backpack (17 stocks and ETFs)
  accept them; Phoenix has said tokenized-stock margin is planned, not shipped.
- **Yield-bearing margin works.** Drift accepts syrupUSDC as margin and the yield keeps running.
- **Nobody does it for a hedged stock.** desk.sol's Earn shares are hedged, so they make
  steadier collateral than the bare stock, and they keep earning while you trade.

**And when a trade goes wrong,** liquidations are the single most painful moment in perps, and today the only "refund" is a
company deciding to be nice:

- **Retail lost $344M** to forced liquidations on Hyperliquid's ten biggest markets (AFT, 2026).
  None of it came back.
- **When a venue *does* pay people back, it's manual and one-off.** After bad wicks on
  pre-IPO perps (SpaceX on Ventuals in May, SK hynix on trade.xyz in July), traders were
  compensated by hand days later, explicitly *"not a precedent."*
- **Traders already pay for this.** Nexus Mutual's leveraged-liquidation cover and Germany's
  turbo certificates (~543,000 retail users, BaFin) exist because people want leverage *with a
  known floor*.

desk.sol turns "maybe the venue refunds you" into **a market that has to pay**.

---

## What you can do

| | What it is | Who it's for |
|---|---|---|
| **1. Earn** | Deposit a stock. The vault holds it, shorts the same amount (so price moves cancel), and backs the refund markets. Holders earn the refund premiums plus funding. | Stock holders who want yield without price risk |
| **2. Trade from your Earn balance** | Tap **Trade** on the vault. Lock some Earn shares and the vault lends you the margin (up to 85% of what you lock) for a long or short. **No USDC needed.** Profit goes to your wallet; a loss is paid in the locked shares, never more than the loan. The locked shares keep earning. | Holders who want to trade without selling |
| **3. Buy perps** | Go Up or Down with leverage on 59 Phoenix markets (US stocks, gold, oil, FX), every day of the week, straight from desk.sol. A plain perp, your leverage, your call. | Anyone who wants leverage |
| **4. Trade with the refund on** | Flip **"Refund if liquidated"** and the desk sizes your leverage so liquidation sits at the refund level. Perp + prediction market, **one signature**. | Traders who want leverage with a worst case |
| **5. Protect a position you already have** | Already in a trade? Tap **Protect**. desk.sol checks your position's own liquidation price on-chain and sells you its liquidation market. Your position is never touched: it stays yours. | Anyone already holding a perp |
| **6. Import your Phoenix perp** | Paste your wallet and desk.sol pulls in your live Phoenix positions with their liquidation prices, from Phoenix's public trader-state API. *Read-only today; protecting them goes live with mainnet routing.* | Traders already on Phoenix, Solflare or Decrypt |

---

## A trade, start to finish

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

**The guarantee (invariant I2): liquidated ⇒ touched ⇒ paid.**
Before any refund is sold, the router runs the simulator's *own* liquidation math one price
tick beyond the refund level and requires the position to still be safe there. Liquidation is
monotone in price, so **every price that can liquidate you is a price that resolves the market
YES.** If the check fails, the whole transaction reverts and nothing is charged.

This is checked:
- exhaustively in a unit test over a grid of leverage × maintenance margin × size × entry × level
  (`passing_check_means_no_liquidation_inside_level`, >1,000 passing cases, every price step scanned);
- end-to-end in LiteSVM against the **real pm-AMM program dumped from devnet**;
- live on devnet (below).

---

## Proven on devnet

**Trade from Earn** is deployed to devnet (`desk_vault`, 2026-12-07) and tested in LiteSVM
(`trade_from_earn`): a 5x long up 10% paid $99 to the wallet; a 10x long liquidated by a
stranger burned only the trader's locked shares, and the other depositor's balance held within
0.5%. A devnet run of it is next.


The v4 gate (`services/workers/src/hours/cover-e2e.ts`), run 2026-12-06 on AMD:

| Step | Result | Transaction |
|---|---|---|
| Open a plain 3× perp, no refund | entry $447.77 · liquidation $320.90 | [`Vhyv99JU…`](https://explorer.solana.com/tx/Vhyv99JUi1bneofm2zcGsByTJriJdCXpRvoUuH1cuS3WjDwgAiMRVioaS1nA6x364SKJi2iEtX2MDfNZpZgM8pG?cluster=devnet) |
| Protect it afterwards | paid **$0.28** for **$11.98** of YES · level $420.92 · I2 passed on-chain | [`57YbTZSV…`](https://explorer.solana.com/tx/57YbTZSVzDTcmxd3jf2ygtPkLoB4WJUkP3u6Ra9zXWGJZbMhCQsHabQAh8Ggn8YMSoj3FkMFtAPRRWnYihDpDMFy?cluster=devnet) |
| Crash + liquidation (outside the router) | price $317.69 → position liquidated | [`2kDaaaqT…`](https://explorer.solana.com/tx/2kDaaaqTwuqF3LBCaWGBURedvRXCVUwjD95Us22FHtZFSu33PUbTEYBgLgd4HHbdZC1dUoaQrUFpbfu8PRnnhcTA?cluster=devnet) |
| Window ends, market resolves, `claim_cover` | **$11.976076 paid**, exactly the YES bought | [`2nWvBjZZ…`](https://explorer.solana.com/tx/2nWvBjZZ5LrvzmwJxPyyoQ8TtFTwMdozP5nsBZiCToPSY2bgM3EjnUeTREdWRf8Jk568mzFic69T3GHu3tKmNhQj?cluster=devnet) |

$0.28 in, **$11.98 back** when the wick came. No user action after the first signature.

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

## Earn: your balance, your margin

Refund markets need someone to sell the protection. On desk.sol it's **stock holders**:

1. Deposit a stock token.
2. The vault shorts the same amount on the perp, so the position is hedged and price moves cancel.
3. The vault seeds the refund markets and earns the premiums, plus funding on the short.
4. **Your Earn balance doubles as margin.** Lock shares, the vault lends the margin, and you go
   long or short on the same stock. Because the shares are hedged, they hold their value while
   you trade, so the loan is always covered. A loss burns your locked shares, not anyone else's.

**90-day backtest** on public Phoenix data (`docs/s5-apy.md`, a model, not a promise):

| | TSLA | MU | NVDA | GOOGL | AMZN |
|---|---:|---:|---:|---:|---:|
| Backtest APY | 95.4% | 66.6% | 62.6% | 54.9% | 52.0% |

The assumptions and what's *not* counted are spelled out in the doc.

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

**desk.sol** · Your stocks earn, and they're your margin. Settled on Solana.

</div>
