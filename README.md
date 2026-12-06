<div align="center">

<img src="frontend/public/brand/hero.png" alt="desk.sol" width="100%" />

# desk.sol

### Perps and prediction markets, in one trade.

**Trade stocks with leverage on Phoenix perps. Every trade can carry a prediction market on its
own liquidation, so if a wick takes you out, the market pays you back.**
And if you hold the stock, your hedged balance is your margin.

`Solana` · `Phoenix perps` · `pm-AMM prediction markets` · `Anchor` · `devnet`

</div>

---

## The judges' question, answered first

> *"Could this be a real product that people will actually use?"*

| You're looking for | Where it is |
|---|---|
| **A real user with a real problem** | Leveraged stock traders get wiped by wicks. On trade.xyz, one share printed off-hours took SK hynix down ~18% and liquidated **$57.4M** across 960 longs in seconds (Jul 2026). [Why this needs to exist](#why-this-needs-to-exist) |
| **A working end-to-end demo** | On devnet: open a perp, protect it, crash it, get paid. **$0.28 in, $11.98 back**, four transaction links. [Proven on devnet](#proven-on-devnet) |
| **A reason it's on Solana** | The perp, the prediction-market buy and the on-chain proof that they line up happen in **one transaction**, or nothing does. [Why Solana](#why-solana) |
| **Execution** | 4 Anchor programs, the real pm-AMM program tested in LiteSVM, an exhaustive check that "liquidated" always means "paid", workers that replay every price. |

Everything here was built during the hackathon (first commit 2026-12-03).

**The 3-part story, in the order you'll see it:**
1. **Perps, with a refund that's a prediction market.** The core. Perps for the leverage,
   prediction markets for the floor.
2. **On stocks.** Nvidia, Tesla, gold, oil on Phoenix prices, every day of the week, including
   the hours when the stock market is shut and wicks are worst.
3. **The vault.** Stock holders back the refunds and earn for it, and their balance doubles as
   margin for their own perp: a perp on top of a perp.

---

# 1 · Perps that pay you back

## The 10-second version

A perp gives you leverage, and one wick can wipe you out.
desk.sol attaches a **prediction market on your own liquidation** to the trade:

> *"Will NVDA touch $120.92 before 12:00?"*

You buy **YES** for a few cents on the dollar. If the wick comes and you're liquidated, the market
resolves YES and the payout lands in your wallet. **Nobody files a claim. Nobody approves it.**
The program refuses to sell you a refund that could fail to pay.

```
NVDA  Up 10×   $100 in

  Plain perp                    desk.sol
  ───────────                   ─────────────────────────
  Liquidated → −$100            Liquidated → −$100
                                Refund     → +$60  (paid by the market)
                                Cost       → −$3
                                ─────────────────────────
  Worst case: −$100             Worst case: −$43, shown on the button
```

## Why this needs to exist

Liquidations are the single most painful moment in perps, and today the only "refund" is a
company deciding to be nice:

- **Retail lost $344M** to forced liquidations on Hyperliquid's ten biggest markets (AFT, 2026).
  None of it came back.
- **When a venue *does* pay people back, it's manual and one-off.** After the SK hynix wick in
  July, trade.xyz paid traders back by hand and called it *"not a precedent."*
- **Traders already pay for this.** Nexus Mutual's leveraged-liquidation cover and Germany's
  turbo certificates (~543,000 retail users, BaFin) exist because people want leverage *with a
  known floor*.
- **Insurance funds protect the exchange, not you.** We looked: no venue refunds the trader.

desk.sol turns "maybe the venue refunds you" into **a market that has to pay**.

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

The v4 gate (`services/workers/src/hours/cover-e2e.ts`), run 2026-12-06 on AMD:

| Step | Result | Transaction |
|---|---|---|
| Open a plain 3× perp, no refund | entry $447.77 · liquidation $320.90 | [`Vhyv99JU…`](https://explorer.solana.com/tx/Vhyv99JUi1bneofm2zcGsByTJriJdCXpRvoUuH1cuS3WjDwgAiMRVioaS1nA6x364SKJi2iEtX2MDfNZpZgM8pG?cluster=devnet) |
| Protect it afterwards | paid **$0.28** for **$11.98** of YES · level $420.92 · I2 passed on-chain | [`57YbTZSV…`](https://explorer.solana.com/tx/57YbTZSVzDTcmxd3jf2ygtPkLoB4WJUkP3u6Ra9zXWGJZbMhCQsHabQAh8Ggn8YMSoj3FkMFtAPRRWnYihDpDMFy?cluster=devnet) |
| Crash + liquidation (outside the router) | price $317.69 → position liquidated | [`2kDaaaqT…`](https://explorer.solana.com/tx/2kDaaaqTwuqF3LBCaWGBURedvRXCVUwjD95Us22FHtZFSu33PUbTEYBgLgd4HHbdZC1dUoaQrUFpbfu8PRnnhcTA?cluster=devnet) |
| Window ends, market resolves, `claim_cover` | **$11.976076 paid**, exactly the YES bought | [`2nWvBjZZ…`](https://explorer.solana.com/tx/2nWvBjZZ5LrvzmwJxPyyoQ8TtFTwMdozP5nsBZiCToPSY2bgM3EjnUeTREdWRf8Jk568mzFic69T3GHu3tKmNhQj?cluster=devnet) |

$0.28 in, **$11.98 back** when the wick came. No user action after the first signature.

---

# 2 · On stocks

Perps on crypto are a crowded room. desk.sol's markets are **59 Phoenix markets: US stocks,
gold, oil and FX**, priced by the live Phoenix mark and open every day of the week.

That's exactly where a refund matters most. When Nasdaq is closed, a stock perp's price follows
thin off-hours prints, and that's when the wicks happen (SK hynix, above; weekend cascades on
other venues). The refund is priced from the same Phoenix feed and settles on it.

| | What it is |
|---|---|
| **Buy perps** | Up or Down with leverage on any of the 59 markets. Plain perp, your call. |
| **Trade with the refund on** | Flip **"Refund if liquidated"** and the desk sizes your leverage so liquidation sits at the refund level. Perp + prediction market, **one signature**. |
| **Protect a position you already have** | Tap **Protect** on an open trade. desk.sol reads your position's liquidation price on-chain and sells you its liquidation market. Your position isn't touched. |
| **This week** | Earnings and macro moments on the calendar ("NVDA reports Wednesday"): pick a side, max loss on the button, settles itself. |
| **Import your Phoenix perp** | Paste a wallet, see your live Phoenix positions and their liquidation prices (Phoenix trader-state API). *Read-only until mainnet routing.* |

---

# 3 · The vault: who pays, and a perp on a perp

Refund markets need someone on the other side. On desk.sol it's **stock holders**.

**Earn.** Deposit a stock. The vault holds it and **shorts the same amount** on the perp, so
price moves cancel. It seeds the refund markets and earns the premiums, plus funding on the
short.

**90-day backtest** on public Phoenix data (`docs/s5-apy.md`, a model, not a promise):

| | TSLA | MU | NVDA | GOOGL | AMZN |
|---|---:|---:|---:|---:|---:|
| Backtest APY | 95.4% | 66.6% | 62.6% | 54.9% | 52.0% |

**Trade from Earn: a perp on top of the perp.** Because an Earn balance is hedged, it holds its
value, which makes it good margin. Lock some Earn shares, the vault lends you the margin (up to
85% of what you lock), and you go long or short. **No USDC needed.**

```
You have $1,000 of NVDAx earning.  Long NVDA 5×, $200 margin.

  Locked from Earn   ~$240 of shares   (still hedged, still earning)
  Vault lends        $200.50           (margin + fee, ≤ 85% of what's locked)
  USDC from you      $0

  NVDA +10%  →  +$99 to your wallet, shares back in Earn
  NVDA −10%  →  ~$100 of your locked shares burned, the rest back
  Liquidated →  at most the loan, paid in your own shares. Nobody else's.
```

Your trade is its own isolated perp, so it can't lose more than the loan, and the loan is always
smaller than what you locked. Phoenix has said stock margin is *planned*; Ondo and Backpack take
bare stocks; nobody takes a **hedged** stock that keeps earning while you trade.

Deployed to devnet (`desk_vault`, 2026-12-07) and tested in LiteSVM (`trade_from_earn`): a 5×
long up 10% paid $99 to the wallet; a 10× long liquidated by a stranger burned only the trader's
locked shares, and the other depositor's balance held within 0.5%. A devnet run is next.

---

## Questions we'd ask if we were judging

**"Isn't this just insurance?"** No insurer, no claims desk, no one deciding. It's a prediction
market with one question, "did price touch this level?", priced by an AMM and settled by the
Phoenix price. Anyone can see the market.

**"Why not just a stop-loss?"** A stop-loss sells into the wick and slips through gaps. The
refund pays a fixed amount the moment the level is touched, however far through it price goes.

**"What if price touches the level but I'm not liquidated?"** You still get paid. The market asks
about the touch, not your account. We'd rather over-pay than under-pay.

**"What if I'm liquidated but the market doesn't pay?"** It can't happen by construction. Before
selling a refund, the router checks on-chain that every price that could liquidate you resolves
the market YES. If not, the transaction reverts. Tested over 1,000+ cases and live on devnet.

**"Who's on the other side, and why would they do it?"** Stock holders in the vault, hedged so
price doesn't hurt them, earning the refund premiums plus funding. And now their balance is also
their margin, which is a reason to keep it there.

**"Phoenix doesn't have a devnet. Is this real Phoenix?"** Prices, markets and trader state are
real Phoenix (mainnet API). The perp itself runs on our Phoenix-priced simulator on devnet. Mainnet
routing to real Phoenix positions is the next step, and it's why **Protect** works on a position
you already hold: it only needs to read the position, not own it.

**"Would people actually use it?"** People pay for leverage with a floor today (543,000 German
turbo users; Nexus Mutual's liquidation cover). Stock holders earn ~2% on idle stock tokens today.
desk.sol gives the first group a floor and the second a yield and a margin account.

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

**desk.sol** · Your stocks earn, and they're your margin. Settled on Solana.

</div>
