# desk.sol: Product Requirements & Build Plan (Solana devnet v0)

> Source of truth for brand, copy and scope: `brand.md`. This PRD turns it into a build plan.
> Status: Phases A–E done in the repo (C2 vault funding open; E4 waits on hosting accounts) · Phase F built, awaiting the owner's manual check (§7 Phase F) · updated 2026-12-05 · Target: full event-trade loop live on **Solana devnet**, served serverless on Vercel Hobby.

---

## 0. Reality check from the docs (read first)

The docs were read on 2026-12-03. Four findings change the plan written in `brand.md`.

| # | Finding | Source | Impact |
|---|---|---|---|
| R1 | **Phoenix (Rise) has no devnet.** The API is `https://perp-api.phoenix.trade`, the RPC in its examples is mainnet, and the docs never mention devnet or testnet. The only local option is the `phoenix-rise-litesvm-test` crate. | docs.phoenix.trade/sdk/rise.md | On devnet we can't route to real Phoenix. We build a **Perp Venue adapter**: a devnet **mock perp program** (`desk_perp_sim`) behind the same interface as the mainnet Rise adapter. |
| R2 | **NVDA and AAPL are Cross margin, not Isolated.** The spec table lists NVDA 20× (Cross), AAPL 20× (Cross), ORCL 10×, MU 15×, and SPCX 15× (Cross). Isolated-only markets are GOLD, SILVER, COPPER, WTIOIL and the pre-IPO ANTHROPIC market. Rise still supports isolated **subaccounts** (index ≥1, max 1 position) on any market, through `place-isolated-market-order`. | docs.phoenix.trade/phoenix/real-world-assets/market-specs, /sdk/accounts.md | Correct brand.md §4 and §16.2. We isolate through **subaccounts**, not through isolated-only markets. Each event trade gets its own subaccount, so its max loss is bounded by the collateral transferred into it. |
| R3 | **There are two pm-AMM deployments.** Predict (`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`, same ID on devnet and mainnet, 2% fee on the USDC leg split 50/50 with the creator, TS SDK `@pm-amm/sdk`) and Mattdgn (`8V872cTK…MZNj`, 0% fees). | predict-pm-amm.dev, predict-pm-amm.dev/hackathon.md, github.com/Mattdgn/pm-amm | Use **Predict**. It is the one with the creator fee from our business model. |
| R5 | **Pyth Hermes needs a paid API key.** Since the Pyth Core upgrade on 2026-08-26, every Hermes price endpoint returns 401 without a key (free trial, then paid). Listing feeds is still keyless. | docs.pyth.network/pro/pyth-core-upgrade, checked 2026-12-04 | Breaks the "free, keyless" rule. **Decided 2026-12-04:** the sim is priced by a **price relay** that posts Phoenix mainnet mark prices on-chain, signed by an oracle key (§5.5, §6.1). The program keeps a Pyth path for later. |
| R6 | **Devnet only accepts SBPF v3 programs.** SIMD-0500 ("Disable deployment of SBPF v0, v1 and v2") went live on devnet in epoch 1224. Agave 3.x CLIs don't know the gate and reject v3 builds client-side. | `solana feature status` with CLI 4.4.2 | Build and deploy with Agave 4.4.2 (`solana_version` pinned in `Anchor.toml`), SBPF v3. Close leftover buffers after any failed deploy. |
| R4 | **The pm-AMM has no oracle, an unaudited program and a single upgrade key.** The market creator resolves each market after `endTs`, and markets must last at least 300 s. | predict-pm-amm.dev §7 | We run a **resolver service** that applies the published rule and publishes evidence (brand.md §14.3). We also cap trade size. |

Devnet collateral: Predict's mock USDC `mUSDC` (`3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ`, 6 decimals). Its faucet is `POST https://pm-amm-devnet.vercel.app/api/faucet {"wallet":…}` and gives 1,000 mUSDC once per hour. **On devnet both legs settle in mUSDC.**

---

## 1. Goal & success criteria (devnet v0)

**Goal:** a user with a devnet wallet can go through the whole loop (calendar → take an event trade → watch live → auto-settle → result card) with real on-chain transactions, and the max loss holds exactly.

**Production-grade from day 1.** Devnet is a settlement network, not a demo. The product ships with:
- **The full Phoenix market universe:** every equity and ETF perp Phoenix lists, which is 52 equity and ETF markets as of 2026-12-04. `desk_perp_sim` mirrors them with the same symbols, maximum leverage and margin parameters. Markets are loaded from Phoenix `GET /v1/view/exchange/markets` and re-synced every day, never hard-coded.
- **A real earnings calendar:** the next 8 weeks of earnings dates for all of those names, pulled automatically from free, keyless sources (see calendar-sync in §5.5). No hand-seeded or fake events, and no paid data.
- **Real prices:** the Phoenix mainnet mark price for every listed market, relayed on-chain to the devnet sim (R5). It is the same price the real venue uses, 24/7, including the after-hours moves earnings cause. A scripted price replay exists only in the e2e test environment, never in the user-facing deployment.
- **A production stack:** a real domain, TLS, uptime monitoring, error tracking, alerting, CI/CD, database backups, and staging and prod environments. The devnet status appears as one discreet "Test network" chip, not banners all over the app.

**Done when:**
1. The calendar shows every upcoming earnings event across the full market list. Each event has its expected move, its published resolution rule and a live max-loss quote.
2. "Take the trade" is **one wallet signature**. It opens the perp leg and buys protection atomically. If the transaction is too large, it becomes a v0 transaction with an ALT, and only then a 2-transaction bundle. See §6.4.
3. At window end, a keeper closes the perp leg, the resolver resolves the pm-AMM market and claims, and funds return to the user's wallet without user action.
4. On 100% of settled trades, `realized_loss ≤ max_loss`, checked by an invariant job.
5. An end-to-end devnet script runs 20 simulated trades over 4 events (with gaps up, gaps down and flat outcomes) and passes the invariant.

**Non-goals for v0:** mainnet, real Phoenix routing (we build the adapter and leave it feature-flagged off), local currency, reminders, Solflare-specific features, IPO and macro events.

---

## 2. The event trade, made precise

### 2.1 Inputs
- `moment_id`: for example, `ORCL-2026Q4-EARN`
- `side`: `UP` or `DOWN`
- `max_loss_usd`: the user picks a preset ($10, $25, $50, $100) or a custom amount, capped per §2.5

### 2.2 Legs
1. **Perp leg.** An isolated subaccount position on the underlying.
   - `margin = M` (USDC moved into the subaccount)
   - `notional = N`
   - `leverage = N / M`, chosen so that the liquidation distance is greater than `k × expected_move`, with default `k = 1.5`.
   - Because the subaccount holds only `M`, the most the perp leg can lose is `M`. **This is the hard cap.**
2. **Protection leg.** A pm-AMM market: "Will {TICKER} close the window beyond {gap threshold} against {side}?"
   - We create one market per moment per direction: `GAP_DOWN_X%` and `GAP_UP_X%`.
   - An UP trade buys YES on `GAP_DOWN`; a DOWN trade buys YES on `GAP_UP`.
   - If the stock gaps hard against the user, each YES token pays $1. That refunds part of the lost margin, so the user's *net* loss is below `M`. A hard gap through the liquidation price therefore still nets back a share of the loss.

### 2.3 Max-loss formula (shown before signing)
```
max_loss = M + P + fees_est
  M        = isolated margin
  P        = protection premium (USDC spent buying YES)
  fees_est = perp taker fees (open + close) + 2% pm-AMM fee on P + network fees
```
The quoting engine (§5.3) solves for `M` and `P` given `max_loss`. The split comes from config, with a default of `P ≈ 15–25%` of `max_loss`. The user sees one number. The worst case is `max_loss`, reached when the perp is fully lost and protection pays $0. If protection pays, the loss is lower.

### 2.4 Payoff shown on the card
- **"If you're right: up to $X."** This is the perp P&L at `+1 × expected_move` (or `+2σ`, from config) minus `P` and fees. It is labelled "estimate".
- **"Max loss: $Y."** This is exact.

### 2.5 Risk caps (brand.md §14.4)
- On devnet, the per-trade `max_loss` is capped at $250 mUSDC and the per-moment open interest is capped in config.
- The pm-AMM is unaudited, so protection liquidity seeded per market is capped as well.

### 2.6 Lifecycle states
`QUOTED → SIGNED → OPEN → (LIVE: event window) → CLOSING → SETTLED | FAILED_REFUNDED`

---

## 3. Architecture

```
                 ┌──────────────── Frontend (Next.js, LAST) ────────────────┐
                 │ Calendar · Trade sheet · Live screen · Result card      │
                 └───────────────▲──────────────────────┬──────────────────┘
                                 │ REST + WS            │ signs tx (wallet-standard)
┌────────────────────────────────┴──────────────────────▼──────────────────┐
│ desk-api (Node/TS, Fastify)                                              │
│  moments · quote · build-trade-tx · positions · results · ws/live        │
├───────────────┬───────────────────┬──────────────────┬───────────────────┤
│ PerpVenue     │ ProtectionVenue   │ PriceFeed        │ Store             │
│  ├ SimAdapter │  └ PmAmmAdapter   │  ├ Phoenix relay │  Postgres         │
│  │ (devnet)   │   (@pm-amm/sdk)   │  └ Phoenix mark  │  (Drizzle)        │
│  └ RiseAdapter│                   │    (mainnet)     │                   │
│   (flagged)   │                   │                  │                   │
├───────────────┴───────────────────┴──────────────────┴───────────────────┤
│ Workers: market-creator · keeper (close at window end) · resolver ·      │
│          claimer · invariant-checker · event-calendar sync              │
└───────────────────────────────────────────────────────────────────────────┘
On-chain (devnet):
  desk_perp_sim  (our Anchor program, mUSDC-margined, relay-priced, isolated per trade)
  desk_router    (our Anchor program: records the EventTrade, holds no funds beyond
                  the trade escrow, enforces max_loss, CPIs into sim + pm-AMM)
  pm-AMM Predict GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y (external)
```

### 3.1 Why `desk_router` exists
- **Atomicity.** One instruction can open the perp leg and buy protection, so they succeed or fail together.
- **An on-chain max-loss record.** `EventTrade.max_loss` is written before execution, and the router refuses any path whose debit is greater than `max_loss`.
- **Self-custody.** The positions belong to the user. The user is the authority, and keepers act only through **delegation** limited to close/settle. Phoenix supports this with `buildDelegateTrader` (`newPositionAuthority`), and the sim mirrors it.

### 3.2 Repo layout (monorepo, pnpm + Turborepo)
```
desk.sol/
  brand.md  PRD.md
  programs/            # Anchor workspace
    desk_router/
    desk_perp_sim/
  packages/
    sdk/               # @desk/sdk: TS client for router + sim, generated with Codama
    venues/            # PerpVenue + ProtectionVenue interfaces and adapters
    quote/             # pure quoting math (unit-tested)
    shared/            # types, zod schemas, constants (mints, program IDs)
  services/
    api/               # Fastify REST + WS
    workers/           # BullMQ or cron workers
  frontend/            # Next.js app (landing page built; app screens are Phase F)
  deploy/
    api/               # Vercel entrypoint for desk-api + /cron/* workers
  brand-assets/        # brand board + photography
  scripts/             # devnet bootstrap, seed, e2e simulation
  infra/               # docker-compose (postgres, redis), env templates
```

---

## 4. Tech stack (decided)

| Layer | Choice | Why |
|---|---|---|
| Programs | Anchor (latest stable), Rust | pm-AMM is Anchor, and it lets us CPI with its IDL |
| Program tests | LiteSVM + Anchor tests; Surfpool for mainnet-fork checks later | fast and deterministic |
| Client generation | Codama, from the Anchor IDLs | typed TS clients |
| TS chain client | `@solana/kit`, with `@solana/web3-compat` at the boundaries that need `@pm-amm/sdk` (web3.js plus Anchor) | |
| pm-AMM | `@pm-amm/sdk` (`PmAmmClient.fromProvider`) and the Predict program | |
| Phoenix (mainnet adapter) | `@ellipsis-labs/rise` and the REST `/v1/ix/*` builders | |
| Prices | Phoenix mainnet mark price (`/v1/markets/stats/latest`), relayed on-chain by price-relay for the devnet sim; Pyth pull path kept for when a key exists (R5) | |
| API | Node 22, Fastify, zod, Postgres + Drizzle, Redis | |
| Hosting | Vercel Hobby (free, serverless): web + API functions; Neon Postgres, Upstash Redis; cron-job.org + GitHub Actions ping `/cron/*` | decided 2026-12-05, `docs/deploy-vercel.md` |
| Frontend | Next.js App Router, Tailwind, shadcn/ui, wallet-standard (`@solana/react-hooks` / ConnectorKit) | |

---

## 5. Backend specification

### 5.1 Data model (Postgres)
- `moments(id, ticker, kind[EARNINGS], event_ts, window_open_ts, window_close_ts, expected_move_bps, rule_text, price_source, status[UPCOMING|OPEN|LIVE|CLOSED|RESOLVED])`
- `protection_markets(id, moment_id, direction[GAP_UP|GAP_DOWN], threshold_bps, pm_market_pubkey, end_ts, seeded_usdc, resolution[YES|NO|null], resolution_tx, evidence_json)`
- `event_trades(id, user_pubkey, moment_id, side, max_loss, margin, premium, notional, leverage, router_trade_pda, perp_position_ref, yes_tokens, state, open_tx, close_tx, claim_tx, realized_pnl, created_at, settled_at)`
- `reference_prices(moment_id, kind[OPEN|CLOSE], price, source, slot, ts)`
- `audit_log(entity, entity_id, action, payload, tx, ts)`

### 5.2 Interfaces (`packages/venues`)
```ts
interface PerpVenue {
  markets(): Promise<PerpMarket[]>;                     // symbol, maxLeverage, tickSize, isolatedSupported
  markPrice(symbol: string): Promise<number>;
  buildOpenIsolated(p: { authority; symbol; side: 'UP'|'DOWN'; marginUsdc: bigint; leverage: number;
                         delegate: PublicKey }): Promise<Instruction[]>;
  buildClose(p: { authority; positionRef }): Promise<Instruction[]>;   // reduce-only / full close
  position(ref): Promise<{ size; entry; mark; unrealizedPnl; margin; liqPrice }>;
}
interface ProtectionVenue {
  createMarket(p: { name; endTs; initialPriceBps; seedUsdc }): Promise<PublicKey>;
  quoteBuyYes(market, usdcIn: bigint): Promise<{ yesOut: bigint; feeUsdc: bigint }>;
  buildBuyYes(p: { user; market; usdcIn; minYesOut }): Promise<Instruction[]>; // one swap(usdcToYes)
  resolve(market, side: 'yes'|'no'): Promise<Signature>;
  buildClaim(p: { user; market }): Promise<Instruction[]>;
}
```
- `SimPerpVenue` targets `desk_perp_sim` (devnet). `RisePerpVenue` targets Phoenix REST:
  - `POST /v1/ix/place-isolated-market-order` with `authority, symbol, side, quantity|numBaseLots, transferAmount, targetLeverage, isReduceOnly, flightBuilderAuthority, flightFeeCollectorTrader`
  - the REST route returns `{data, keys, programId}[]`, which we convert to instructions.
- `PmAmmVenue` follows the program as deployed (checked 2026-12-04 against `@pm-amm/sdk@0.2.0`): there is no `mint_pair` or `swap_yes_no`. Buying YES is one `swap(usdcToYes, amount_in, min_output)` instruction, which needs the user's YES and NO ATAs plus the protocol-DAO and creator collateral ATAs (the fee lands there). The swap alone uses about 370k CU, so it runs with a 1.4M CU limit. Quotes use the vendored `quoteSwap` helper (`packages/venues/src/pmamm-quote.ts`), which accrues to `now` and includes the 2% fee, never hand-written math.

### 5.3 Quote engine (`packages/quote`, pure)
- Inputs: `max_loss`, `side`, `expected_move_bps`, `mark`, `max_leverage`, `maintenance_margin_bps`, protection pool state, fee schedule, and config (`k`, premium share, gap threshold).
- Steps:
  1. Compute `P` from the premium share, then the YES tokens (`yesOut`) that `P` buys.
  2. Compute `M = max_loss − P − fees_est`.
  3. Leverage `L = min(max_leverage, 1 / (k × move + mm))`.
  4. `notional = M × L`.
  5. Compute `upside_est` and `liq_price`.
- Output: `Quote{ id, max_loss, M, P, L, notional, yesOut, upside_est, liq_price, expires_at (15 s) }`.
- Property tests:
  - `M + P + fees ≤ max_loss` for all inputs.
  - The liquidation distance is greater than `k × move`.

### 5.4 API (`services/api`)
| Method | Path | Purpose |
|---|---|---|
| GET | `/moments?week=` | Calendar: moments with expected move, rule and status |
| GET | `/moments/:id` | Detail, rule text, protection markets, live price |
| POST | `/quote` | `{moment_id, side, max_loss}` → Quote |
| POST | `/trades/build` | `{quote_id, user}` → unsigned v0 tx (base64) plus `trade_id` |
| POST | `/trades/:id/submitted` | `{signature}`: the client reports the tx; the server confirms it |
| GET | `/trades?user=` | The user's trades, with state |
| GET | `/trades/:id` | Detail, including the result-card payload |
| GET | `/trades/:id/card.png` | Shareable result card (OG image; rendered after brand assets) |
| WS | `/live?symbols=&trade=` | Prices every 2 s and the trade's state when it changes (`LiveMessage`) |
| GET | `/health`, `/invariants`, `/status`, `/resolutions`, `/openapi.json` | Ops, public status and resolver log, contract |
| GET/POST | `/cron/tick`, `/cron/calendar`, `/cron/markets` | Serverless workers (Bearer `CRON_SECRET`) |

The server **never signs for the user**. It builds the transaction and the wallet signs it.

### 5.5 Workers
0. **market-sync** (daily). Mirrors Phoenix's market list and parameters (`/v1/view/exchange/markets`, `/v1/market/{symbol}/stats/latest`) into the database and into `desk_perp_sim` (`init_market` / `update_market`). Mapping: max leverage = first leverage tier; maintenance (bps of notional) = `maintenanceBps / maxLeverage`; taker fee rounded up to whole bps. It also maps each symbol to its Pyth feed ID. A symbol without a Pyth feed is hidden, not faked.
1. **calendar-sync** (every 6 hours). Pulls earnings dates (date, before or after market, confirmed or estimated) for every synced symbol from an `EarningsProvider` interface. **Every source is free and needs no key:**
   - **Primary: the Nasdaq public earnings calendar.** `GET https://api.nasdaq.com/api/calendar/earnings?date=YYYY-MM-DD`, called once per day for the next 56 days and filtered to our symbols. It gives the date and whether results come before or after the market. It needs a browser-like User-Agent, it's unofficial, and responses are cached.
   - **Confirmation: SEC EDGAR**, which is free and official. Call `https://data.sec.gov/submissions/CIK##########.json` per company, with a descriptive User-Agent and at most 10 requests per second. It's used to detect the 8-K earnings filing and confirm that results were released.
   - **Optional upgrade:** the Alpha Vantage `EARNINGS_CALENDAR` free tier, with a free key and one call per day. It isn't needed for launch.
   - **Expected move:** computed in-house from free history.
     - Pyth Benchmarks gives historical prices (`https://benchmarks.pyth.network`) for each symbol's last 8 earnings reactions.
     - Expected move = the median absolute move from the close before the report to the next open, blended with recent realized volatility.
     - No implied volatility, because no free source has it. Estimated dates are labelled as estimated in the UI, and trading opens only once a date is confirmed. It then computes the windows:
   - `open = event − 24h`
   - `close = next regular session open + 30 min` (this setting is configurable)
2. **market-creator.** At T−48h, creates the `GAP_UP` and `GAP_DOWN` pm-AMM markets per moment (`createMarket`, `endTs = window_close + buffer`) and seeds liquidity. It stores the pubkeys and publishes the rule text **before** trading opens.
3. **keeper.** At `window_close`, closes every OPEN perp leg through the delegated authority. It retries with backoff, and the router's `force_close` is permissionless after `window_close + grace`.
4. **resolver.** Reads `reference_prices` (the relayed Phoenix price on devnet, with its Phoenix timestamp and mainnet slot), applies the rule, and calls `resolveMarket(market, yes|no)`. It writes the evidence JSON and links it publicly.
5. **claimer.** Calls `claim_winnings` for each user's YES tokens through the router. Claims settle to the user's ATA.
6. **invariant-checker.** For each SETTLED trade, asserts `−realized_pnl ≤ max_loss` and alerts on any breach (brand.md §12 requires 100%).
7. **sim-oracle-driver (devnet only).** It can replay a scripted "earnings gap" on a sim price feed for demos and e2e tests, so the devnet loop doesn't depend on real earnings timing.
8. **price-relay (devnet).** Posts the Phoenix mark price with `post_prices`, 15 markets per transaction, signed by the `oracle` key. A price older than 60 s pauses the market on-chain. **Serverless (E4):** no loop. Each open carries its own oracle-signed price post, and `/cron/tick` relays before the jobs that need a price. The 20 s loop (`pnpm --filter @desk/workers price-relay`) remains for the Docker path.

---

## 6. On-chain programs

### 6.1 `desk_perp_sim` (devnet only; mirrors the Phoenix isolated-subaccount semantics)
- Accounts:
  - `SimMarket{symbol, oracle, max_leverage, mm_bps, taker_fee_bps}`
  - `SimPosition{owner, delegate, market, side, size, entry, margin}`, one PDA per trade
  - `Vault` (mUSDC)
- Instructions:
  - `init_market`
  - `open_isolated(margin, leverage, side)`
  - `close(reduce_only)`, which only the owner or delegate can call
  - `liquidate`, which is permissionless when the margin ratio falls below `mm` and pays out **at most `margin`** (the cap)
  - `set_price_override` (admin, devnet only, for scripted gaps)
- Price, in order: the override when set (devnet only, impossible on a config initialised with `allow_override = false`); else the market's `price_source`: the relayed price posted by `config.oracle_authority` with `post_prices`, or a Pyth pull `PriceUpdateV2` account. Both expire after 60 s.
- Counterparty: an LP vault that we seed with mUSDC. Losses are capped at `margin` by construction.

### 6.2 `desk_router`
- `EventTrade` PDA, seeds `["trade", user, moment_id, nonce]`. Fields: `max_loss, margin, premium, side, perp_position, pm_market, yes_amount, state, window_close`.
- `Config` PDA: admin, keeper authority, resolver authority, caps, and the allowed programs (sim or Phoenix, plus pm-AMM).
- Instructions:
  - `open_event_trade(args)`: checks `margin + premium + fee_buffer ≤ max_loss` and the caps. It CPIs `sim.open_isolated` with `delegate = router PDA`, then CPIs pm-AMM `swap(usdcToYes, premium, min_out)`. The swap alone uses about 370k CU, which counts against the 1.4M CU transaction limit. YES tokens go to the user's ATA. It records everything and emits `TradeOpened`.
  - `close_event_trade()`: callable by the keeper or the user. It closes the perp leg and returns the margin plus P&L to the user.
  - `force_close()`: permissionless after `window_close + grace`.
  - `claim_protection()`: CPIs `claim_winnings` and sends the proceeds to the user.
  - `mark_settled()`: called after both legs are done, and emits `TradeSettled{realized}`.
- Security:
  - Checked math everywhere.
  - Program IDs are pinned in `Config`.
  - No arbitrary CPI targets.
  - The router never holds funds after the instruction returns.

### 6.3 Mainnet path (adapter only, not deployed in v0)
- On mainnet, `open` composes Phoenix instructions from the REST builders: register isolated subaccount, then deposit, then transfer collateral, then the isolated market order with `flightBuilderAuthority`. Delegation uses `buildDelegateTrader`. These instructions run alongside the pm-AMM instructions in the same v0 transaction. Phoenix can't take a CPI from the router without its `cpi` feature, so the router records the trade and a **pre/post balance check** enforces the cap.
- Flight builder registration happens at `flight.phoenix.trade`, and the fee is set in bps at registration. Open items: the maximum bps, and the TS client field for builder authority.

### 6.4 Transaction-size plan
- Use a v0 transaction with an address lookup table per moment, which holds the market, mints, pools, vaults and programs. The market-creator worker creates the ALT.
- If the transaction still exceeds 1232 bytes, split it in two: the perp leg first, then protection with `min_out`. If the second fails, the keeper unwinds the first. On devnet this case is a measured fallback, not the design.

---

## 7. Build plan, step by step

Each step ends with a **check** that must pass before the next step starts. Backend comes first. The frontend is Phase F, and it is blocked until brand assets arrive.

### Phase A: Foundations (days 1–2). ✅ Done 2026-12-04 (`33eddce`)
- **A1.** ✅ Init the monorepo (pnpm, Turborepo, TS strict, ESLint, Prettier), `infra/docker-compose.yml` (Postgres 16, Redis 7) and `.env.example` with `RPC_URL=https://api.devnet.solana.com`, the program IDs, `MUSDC_MINT` and `PMAMM_PROGRAM_ID`.
  - **Check:** `pnpm build` passes and `docker compose up` is healthy.
- **A2.** ✅ `packages/shared`: constants, zod schemas for Moment, Quote and EventTrade, and the glossary types (from brand.md §15).
- **A3.** ✅ Devnet keypairs: admin, keeper, resolver and LP. Write a `scripts/fund.ts` that airdrops SOL and calls the mUSDC faucet (once per hour per wallet; plan for it).
  - **Check:** every key holds at least 2 SOL and at least 1,000 mUSDC.
  - **Result:** passed with per-role SOL targets (admin 1, oracle 0.2, others 0.5); the public devnet airdrop is rate-limited, so SOL is funded by hand from faucet.solana.com. An `oracle` key was added in Phase C.

### Phase B: Protection venue (pm-AMM) integration (days 2–4). ✅ Done 2026-12-04 (`28212f2`)
- **B1.** ✅ Install `@pm-amm/sdk`. Read the Predict IDL and the SDK README (the npm page returned 403, so fetch the package itself and check its exports). Pin the version.
- **B2.** ✅ `PmAmmVenue`: `createMarket`, `quoteBuyYes`, `buildBuyYes`, `resolve` and `buildClaim`.
  - **Check:** `scripts/pm-smoke.ts` creates a 10-minute market, buys YES, waits, resolves YES and claims on devnet. The balances reconcile to the 2% fee.
  - **Result:** 9/9 on devnet. Buying YES is one `swap(usdcToYes)` and costs ~655k CU.
- **B3.** ✅ Measure the price impact and fee for premiums from $5 to $50 at seed sizes from $500 to $5,000. Save the results as `docs/pm-liquidity.md`, which answers brand.md §16.3.
  - **Result:** ~$5,000 seed per market keeps a $50 premium under 10% impact at window open (measured on one real market, scaled linearly).

### Phase C: Perp venue (days 4–8). ✅ Done 2026-12-04 (`d914c44`), one item open in C2
- **C1.** ✅ `desk_perp_sim` Anchor program (§6.1), with the price relay, Pyth pull integration and a price override.
  - **Check (LiteSVM):** open, close and liquidation tests. Fuzz/property test: the loss is never greater than the margin.
  - **Result:** 22/22 (8 unit/property, 14 LiteSVM incl. a 200-trade on-chain fuzz).
- **C2.** ✅ Deploy to devnet and let market-sync initialise **every** Phoenix equity and ETF market that has a live Phoenix price, and run price-relay. Seed the LP vault so it can cover the configured open-interest cap across all markets.
  - **Check (`scripts/sim-check.ts`):** the number of sim markets equals the number of Phoenix equity and ETF markets with a live price, every market has a fresh price (under 60 s old), and every price is within 1% of Phoenix's current mark.
  - **Result:** passed (52/52 markets, max age 32 s). Program `FpDtebYJHyH9o2XvXn93zmCakbCkHRKaNmCbajB19vba`.
  - **Open:** LP vault funding. Per-market open-interest caps are not set yet and the vault holds 972 mUSDC; the program refuses any trade the vault can't reserve, so this is a capacity gap, not a safety one.
- **C3.** ✅ `SimPerpVenue` adapter.
  - **Check:** the smoke script opens a 10× UP position, moves the override by ±5%, closes it, and the P&L is correct.
  - **Result:** 12/12 on devnet: +5% nets +$4.92, −5% nets −$5.08, exact to the base unit.
- **C4.** ✅ `RisePerpVenue` adapter behind `PERP_VENUE=rise`. It uses read-only calls only: markets, mark price, and building the isolated-order instructions against mainnet. It does not send them. A unit test asserts the response is mapped to instructions correctly.
  - **Result:** unit tests pass against the documented response shape. A live build needs a registered Phoenix mainnet trader; close, position reads and delegation are deliberately not implemented yet (§9 Q2).

### Phase D: Router + quote engine (days 8–12). ✅ Done 2026-12-05
- **D1.** ✅ `packages/quote` (§5.3), with property tests.
  - **Result:** 9/9. 20k seeded random inputs: `M + P + fees ≤ max_loss` always, and the liquidation distance is strictly greater than `k × move` (exact rational check). Margin uses the whole budget to the base unit. The 2% pm-AMM fee is taken inside `P` by the swap, so it is reported as `pmFee` and not counted twice.
- **D2.** ✅ `desk_router` (§6.2): CPI into the sim and pm-AMM.
  - **Check (LiteSVM, with the pm-AMM program loaded from a devnet dump):**
    - Open is atomic: if the pm-AMM leg fails, the whole transaction reverts.
    - A cap violation is rejected.
    - Only the delegate can close.
    - `force_close` after grace works.
  - **Result:** 7/7 in LiteSVM against the real pm-AMM binary dumped from devnet (`scripts/dump-fixtures.sh`, slot 511269300). Open ≈ 310k CU, claim ≈ 60k CU. Program ID `CaTBesYqZ4siccy7bPcTPBvpJLQVv16Gf91uhVjhqfRE` (not deployed yet).
  - **Design as built:**
    - The cap is a balance check: the router measures the user's USDC before and after both legs and refuses if more than `max_loss` left. After open the user can only receive.
    - The perp position is owned by the user; the `EventTrade` PDA is its delegate. Payouts go straight from the sim to the user.
    - The YES/NO tokens sit in ATAs owned by the `EventTrade` PDA (the trade escrow, §3), because `claim_winnings` needs the holder's signature. `claim_protection` is permissionless after resolution, forwards every unit to the user and closes the escrows. pm-AMM closes the YES/NO accounts itself on claim and sends their rent to the trade PDA; the router passes it on to the user.
    - Only pm-AMM markets whose authority is `Config.market_creator` and whose collateral is the configured mint are accepted, and `window_close ≤ market.end_ts`.
    - `mark_settled` is folded in: the trade becomes `Settled` and emits `TradeSettled{realized}` when the second leg finishes.
    - Extra instructions: `liquidate_event_trade` (permissionless, via the router) and `sync_closed_position` (records a liquidation done on the sim directly; the payout is marked unknown on-chain and read from the sim's `PositionClosed` event by the invariant checker).
- **D3.** ✅ Deploy the router to devnet and set Config (caps and allowed programs). Generate the TS clients with Codama into `packages/sdk`.
  - **Result:** router deployed at `CaTBesYqZ4siccy7bPcTPBvpJLQVv16Gf91uhVjhqfRE` (slot 529474872, upgrade authority = admin). Config `GJ7qowxRfoDSYnzUByV4z1TQ7vpkKzPYdfQHGxeWPR81`: keeper = keeper key, market creator = resolver key (pm-AMM only lets a market's creator resolve it), sim and pm-AMM pinned, mUSDC, cap $250, force-close grace 30 min. `scripts/router-bootstrap.ts` is idempotent and checks the on-chain values.
  - Clients: `node scripts/codama.mjs` generates `@solana/kit` 8 clients for both programs into `packages/sdk/src/generated`, exported as the `router` and `sim` namespaces. The router's `ConfigArgs` type is renamed `ConfigParams` in the client (it clashed with Codama's account encoder name). `@solana/kit` moved to 8.x in the sdk and scripts.
- **D4.** ✅ ALT creation per moment, plus a tx-size measurement.
  - **Check:** the open transaction is at most 1232 bytes with the ALT. Record the result.
  - **Result:** 570 B with the moment ALT (1,032 B without), 731k CU on devnet. One transaction fits; the 2-tx fallback isn't needed. A real trade ran end to end on devnet (open, user close, resolve NO, keeper claims for the user; loss within max loss). Details in `docs/tx-size.md`. Builders live in `@desk/sdk` (`momentAccounts`, `momentLookupTableAddresses`, `buildCreateMomentLookupTable`, `buildOpenEventTrade`). Scripts confirm by polling (`scripts/lib/kit.ts`): kit's websocket confirmation hangs against the Helius devnet RPC.

### Phase E: Services (days 12–17)
- **E1.** ✅ DB schema and migrations (Drizzle). Run market-sync and calendar-sync against the live providers, with no seed data.
  - **Check:** every earnings event in the next 8 weeks for every synced symbol is present, and each one is marked confirmed or estimated.
  - **Result:** `services/workers: pnpm calendar-check` passes on live data (2026-12-05): 52 synced symbols, 14 with a report in the next 8 weeks, all 14 present. 2 confirmed (AVGO Dec 9, MU Dec 17), 12 estimated with the reason. Schema in `packages/db` (Drizzle, migration `0000`), plus a `symbols` table written by market-sync.
  - **What the docs got wrong, and what we do instead:**
    - Nasdaq marks every date "expected*", even certain ones, so it can't say confirmed vs estimated. **Decided 2026-12-05:** a date is confirmed by the company's own press release, found through Google News RSS (free, keyless). A release that names the date confirms it and wins over both feeds. An undated "announces date / conference call" release confirms only when Nasdaq and Phoenix agree and it came out after the last report, within 45 days. Media headlines never count. An admin can confirm the rest (`pnpm moment-admin confirm <id> --source <url> --by <name>`, logged to `audit_log`).
    - Phoenix publishes its own earnings dates (`metadata.earningsDatesV2`) and its session calendar with holidays (`calendarUri`). Both are used: Phoenix dates are the second date source, and windows come from Phoenix sessions, so no holiday table lives in our code. The sources disagree in practice (MU: Nasdaq Dec 17, Phoenix Dec 23; Micron's release says Dec 17).
    - Pyth Benchmarks' history shim returns 404. Expected moves use Nasdaq daily OHLC (keyless) and release times from SEC EDGAR 8-K Item 2.02 (`data.sec.gov`, CIK from `efts.sec.gov`; `www.sec.gov` needs a contact User-Agent, so it isn't used). Foreign filers fall back to Nasdaq's last 4 report dates. Fewer than 4 usable reports = no expected move = not tradable (SPCX, SKHY today).
    - Nasdaq answers bot checks with an HTML page and HTTP 200: responses are validated before they're cached. Nasdaq data is used for a symbol only when its last close is within 15% of Phoenix's mark, so a ticker that means another company there can't create an event.
  - Expected move = 0.75 × median |reaction| of the last 8 reports + 0.25 × √2 · σ(daily, 60 sessions). Each symbol stores its reactions as evidence. Report time when unknown is assumed after the close.
- **E2.** ✅ API endpoints (§5.4), plus WS live price and P&L (from the relayed price on devnet).
  - **Result (2026-12-05):** `services/api` (Fastify). `GET /moments[?week=2026-W50]`, `GET /moments/:id` (with expected-move evidence and date sources), `POST /quote`, `POST /trades/build` (unsigned v0 tx, ALT-compressed, server never signs), `POST /trades/:id/submitted`, `GET /trades?user=`, `GET /trades/:id`, `WS /live?symbols=…&trade=…`, `GET /health`. Checked live against devnet + the E1 data: 14 moments, fresh relayed prices, quotes both sides, geofence 451.
  - Every moment and quote carries `tradable` + a plain-English `reason` (not confirmed, not open yet, not enough history, prices paused, market not ready). Quotes before the protection market exists are `indicative` (YES at its planned 25% opening price) and can't be built.
  - Trade state is read from the router's `EventTrade` account (source of truth) on every read, so P&L and settlement need no extra writer. Market creator, sim program and mint come from the router Config on chain.
  - **Not yet exercised end to end:** `/trades/build` → sign → `/submitted` needs a protection market, which market-creator (E3) makes. D4 already proved the same transaction on devnet.
- **E3.** ✅ Workers: calendar-sync, market-creator, keeper, resolver (with the evidence JSON), claimer, invariant-checker and sim-oracle-driver.
  - **Result (2026-12-05):** `scripts/e3-cycle.ts` passes on devnet: a 13-minute test moment on NVDA ran end to end through the real services. market-creator made GAP_UP/GAP_DOWN markets + ALTs and published the 5% rule before open; two trades opened **through the API** (quote → build → LP signs → submitted); the sim-oracle-driver gapped NVDA +8%; keeper closed both perps, resolver resolved GAP_UP YES / GAP_DOWN NO with evidence, claimer paid out, moment RESOLVED. UP trade +$6.39 (max loss $15), DOWN trade −$1.10 (max loss $12: protection paid on a gap against a 10× short). Invariant 4/4, `/invariants` ok. The test moment is set CANCELLED afterwards.
  - One process, `pnpm workers` (`services/workers/src/runner.ts`), ticks every 15 s: market-creator → snapshots → keeper → resolver → claimer → invariant-checker; calendar-sync hourly. Each job is idempotent and reads trades from chain (`getProgramAccounts` on the router), so trades opened anywhere are settled. Invariant report goes to Redis and `GET /invariants`; breaches are written to `audit_log` and POSTed to `ALERT_WEBHOOK_URL`.
  - Reference prices are snapshotted when the window opens and closes; one taken > 2 min off its target time is flagged `late` in the evidence. The rule is integer-exact (a move exactly at the threshold resolves YES; tested).
  - A position the sim closed directly (liquidation) is recorded with `sync_closed_position` instead of a close. Its perp payout is unknown on-chain; the invariant still holds because the debit is ≤ max loss at open.
  - Devnet seeding is set with `PROTECTION_SEED_USD` (the faucet gives $1,000/h; the $5,000 default is for mainnet).
- **E4.** 🟡 Production ops. The repo side is done; hosted staging and prod need accounts.
  - **Done (2026-12-05), details in `docs/ops.md`:**
    - **One backend image** (`infra/Dockerfile`) runs the api, the workers, the price relay and migrations. It was run locally: `/status` shows all components operational, and migrations are idempotent.
    - **CI** (`.github/workflows/ci.yml`) has four jobs:
      - TypeScript lint, build and tests;
      - migrations applied twice, plus a schema-drift check;
      - program build with Agave 4.4.2 and the LiteSVM tests;
      - the image build.
    - **Daily `pg_dump` backups** (`backup.yml`), kept 30 days.
    - **Keys** are injected as `KEY_<ROLE>` and never put in the image.
    - **Alerts** go to the log, Telegram, a webhook and Sentry, and each one pages once per 30 min. They cover invariant breaches, keeper lag, resolver lag, stale prices during a window, a resolution against the rule, and failing jobs.
    - **The workers' heartbeat** is kept in Redis.
    - **Public endpoints:** `GET /status` and `GET /resolutions` (the resolver log with evidence).
  - **Found:** `@pm-amm/sdk`'s ESM build only loads under tsx or bundlers, not plain Node. It's patched with `pnpm patch` (`patches/`).
  - **Hosting decided 2026-12-05: Vercel Hobby (free), serverless, nothing always on.** Details and setup in `docs/deploy-vercel.md`.
    - The API runs as a Vercel function (`deploy/api/server.ts`, Fastify zero-config). Postgres is Neon free, Redis is Upstash free.
    - **No relay loop.** `/trades/build` puts the symbol's Phoenix price post (`post_prices`, co-signed by the oracle key) at the front of the open transaction; the user's wallet adds the only other signature. The API reads Phoenix on demand (4 s cache); a price counts as fresh only with 20 s left to sign.
    - **Workers on request:** `/cron/tick` (one settlement pass; relays prices before snapshots, liquidator and keeper), `/cron/calendar`, `/cron/markets`. Bearer `CRON_SECRET`, Redis lock. cron-job.org pings the tick every minute; `.github/workflows/cron-ping.yml` is the backup tick and runs the hourly and daily jobs.
    - **Cost of free:** settlement and liquidation land on the next minute ping, not within 15 s. The cap doesn't depend on either.
    - **Check:** `scripts/e3-cycle.ts` now runs in this mode (no price pin, no relay process, ticks relay on demand) and passes on devnet: both opens carried the oracle-signed price post, both trades settled, invariant 26/26.
  - **Left:** create the Vercel projects, Neon, Upstash, the cron-job.org job and the env vars (needs your accounts); a staging program deploy; Sentry/Telegram accounts; move the router upgrade authority off `KEY_ADMIN` before real users.
  - Original scope:
  - Environments: staging and prod, with separate program deployments, databases and keys.
  - CI/CD: GitHub Actions for build, program tests and migrations.
  - Keys: secrets manager; keeper and resolver keys are never in the repo.
  - Monitoring: Sentry, structured logs, uptime checks, and alerting on PagerDuty or Telegram for invariant breaches, keeper lag and stale prices.
  - Data: daily Postgres backups.
  - Status: a public status page and a public resolver log page.
- **E5.** ✅ Backend e2e: `scripts/e2e-devnet.ts`.
  1. Create 4 short moments (15-minute windows).
  2. Have 5 test wallets take 20 trades.
  3. Script a gap up, a gap down, a flat outcome, and one move large enough to liquidate.
  4. Let the workers settle everything.
  - **Check:** all trades reach SETTLED, the invariant holds 100%, and every pm market is resolved with evidence. **This is the backend exit gate.**
  - **Result (2026-12-05): passed. The backend exit gate is met.**
    - **Setup:** 4 moments with 15-minute windows; 5 new wallets with 20 trades, all through the API; max losses $5–13, both sides.
    - **Moves:** NVDA +8%, AAPL −8%, AMZN +0.5%, and TSLA −12% mid-window recovering to −3% at close.
    - **Checks:**
      - all 20 trades SETTLED with no user action;
      - all 8 markets resolved as the rule says, with evidence and a transaction;
      - all 4 moments RESOLVED;
      - every loss within max loss, and the invariant holds on 24 of 24 settled trades;
      - each wallet's USDC change equals the sum of its trades' P&L, to the cent.
  - **What the numbers show:**
    - **A gap against you costs little.** A 10× short facing an 8% gap up lost $0.63–$1.90, because the protection paid.
    - **The worst case is a spike that reverses.** The TSLA longs were liquidated at −12%, but the close was only −3%, so the protection (threshold 5%) didn't pay. They lost 99% of max loss: $6.93 of $7 and $10.92 of $11. That is still within the cap, and it's the case to explain clearly in the product.
    - **Flat outcomes cost** fees, the premium and some price drift: about 17–24% of max loss.
  - **Added for this:** a liquidator job in the workers. It mirrors the sim's margin check and calls the router's permissionless `liquidate_event_trade` during the window. Before this, an underwater position waited for window close.
- **E6.** ✅ Write an API contract doc (OpenAPI, generated from the zod schemas) for the frontend.
  - **Result (2026-12-05):** every response body is now a zod schema in `@desk/shared` (`api.ts`: MomentView/Detail, TradeView, LiveMessage, StatusReport, ResolutionList, ApiError, …). The route handlers are typed against them (`satisfies`), so a field change that isn't in the contract fails typecheck.
  - `docs/openapi.json` (OpenAPI 3.1, via zod's `z.toJSONSchema`) is generated with `pnpm --filter @desk/api openapi`, served live at `GET /openapi.json`, and CI fails if the committed copy is stale (`openapi:check`).
  - Typed client: `deskApi(baseUrl)` in `@desk/sdk` (moments, quote, buildTrade, submitted, trades, status, resolutions, `live` WS) throws `DeskApiError{status, message}` with the server's user-facing text. This is the Phase F pre-work the gate allows.

### Phase F: Frontend (days 17–23). 🟡 Built 2026-12-05, waiting on manual check
**Decisions taken (2026-12-05):**
  1. Follow the brand board, not brand.md §9: no Signal lime, Satoshi + JetBrains Mono. Grass `#6B8F3D` (lifted to `#8FB85A` for text on night) is reserved for the max-loss number and the primary button. Sky marks time and the live dot. brand.md §9 still needs the matching update.
  2. `frontend/` is a pnpm workspace member (folder name kept) and imports `@desk/sdk` / `@desk/shared`.
  3. App screens are designed from the board, the approved landing page and brand.md §8 copy, without mockups.
- **Still missing from the gate:** wordmark and mark as SVG files, a favicon set, final OG art.

**Built (`frontend/app/app`, `frontend/components/app`, `frontend/lib`), untested per the owner's standing instruction:**
- **F1/F2.** App shell under `/app`: flush ruled top bar (This week · Your trades · "Test network" chip · Add funds · wallet). Wallet-standard directly (`@wallet-standard/app`), no adapter: any Solana wallet that registers shows up; quiet reconnect to the last one. "Add funds" calls `POST /api/funds` (server-side: mUSDC faucet + a 0.2 SOL airdrop when the wallet can't pay fees).
- **F3.** `/app`: the next moment in a band where the door photo resolves out of the landing's dot-matrix shader (`ShaderImage minTop` keeps the baked-in wordmark out of frame), countdown, expected move, live price. Below, every upcoming moment grouped by week and day, with status in plain words and a "Rule" disclosure.
- **F4.** `/app/m/[id]`: facts, the last 8 reports' reactions as a chart (real `expectedMoveEvidence`), the rule, where the date comes from, and the trade sheet: Up/Down, presets + custom (5–250), live quote refreshed on expiry, "If you're right: up to $X", "Take the trade · Max loss $50", confirm copy from §8, self-attestation (US/UK/CA), then build → wallet signs (oracle signature preserved) → send → `/submitted` → live screen.
- **F4 revision (2026-12-05, after owner review).**
  - **Layout:** the moment page runs full width, with the trade card pinned to the right edge.
  - **Logos:** real company marks are local SVGs in `frontend/public/logos` (37 tickers, sourced via Iconify: simple-icons, logos, thesvg, selfhst). Other tickers get a monogram tile.
  - **Company theme:** each moment page takes the company's brand colour (`brandColor()` in `moment-ui.tsx`, taken from the logo) as an ambient accent. It colours the header wash, the logo glow, the chart line and area, the selected tab, the range bar and the trade-card glow. Rise/fall, grass and paper keep their meanings; the brand colour never encodes direction or P&L. Black marks fall back to sky.
  - **Chart:** "How X trades around earnings" (`EarningsChart.tsx`) has a Price view (2 years of daily closes, every past earnings gap marked with its move, and a ± expected-move cone out to the results line) and a Reactions view (bars with the expected-move band). It has summary stats, hover/keyboard readout and a "Show as table" view. Up/down rely on position and sign as well as colour, because the rise/fall pair fails CVD separation.
  - **Company context:** an About panel (description, market cap, sector, previous close, analyst 1-year target, 52-week range) and the last 14 days of headlines. Both come from the new `GET /api/company/[ticker]?name=`, which uses the Nasdaq public API for profile, stats and history and Google News RSS for headlines. It is keyless and cached 10 min per instance. **Before mainnet:** Google News RSS is licensed for personal, non-commercial use only, so it must be replaced with a licensed news feed (see §9).
  - **Trade card:** dark glass on graphite, lit by the company colour. Once it pins on scroll it "docks": the logo, ticker and live price slide in, the card lifts, and a hairline tracks page progress (CSS scroll timeline). A card taller than the window pins by its bottom edge. Before a side is picked, "If you're right" reads "Pick a side".
- **F5.** `/app/t/[id]`: timeline (opened, results, closes itself, settled), live price, estimated P&L, max loss, a price line with entry and the max-loss level. WS `/live` with a 2 s polling fallback. `TradeView.entryPrice` was added to the API for this (read from the sim position on chain; regenerated `docs/openapi.json`).
- **F6.** Result card over the same dot-matrix photo, §8 win/loss copy, the window move from the resolver evidence, "Share result", "Save image" (`GET /api/card/[id]`, 1200×630 via `next/og`), and the next moment.
- **F7.** `/app/trades`: open / settled / net, a table of trades, empty and disconnected states. Failed trades show "That didn't go through. Nothing was charged."
- **F8.** Copy grep clean: no "bet", "option", "margin", "liquidation", "insurance", no emojis or em dashes in UI.
- **F9.** `next build` passes. Hosting per `docs/deploy-vercel.md` (web project step updated). The landing's CTA now opens the app.

**Original gate:** the work doesn't start until `/brand-assets/` contains:
- the wordmark (SVG, with the dot in Signal), the symbol mark and the favicon set;
- the final color tokens (brand.md §9: Night Desk `#0B0D10`, Graphite, Slate, Paper, Ash, Signal `#C6F432`, Rise, Fall, Moment);
- the font files or licenses (Inter Tight or Geist; JetBrains Mono or Geist Mono; Inter);
- an OG and result-card template, plus any screen mockups.

Until the gate opens, keep frontend work to a typed API client generated from OpenAPI (in `packages/sdk`). No UI.

- **F1.** `frontend/` app scaffold (in the pnpm workspace):
  - Next.js, Tailwind, and shadcn tokens mapped to the brand colors (dark default; light mode per §9).
  - Every money number is set in the mono face with tabular figures.
- **F2.** Wallet connect (wallet-standard: Phantom, Solflare, Backpack).
  - The test network is shown as one small "Test network" chip in the header.
  - Funding is an "Add funds" flow that calls the mUSDC faucet behind the scenes, so it looks like a product deposit step, not a dev tool.
- **F3.** **This week's moments** (home, which is the calendar): moment cards with the countdown, the expected move and a "Rule" disclosure. Empty-state copy comes from brand.md §8.
- **F4.** **Trade sheet:**
  - Up/Down, max-loss presets, the live quote (refreshed when it expires), and "If you're right: up to $X".
  - The button reads "Take the trade · Max loss $50" (Signal is reserved for the max-loss number and the button).
  - Confirm copy follows brand.md §8, then the wallet signature, then `/trades/:id/submitted`.
- **F5.** **Live screen:** WS price, P&L, state timeline (OPEN, LIVE, CLOSING, SETTLED) and the reveal moment.
- **F6.** **Result card and next moment:** win and loss copy from brand.md §8, a share image (`/trades/:id/card.png`), then a "Micron reports Tuesday" CTA.
- **F7.** **Positions/history** and the error state ("That didn't go through. Nothing was charged.").
- **F8.** Copy pass against the brand.md word list: no "bet", "option", "margin", "liquidation" or "insurance" in the UI, and no emojis.
- **F9.** Wire everything to the devnet API and deploy: Vercel Hobby for both the web app (`frontend/`) and the API + workers (`deploy/api`), per `docs/deploy-vercel.md`. If `/live` doesn't work on Vercel, poll `GET /trades/:id` and `GET /moments/:id` every 2 s.
  - Testing note: per the project owner's standing instruction, no automated frontend or e2e browser tests are run. The owner verifies the UI manually.

### Phase G: Devnet launch (days 23–25)
- **G1.** Go live on the real earnings calendar across all markets with real relayed Phoenix prices. Every earnings event that week is tradable from day one.
- **G2.** Onboard 10–50 testers (brand.md §11 target: 50 through the full loop). Track the North Star: event trades settled per week.
- **G3.** Write a post-mortem. Answer the open questions (§9) and decide between the mainnet Rise integration and the audit path.

---

## 8. Risks & mitigations
| Risk | Mitigation |
|---|---|
| No Phoenix devnet, so the sim may diverge from real Phoenix behaviour | The sim mirrors the Rise isolated-subaccount semantics. The Rise adapter is built and tested read-only. Run a mainnet-fork test with Surfpool and `phoenix-rise-litesvm-test` before mainnet. |
| The pm-AMM is unaudited, has a single upgrade key and is the same program on mainnet | Size caps, an upgrade-authority watcher (alert if it changes), and a public disclosure |
| Manual resolution erodes trust | The rule is published before trading, the evidence JSON includes the Phoenix timestamp and mainnet slot of the reference price, and there is a public resolver log |
| The pm-AMM market lacks liquidity, so the premium buys too few tokens | Seed from treasury, cap premium by pool depth, and show the YES amount in "details" |
| A relayed price is missing or stale (Phoenix API down, pinger stopped) | The program refuses prices older than 60 s, so trading pauses on its own. Opens carry their own price post, so they never depend on a relay loop. Hide symbols without a live Phoenix price. Alert on stale prices during a window. The override is never used in prod. |
| The external pinger stops (serverless) | Two independent pingers (cron-job.org every minute, GitHub Actions every 5 min); every `/cron/*` run is idempotent and locked; `/status` shows settlement down after 60 s without a heartbeat. |
| Keys live in Vercel env vars | Only the oracle, keeper, resolver and admin keys; move the router upgrade authority off `KEY_ADMIN` to an offline key before real users. |
| The relayer key is trusted (no Pyth signatures) | Separate `oracle` key that can only post prices; publish times must increase; evidence (Phoenix timestamp, mainnet slot) is on-chain and checkable against Phoenix. Move to Pyth (R5) when a key is funded. |
| Nasdaq's unofficial endpoint changes or blocks us | Cache aggressively and run a schema check with an alert. SEC EDGAR and the company's own investor-relations dates are the fallback. Open trading only on confirmed dates. An admin can override a date, with the change logged. |
| Tx size | ALT per moment, plus the 2-transaction fallback with unwind |
| Regulatory | Geo-block the US, UK and Canada at the API (IP plus a self-attestation checkbox). No "option" wording. Phoenix is also not available in the US. |

## 9. Open questions (updated from brand.md §16)
1. Flight: the maximum builder fee in bps, the program ID, and the TS client config field. The docs don't state them; ask the Phoenix team.
2. ~~Which names are isolated-margin.~~ Resolved: isolation comes from subaccounts on any market. Confirm with Phoenix whether delegated close through `buildDelegateTrader` covers isolated subaccounts.
3. Whether Phoenix accepts CPI from a router on mainnet (the `cpi` feature exists in the crate), or whether we compose at the transaction level.
4. How much we seed per protection market (answered in B3).
5. Confirmed earnings dates for Oracle and Micron.
6. ~~Pyth equity feed availability on devnet.~~ Superseded by R5: Hermes needs a key; prices come from the Phoenix relay.
7. The desk.sol SNS name, domain and handle.
8. A licensed news source for the moment page before mainnet (Google News RSS terms are non-commercial). Nasdaq's public API (calendar, history, company stats) has the same question.

## 10. Sources (read 2026-12-03)
- Phoenix docs index: https://docs.phoenix.trade/llms.txt
- Rise SDK: https://docs.phoenix.trade/sdk/rise.md · Orders: /sdk/orders.md · Accounts and subaccounts: /sdk/accounts.md · Collateral: /sdk/collateral.md
- Isolated market order REST: https://docs.phoenix.trade/api/trader/build-isolated-market-order-transaction.md
- WebSocket: https://docs.phoenix.trade/api/websocket.md · Builder codes (Flight): https://docs.phoenix.trade/builder-codes.md
- Market specs: https://docs.phoenix.trade/phoenix/real-world-assets/market-specs
- phoenix-rise crate: https://docs.rs/crate/phoenix-rise/latest
- pm-AMM Predict: https://predict-pm-amm.dev/ · devnet kit: https://predict-pm-amm.dev/hackathon.md
- pm-AMM (Mattdgn, alternative): https://github.com/Mattdgn/pm-amm
