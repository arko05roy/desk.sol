<div align="center">

<img src="frontend/public/brand/hero.png" alt="desk.sol" width="100%" />

# desk.sol

### Get liquidated. Get paid.

Leverage on stocks, where every perp comes with a prediction market on its own liquidation.

`Solana` · `Phoenix perps` · `pm-AMM prediction markets` · `Anchor` · `devnet`

</div>

---

## One trade, start to finish

This happened on Solana devnet on 2026-12-06. Links below.

1. You go **long AMD at 3×** with **$20**. Liquidation sits at **$320.90**.
2. You tap **Protect**. desk.sol buys you a prediction market on one question:
   **"Will AMD touch $420.92 before the window ends?"**
3. YES costs you **$0.28**. It pays **$11.98** if the answer is yes.
4. AMD crashes to **$317.69**. Your perp is liquidated.
5. The window ends. The market resolves **YES**. **$11.98 lands in your wallet.**

After that you did nothing. Nobody filed a claim and nobody approved it.

---

## The idea

**Perps** give you leverage, and one wick can take everything.
**Prediction markets** cap what you can lose, and give you no leverage.

desk.sol puts both in one trade. The perp is your bet. The prediction market is your floor.
You see the worst case before you sign:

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

### Why it always pays

The refund only works if *liquidated* always means *touched*. So before it sells you one, the
router runs the perp's own liquidation math one price tick past the refund level, on-chain. If
any price could liquidate you without resolving the market YES, the transaction reverts and you
pay nothing.

**Liquidated means touched. Touched means paid.**

---

## Built for stocks

desk.sol trades **59 Phoenix markets**: Nvidia, Tesla, AMD, gold, oil, FX. Prices are the live
Phoenix mark, and you can trade every day of the week.

That's where liquidations hurt most. When Nasdaq is closed, stock perps follow thin off-hours
prints. In July, one share printed off-hours took SK hynix down ~18% on trade.xyz and liquidated
**$57.4M** of longs in seconds. trade.xyz paid people back by hand and called it *"not a
precedent."* On desk.sol, the refund is a market that has to pay.

What you can do:

- **Trade with the refund on.** Pick a stock, a side and leverage. Perp + prediction market,
  one signature.
- **Protect a trade you already have.** Tap **Protect**. desk.sol reads your position's
  liquidation price on-chain and sells you its market. The position stays yours.
- **Trade plain perps.** No refund, your call.
- **Trade "This week".** Earnings and macro moments, like "NVDA reports Wednesday". Pick a side,
  max loss on the button.
- **Import your Phoenix positions.** Paste a wallet and see your live Phoenix perps with their
  liquidation prices. *Read-only until mainnet routing.*

---

## Who pays the refund: stock holders

Every refund market needs a seller. On desk.sol it's people who hold the stock.

They deposit it into **Earn**. The vault keeps the stock and **shorts the same amount**, so price
moves cancel out. Then it sells the refunds and earns the premiums, plus funding on the short.

**90-day backtest** on public Phoenix data (`docs/s5-apy.md`, a model, not a promise):

| | TSLA | MU | NVDA | GOOGL | AMZN |
|---|---:|---:|---:|---:|---:|
| Backtest APY | 95.4% | 66.6% | 62.6% | 54.9% | 52.0% |

The assumptions and what's *not* counted are spelled out in the doc.


### And their balance is their margin

An Earn balance is a stock plus a short perp, so it holds its value. That makes it good margin
for a second perp. Lock some Earn shares, the vault lends the margin, go long or short.
**No USDC needed.**

```
$1,000 of NVDAx earning  →  Long NVDA 5×, $200 margin

  Locked from Earn   ~$240 of shares   (still hedged, still earning)
  Vault lends        $200.50           (margin + fee, up to 85% of what's locked)
  USDC from you      $0

  NVDA +10%  →  +$99 to your wallet, shares back in Earn
  NVDA −10%  →  ~$100 of your locked shares burned, the rest back
```

Your trade is its own isolated perp, so it can't lose more than the loan. The loan is always
smaller than what you locked, and a loss is paid in your shares, never anyone else's.

So the same person can hold a stock, earn on it, back other traders' refunds, and trade it with
leverage, from one balance.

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


**The guarantee** is checked three ways: a unit test over a grid of leverage × maintenance margin
× size × entry × level (>1,000 cases, every price step scanned), LiteSVM against the real pm-AMM
program dumped from devnet, and the devnet run above.

**Trading from Earn** is deployed to devnet and tested in LiteSVM (`trade_from_earn`): a 5× long
up 10% paid $99 to the wallet, and a 10× long liquidated by a stranger burned only that trader's
locked shares. The other depositor's balance held within 0.5%.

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
