# desk.sol: Product Requirements & Build Plan v2 (always-open desk, Solana devnet)

> Source of truth for brand, copy and scope: `brand.md` (repositioned 2026-12-05). This PRD turns it into a build plan **on top of what is already built**.
> Status: v1 (event trades) Phases A–F built and passing on devnet (see §2). v2: V1–V2 built and checked; V3–V4 and V6 built (Hourly parts now paused); **V8 (Trade tab + standalone refund) built and checked on devnet, 14/14**. Open: **V5 refund exit gate** (first run found and fixed the refund-distance bug, re-run pending), V7 launch · updated 2026-12-05.
> The v1 PRD is in git history (`git show ce28dd4:PRD.md`); its decisions still hold unless this file changes them.

> **Direction change (owner decision, 2026-12-05).** Hourly Up/Down is **paused**: the hourly format is ~10x weaker than 15-min even for BTC (Polymarket US first week: $91.8M vs $8.7M), single-stock up/down markets carry <$2k, and the EU/UK treat it as a retail-banned binary (ESMA 2026-07-03). The code stays, switched off. desk.sol is now **earnings moments (home)** plus a **Trade tab: perps on all 59 symbols** with a **"Refund if liquidated" switch**. The refund keeps the §3.2 touch-market engine but no longer needs an Hourly Up/Down market: a *refund window* (HourBook with no Up/Down market, up to 24 h) is created on demand by the first refunded trade in that window. See Phase V8 (§9).

---

## 0. Reality check from the docs (read first)

### 0.1 Still true from v1 (read 2026-12-03/04)
| # | Finding | Impact |
|---|---|---|
| R1 | Phoenix (Rise) has no devnet. | We trade on `desk_perp_sim` (devnet), priced by relayed Phoenix mainnet marks. The Rise adapter stays read-only behind `PERP_VENUE=rise`. |
| R2 | Isolation comes from **subaccounts** (index ≥ 1) on any market. | Each refunded trade gets its own isolated position, like v1 event trades. |
| R3 | Use the **Predict** pm-AMM `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` (same ID on devnet and mainnet), 2% fee on the USDC leg split 50/50 with the market creator. | Every Hourly and refund market is ours, so we earn the creator half. |
| R4 | The pm-AMM has **no oracle**, is unaudited, has a single upgrade key; only the market authority resolves. | Our resolver settles from relayed Phoenix prices and publishes evidence. Size caps stay. |
| R5 | Pyth Hermes needs a paid key. | Prices stay on the **Phoenix price relay** (`post_prices`, oracle key). |
| R6 | Devnet accepts only SBPF v3; build with Agave 4.4.2. | Unchanged. Close buffers after failed deploys. |

### 0.2 New findings for v2 (read 2026-12-05)
| # | Finding | Source | Impact |
|---|---|---|---|
| R7 | **Phoenix prices RWAs 24/7, but off-hours prices are internal.** External sessions (ET): equities and ETFs Sun 20:00 → Fri 20:00; commodities Sun 18:00 → Fri 17:00 with a daily 17:00–18:00 break; FX Sun 17:00 → Fri 17:00. Outside them the index uses **Impact Pricing**: target = S + impact of selling/buying $1,000 on the Phoenix book, approached by an EMA with a **1-hour time constant**. | docs.phoenix.trade/phoenix/real-world-assets/index-price.md, /impact-pricing.md | Weekend Hourly markets settle on Phoenix's **internal** price. It moves slowly (1 h EMA) and is book-driven. The rule text and the UI must say so ("Weekend price: Phoenix order book"). |
| R8 | **Off-hours price bounds = 1 / max leverage from the last external price**, and the matching engine won't execute outside them: NVDA, TSLA, SPY, QQQ 5% (20×); MU 6.67% (15×); SKHY 10% (10×); GOLD, SILVER 4% (25×); WTIOIL, COPPER 5% (20×); USDJPY, EURUSD, GBPUSD 1% (100×). At reopen the index **snaps** to the external price. | /real-world-assets/mark-price-and-bounds.md, /market-specs.md | Weekend moves are capped, so weekend refund levels must sit inside the bound or they can never touch. The **Sunday reopen snap** is the biggest weekend risk (a gap at one instant); the hour that contains the reopen is labelled **Reopen hour**. |
| R9 | **RWA mark price** = median(adjusted oracle, book price, oracle + 375-slot EMA of (book mid − oracle)); EMA window 9,000 slots during internal periods. | /real-world-assets/mark-price-and-bounds.md | The relay keeps posting `mark_price` from `GET /v1/market/{symbol}/stats/latest`; settlement uses that number. |
| R10 | **Commodities and FX are on Phoenix but not on our sim.** GOLD 25× and WTIOIL 20× are **isolated-only**; USDJPY 100× is cross; FX fees are 1/10 of base (taker 0.0035%). | /market-specs.md | market-sync must add `GOLD`, `SILVER`, `WTIOIL`, `COPPER`, `USDJPY`, `EURUSD`, `GBPUSD` (today it mirrors equities/ETFs only). **Live API (2026-12-05):** FX markets have `assetClass: null` and `classifications: ["fx"]`, and **no `calendar`**; commodities use `cme_commodities.json`, equities `us_equities_extended.json`. |
| R11 | **Liquidation**: a position is liquidatable when effective collateral < maintenance margin; `M_maintenance = M_initial × f_maintenance`, `M_initial = notional / max leverage of the size tier`. Per-market factors come from `GET /v1/view/exchange/market/{symbol}` → `riskFactors.maintenance(Bps)`. Isolated subaccounts can't draw from cross. The docs give only a cross liquidation-price formula and **no liquidation fee**. | /margin-and-risk/margin-math.md, /liquidations.md, /collateral-and-accounts/accounts.md, /api/exchange/get-market.md | The sim already stores `mm_bps = maintenanceBps / maxLeverage` (v1 market-sync). Isolated liquidation distance from entry: **x = 1/L − mm** (L = chosen leverage). The refund design (§3.2) is built on this. |
| R12 | Phoenix trader state exposes `snapshot.subaccounts[i].margin.positions[symbol].liquidationPrice` (`"-1"` if none) and `riskTier` via `GET /v1/trader/state/{authority}`. Mark price: `GET /v1/market/{symbol}/mark-price` → `{markPrice:{price,slot}}`. WS `wss://perp-api.phoenix.trade/v1/ws`: `marketStatsV2` (markPrice, markPriceSlot), `fills` (incl. `LiquidateViaMarketOrder`), `candles`. | /api/trader/get-trader-state.md, /api/exchange/get-mark-price.md, /api/websocket.md | Mainnet adapter reads liquidation price from trader state. The Rise adapter gains `liquidationPrice()`. |
| R13 | **pm-AMM lifecycle** (on-chain reference): `initialize_market` needs `end_ts ∈ [now+300 s, now+50 y]`, `initial_price_bps` 0 (=50/50) or 100–9900. Liquidity is `L_eff = L0·√(T−t)` (decays to the end). **Swaps are allowed until `time_remaining > 0`** and not after resolution. `withdraw_liquidity` works **while live** and returns proportional YES + NO (auto-claims residuals); after resolution LPs use `claim_lp_residuals` → `claim_winnings` (1 USDC per winning token). `redeem_pair` turns YES+NO into USDC 1:1 at any time. `resolve_market` is authority-only after `end_ts`, no max delay. Rent is ~0.04–0.05 SOL per market (hackathon page; not stated in the reference). | github.com/sparkfun-labs/pm-amm/blob/main/doc/api-reference.md, predict-pm-amm.dev/hackathon.md, `@pm-amm/sdk@0.2.0` llms.txt | (a) A 1-hour market is allowed. (b) **We can't stop direct swaps** against our liquidity in the last seconds; our defence is to **withdraw our liquidity at T−120 s** (§3.1.4), which acts as the trading cutoff. (c) Rent makes market count a real cost (§3.4). |
| R14 | **Flight builder codes**: registration at flight.phoenix.trade ties a builder wallet to a fee-collecting trader account; fee bps set at registration; no cap or minimum documented; fees add to base (taker 3.5 bps, maker 0.5 bps); **Flight in Rise is beta**. The request field names `flightBuilderAuthority` / `flightFeeCollectorTrader` that v1 used **do not appear in the docs we read**: the SDK wraps orders automatically once the client has the builder authority. | docs.phoenix.trade/builder-codes.md, /sdk/orders.md | Mainnet adapter: configure the Rise client with the builder authority instead of hand-written fields. Confirm with Phoenix (§11). |

Devnet collateral is unchanged: mUSDC `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ` (6 dp), faucet 1,000 mUSDC per wallet per hour.

---

## 1. Goal & success criteria (devnet v2)

**Goal:** a user with a devnet wallet can, at **any hour of any day**, take an Hourly Up/Down position or a refunded trade on NVDA, SK Hynix, gold, oil or USDJPY; both settle without user action; and **every liquidated refunded trade is refunded**.

**Done when:**
1. The timeline shows the current and next hour for every Hourly symbol, 24/7, with live price, the hour's open price, the published rule and a live quote. Weekend and reopen hours are labelled.
2. "Take Up/Down" is **one signature**; money that leaves the wallet ≤ the amount shown.
3. "Open with refund" is **one signature**: opens the isolated perp and buys the refund in one transaction (v1's atomic open, reused).
4. At hour end, without user action: Hourly positions are resolved and paid; refunded trades are closed by the keeper; refund markets are resolved and paid.
5. Invariants on 100% of settled positions:
   - **I1** `debit ≤ amount` (Hourly) and `debit ≤ max_loss` (refunded; v1 invariant).
   - **I2** **liquidated ⇒ refunded**: every refunded trade whose perp was liquidated has its refund market resolved YES and its refund paid.
   - **I3** every market resolved by its published rule, with evidence.
6. `scripts/e2e-hours.ts` passes on devnet (§9, Phase V5): 3 symbols × 3 hours, 30 positions, up / down / flat hours, one liquidation, one weekend-style bounded hour.

**Non-goals for v2:** mainnet, real Phoenix routing (adapter stays flagged off), windows under 15 minutes, parlays, Solflare integration, local currency, outside LPs.

---

## 2. What already exists (v1, built and checked) and how v2 uses it

| Built (v1) | Where | v2 use |
|---|---|---|
| `desk_perp_sim` (devnet, relay-priced, isolated per position, liquidation pays ≤ margin) — `FpDtebYJHyH9o2XvXn93zmCakbCkHRKaNmCbajB19vba` | `programs/desk_perp_sim` | Perp leg of refunded trades. **Add** commodity and FX markets (R10). No program change expected. |
| `desk_router` (atomic perp + pm-AMM open, balance-checked cap, escrowed YES/NO, permissionless claim, keeper close, liquidate, force-close) — `CaTBesYqZ4siccy7bPcTPBvpJLQVv16Gf91uhVjhqfRE`, Config `GJ7qowxRfoDSYnzUByV4z1TQ7vpkKzPYdfQHGxeWPR81` | `programs/desk_router` | **Extend** (upgrade, same ID): `HourBook` account, Hourly positions, refund-level check (§5). Existing event-trade instructions stay. |
| Price relay (`post_prices`, oracle key; open txs carry their own price post) | `services/workers/src/price-relay.ts`, `/trades/build` | Settlement source for every Hourly and refund market. Cron tick posts at least every minute for symbols with live hours. |
| pm-AMM adapter (`PmAmmVenue`: createMarket, quoteBuyYes, buildBuyYes, resolve, buildClaim; vendored `quoteSwap`) | `packages/venues/src/pmamm*.ts` | Add `buildBuyNo`, `buildWithdrawLiquidity`, `buildRedeemPair`, `buildClaimLpResiduals`. |
| Quote engine (`M + P + fees ≤ max_loss`, property-tested) | `packages/quote` | Add `quoteHourly` and `quoteRefunded` (§3). |
| Workers on one tick (market-creator → snapshots → keeper → resolver → claimer → invariant-checker), liquidator, calendar-sync, market-sync | `services/workers` | Add hour jobs (§6.3). Calendar-sync now only **marks busy hours**. |
| API (Fastify, zod contract, `/openapi.json`, `deskApi` client), WS `/live`, `/cron/*`, geofence | `services/api`, `packages/shared`, `packages/sdk` | Add `/hours`, `/hourly/*`, `/refunded/*` (§7). |
| Serverless hosting plan (Vercel Hobby, Neon, Upstash, cron-job.org every minute) | `docs/deploy-vercel.md` | Unchanged. The one-minute tick is the settlement clock (see §3.4). |
| Frontend (app shell, wallet-standard, add funds, moment page, trade sheet, live, result card, your trades) | `frontend/` | Rework: timeline home, Hourly sheet, refunded sheet; reuse shell, live and result screens (§8). |
| Measured facts: open ≈ 731k CU and 570 B with ALT; pm-AMM swap ≈ 370k CU (655k in a full send); ~$5,000 seed keeps a $50 buy < 10% impact at open | `docs/tx-size.md`, `docs/pm-liquidity.md` | Budgets for §3.4 and §5.4. |

---

## 3. The two products, made precise

### 3.1 Hourly (Up/Down for one hour)

**3.1.1 Inputs:** `symbol`, `side` (`UP` | `DOWN`), `amount_usd` (presets $5, $10, $20, $50; custom 1–250).

**3.1.2 The hour market.** One pm-AMM binary market per symbol per hour.
- Question (published rule): *"Will {SYMBOL}'s Phoenix mark price at {HH+1}:00:00 UTC be above its Phoenix mark price at {HH}:00:00 UTC?"* YES = Up, NO = Down. A tie resolves NO.
- **Reference prices.** *Open:* the Phoenix mark posted **in the transaction that opens the market** (stored in the `HourBook`, shown to users, and the base for the touch levels). *Close:* the first relayed Phoenix mark posted on-chain at or after HH+1:00, if posted within 60 s; otherwise the last one posted before it. The relay post's Phoenix `timestamp_ms` and mainnet slot go in the evidence (v1 rule, `SNAPSHOT_LATE_S`). *Changed in V3:* the open was "first post at or after HH:00"; the relay runs as its own loop, so a relay post can land between HH:00 and the opening tx, and the open would then differ from the on-chain `HourBook` price.
- **Weekend / closed-session hours** (R7): same rule; the price is Phoenix's internal price. Rule text adds "During {session} closures this is Phoenix's order-book price, bounded ±{bound}% from the last session price."
- **Reopen hour** (the hour containing Sun 20:00 ET for equities, Sun 18:00 ET commodities, Sun 17:00 ET FX): tradable, labelled, rule notes the snap (R8).
- Created at **HH:00 by the tick** with `end_ts = HH+1:00:00`, `initial_price_bps = 5000`, seeded with `HOURLY_SEED_USD` from the LP key, and its open price posted **in the same transaction** (price post + `initialize_market` + `deposit_liquidity`).

**3.1.3 Taking a side.** Router instruction `take_hour` (§5.2): swaps `amount` USDC → YES (Up) or → NO (Down) into an escrow owned by an `HourPosition` PDA, so payout needs no user signature (v1 escrow pattern). `min_out` from the vendored `quoteSwap` with the 2% fee.
- Shown: price per side (e.g. Up 0.52), "If you're right: $X" = tokens out × $1.
- Debit = `amount` exactly. **What you can lose = amount.**

**3.1.4 Trading cutoff = our liquidity leaves at T−120 s.** pm-AMM swaps are allowed to the last second (R13), so bots could trade against near-certain outcomes. At `end_ts − 120 s` the `lp-withdrawer` job calls `withdraw_liquidity` for all our shares (returns YES+NO), then `redeem_pair` on the matched amount (→ USDC). Any unmatched side is held to `claim_winnings` after resolution. The API stops quoting at T−180 s; the router refuses `take_hour` after `end_ts − HOURLY_CUTOFF_S` (default 180). Direct swaps after that hit an empty pool.

**3.1.5 Settlement.** After `end_ts`: resolver resolves YES/NO from the two reference prices (evidence JSON, as v1). `claim_hour` (permissionless) claims into the escrow and forwards every unit to the user; the claimer job runs it for all positions.

### 3.2 Refunded trades (leverage with a refund if liquidated)

**3.2.1 Inputs:** `symbol`, `side`, `amount_usd` (total debit; presets $20, $50, $100; custom 10–250). **Leverage is set by the desk** so that your liquidation price is the hour's refund level (below), and shown before signing. *(brand.md §4 lists 2×/5×/10× presets; see decision D3 in §11.)*

**3.2.2 The refund levels.** For each symbol and hour, the hour's open price `S0` defines two **touch levels**:
- `down_level = S0 × (1 − d)` (refund for **Up** trades), `up_level = S0 × (1 + d)` (refund for **Down** trades).
- `d` per symbol from config (`REFUND_DISTANCE_BPS`), proposal: NVDA 400, TSLA 500, MU 500, SKHY 600, GOLD 250, WTIOIL 350, USDJPY 60. **Off-hours:** `d` must be < the session bound (R8) or the level can never touch; the worker uses `min(d, 0.8 × bound)` when the session is closed. **Floor (V8, 2026-12-05):** `d ≥ mm + 100 bps` (`refundDistanceFor`, `services/api/src/hours-view.ts`). Without it the §3.2.3 step-1 refusal (`x ≤ mm + ε`) made refunds unquotable on all 34 10× markets (mm 5%) and the four 5× markets (mm 10%); AMD now gets 6% at ~9×, while 20× and 100× markets keep their distances.
- **Touch rule** (published): *"YES if any relayed Phoenix mark price for {SYMBOL} posted on-chain between {HH}:00:00 and {HH+1}:00:00 UTC is at or below {down_level}"* (mirror for up). These are the **same price posts the sim liquidates on**, which is what makes I2 provable (3.2.4).

**3.2.3 Sizing (pure, `quoteRefunded`).** Given entry mark `E` (fresh relay post in the same tx), the sim's `mm` (maintenance as a fraction of notional) and `max_leverage`:
1. Distance from entry to the level: `x = (E − down_level) / E` (Up) or `(up_level − E) / E` (Down). Refuse if `x ≤ mm + ε` ("Too close to this hour's refund level. Next hour opens at …").
2. Leverage so that the sim's liquidation price is **at or beyond** the level: `L = floor_to_bps( 1 / (x + mm) )`, capped at `max_leverage`. If capped, the liquidation price sits further away than the level, which is still safe for I2.
3. Refund size `R` (YES tokens) = `REFUND_SHARE` (default 60%) of margin `M`.
4. Premium `P` = USDC to buy `R` YES on the touch market (vendored `quoteSwap`, 2% fee inside `P`).
5. Solve `M + P + fees ≤ amount` (reuse v1 engine; fees = sim taker open + close + network).
6. Output: `L`, `M`, `notional`, `liq_price`, `level`, `R`, `P`, `refund_if_liquidated = R`, quote expiry 15 s.
- Shown: "Refund if liquidated: $R (refund cost $P)", "Liquidation price: $liq", "Leverage: L×".

**3.2.4 Why "liquidated ⇒ refunded" holds (I2).** The sim liquidates a long only when a relayed price ≤ `liq_price` is on-chain, and the router enforces `liq_price ≤ down_level` at open (§5.2, computed from the sim position's entry, leverage and `mm_bps`). So any liquidation implies a posted price ≤ `down_level` inside the hour, so the touch market resolves YES and the escrowed YES tokens pay `R`. (The converse, touch without liquidation, simply pays the user and keeps the trade open.) The invariant checker verifies I2 on every settled trade.

**3.2.5 Window.** A refunded trade lives **within one hour**: the keeper closes it at `window_close = end_ts − REFUND_CLOSE_LEAD_S` (120 s; v1 `close_event_trade` / `force_close`). *Changed in V2:* closing at `end_ts` would let a post just after the hour liquidate a trade before the keeper's next tick, with no touch counted (the touch window ends at `end_ts`), breaking I2. Closing inside the window keeps every price the position can be liquidated on inside the touch window; the invariant checker flags any perp leg closed after `end_ts`. The UI offers "Open again for next hour" on the result. Refunded trades open until `end_ts − REFUND_CUTOFF_S` (default 600, so the touch market has ≥ 300 s left, R13).

**3.2.6 Touch markets are created lazily.** The first refunded-trade quote for a symbol/hour/side triggers `POST /refunded/prepare` (server-signed by the market-creator key): `initialize_market(end_ts = HH+1:00, initial_price_bps = touch prior)` + `deposit_liquidity(REFUND_SEED_USD)` + writes the level into the `HourBook`. The user's build waits for it (≈ 2–5 s). Initial price = model probability of touching `d` in the remaining time (Brownian estimate from the symbol's hourly σ, floored at 1%).

### 3.3 Busy hours (events, folded in)
v1's calendar-sync keeps running and earnings moments stay a live product next to Hourly (owner decision, 2026-12-05). It also marks hours: earnings (report hour and the next session open), Fed, CPI, jobs. A busy hour gets a label and a larger `HOURLY_SEED_USD` multiplier.

### 3.4 Market count, rent and the settlement clock
- Markets per day = `24 × hourly_symbols` + touch markets actually used (≤ `24 × 2 × refund_symbols`). At ~0.045 SOL each (R13, unconfirmed), 5 Hourly symbols = 120 markets/day ≈ **5.4 SOL/day** before touch markets. Devnet SOL is hand-funded (faucet.solana.com), so **v2 starts with 3 Hourly symbols** (`HOURLY_SYMBOLS=NVDA,GOLD,SKHY`; 72/day ≈ 3.2 SOL/day) and adds WTIOIL, USDJPY when funding allows. Open question Q1: can market accounts be closed to reclaim rent.
- The serverless tick runs every minute, so: hour creation lands at HH:00–HH:01; price posts are ≥ 1/min while any hour is live; liquidations act on the next post. All rules are written against **posted** prices, so the minute granularity is part of the rule, not an error.

### 3.5 Lifecycle states
- Hour: `SCHEDULED → OPEN (created, seeded) → CUTOFF (T−180 s) → LP_WITHDRAWN (T−120 s) → ENDED → RESOLVED → LP_RECLAIMED`.
- Hourly position: `OPEN → RESOLVED → PAID`.
- Refunded trade: v1 states (`Open → PerpClosed | ProtectionClaimed → Settled`), with `window_close = end_ts`.

---

## 4. Architecture (delta on v1)

```
                ┌───────────── Frontend (Next.js) ─────────────┐
                │ Timeline · Hourly sheet · Refunded sheet ·    │
                │ Live · Result · Your trades                   │
                └───────────────▲──────────────┬────────────────┘
                                │ REST + WS    │ signs (wallet-standard)
┌───────────────────────────────┴──────────────▼────────────────────────┐
│ desk-api: + /hours · /hourly/quote|build · /refunded/quote|prepare|   │
│   build · (v1 /trades/*, /live, /status, /resolutions, /cron/* kept)  │
├──────────────┬──────────────────┬──────────────────┬──────────────────┤
│ PerpVenue    │ ProtectionVenue  │ PriceFeed        │ Store (Postgres) │
│ (sim/rise)   │ PmAmmVenue +LP   │ Phoenix relay    │ + hours,         │
│              │ ops              │                  │ hour_positions   │
├──────────────┴──────────────────┴──────────────────┴──────────────────┤
│ /cron/tick: price-relay → hour-creator → lp-withdrawer → snapshots →  │
│  liquidator → keeper → hour-resolver → claimer → lp-reclaimer →       │
│  invariant-checker · hourly: calendar-sync (busy hours) · daily:      │
│  market-sync (+ commodities, FX)                                      │
└───────────────────────────────────────────────────────────────────────┘
On-chain (devnet): desk_perp_sim (unchanged program, more markets) ·
  desk_router v2 (upgrade: HourBook, HourPosition, take_hour, claim_hour,
  open_refunded_trade) · pm-AMM Predict (external)
```

The "vault" in brand.md is, in v2, **the LP key's positions across all hour and touch markets**, tracked as one P&L in the database (`vault_ledger`). An on-chain vault program is phase 3.

---

## 5. On-chain changes

### 5.1 `desk_perp_sim`
No code change planned. market-sync initialises `GOLD`, `SILVER`, `WTIOIL`, `COPPER`, `USDJPY`, `EURUSD`, `GBPUSD` with Phoenix parameters (max leverage = first tier, `mm_bps = maintenanceBps / maxLeverage`, taker fee). **Check** that the symbol length fits `SimMarket.symbol` and that `post_prices` accepts USDJPY's scale (price ≈ 150, e8 fixed point).

### 5.2 `desk_router` v2 (program upgrade, same ID)
New accounts:
- `HourBook` PDA `["hour", symbol, hour_start_ts]`: `symbol, hour_start, end_ts, open_e8, open_slot, updown_market, down_level_e8, up_level_e8, touch_down_market (default = none), touch_up_market, session_flags (closed, reopen, busy), bump`. Written only by `Config.market_creator`.
- `HourPosition` PDA `["hpos", user, hour_book, nonce]`: `user, hour_book, side, amount, tokens, debit, payout, state, opened_at, settled_at, bump`. Owns YES/NO escrow ATAs.
- ~~`Config` gains …~~ **Built as a separate `HourConfig` PDA** `["hour_config"]` (`hourly_cutoff_s`, `refund_cutoff_s`, `refund_close_lead_s`, `max_hour_amount`), so the deployed v1 `Config` keeps its size. `set_hour_config` (admin) creates or updates it.
- `RefundLink` PDA `["refund", trade]`: `trade, hour_book, level_e8, liq_price_e8`. Exists only if the refund-level check passed when the trade opened, so "this trade is refunded" is an on-chain fact.

New instructions:
- `init_hour_book(args)` — market_creator only; checks `updown_market.authority == market_creator`, `end_ts == hour_start + 3600`, mint.
- `set_touch_market(dir, market, level_e8)` — market_creator only, once per direction, `market.end_ts == end_ts`.
- `take_hour(nonce, side, amount, min_out)` — `now < end_ts − hourly_cutoff_s`, `amount ≤ max_hour_amount`; CPI pm-AMM `swap(usdcToYes | usdcToNo)` into escrow; balance check `debit ≤ amount`; emit `HourTaken`.
- `claim_hour()` — permissionless after resolution; CPI `claim_winnings`, forward all to user, close escrows; emit `HourPaid{payout}`.
- **Built differently:** v1 `open_event_trade` is unchanged; a refunded trade is `open_event_trade` (on the touch market) **followed in the same transaction by `register_refunded_trade`**, which checks the conditions below, writes the `RefundLink`, and reverts the open if anything fails. The level check runs the **sim's own math and rounding**: one price unit beyond the level the position must not be liquidatable (liquidation is monotone in price). The closed-form `liq = E × (1 − 1/L + mm)` is off by the sim's floor rounding and would accept a level exactly at the textbook liquidation price, which the sim liquidates a hair inside. Original plan: `open_refunded_trade(args)` — wraps v1 `open_event_trade` with: `pm_market == hour_book.touch_{dir}_market`, `window_close == hour_book.end_ts`, `now < end_ts − refund_cutoff_s`, and the **refund-level check**: from the sim position just opened (entry `E`, leverage, `mm_bps`), compute `liq = E × (1 − 1/L + mm)` (long) / `E × (1 + 1/L − mm)` (short) with checked integer math, require `liq ≤ down_level` (long) / `liq ≥ up_level` (short). Moment ID = `{SYMBOL}-{YYYYMMDDHH}`.
- v1 instructions unchanged; keeper `close_event_trade` at `end_ts` serves refunded trades.

Security: same rules as v1 (checked math, pinned program IDs, no arbitrary CPI, router holds nothing after return). **LiteSVM tests**: cutoff enforced; take/claim roundtrip; refund-level check rejects a leverage whose liquidation price is inside the level; I2 property test (random price paths through the sim: every liquidation coincides with a posted price beyond the level).

### 5.3 pm-AMM usage (no changes to the external program)
Per hour market: `initialize_market` + `deposit_liquidity` (creator), user `swap` via router, `withdraw_liquidity` + `redeem_pair` at T−120 s, `resolve_market` after `end_ts`, `claim_winnings` (users via router, LP directly), `claim_lp_residuals` for anything left.

### 5.4 Transaction budget
- `take_hour`: price post + router CPI swap (≈ 370k CU in the swap) — target ≤ 600k CU, 1 signature (+ oracle co-sign as in v1).
- `open_refunded_trade`: v1 open (731k CU, 570 B with ALT) + the level check (small). ALT per **symbol** (markets change hourly, so the ALT holds the static set: programs, mint, sim market, vaults; hour accounts are added per tx). **Check** the size with two fresh pm-AMM markets not in the ALT; fallback = per-hour ALT created by hour-creator.
- Hour creation: price post + `initialize_market` + `deposit_liquidity` + `init_hour_book` — **check** it fits one tx; fallback two txs (market, then book).

---

## 6. Backend changes

### 6.1 Data model (Drizzle, migration `0002_hours`)
- `hours(id, symbol, hour_start, end_ts, session[OPEN|CLOSED|REOPEN], busy_label, open_price_e8, open_post_tx, close_price_e8, close_post_tx, updown_market, hour_book_pda, down_level_e8, up_level_e8, touch_down_market, touch_up_market, state, resolution_updown, resolution_touch_down, resolution_touch_up, evidence_json)`
- `hour_positions(id, user_pubkey, hour_id, side, amount, tokens, pda, open_tx, claim_tx, payout, state)` (chain is source of truth, as v1)
- `price_posts(symbol, market, price_e8, phoenix_ts, mainnet_slot, tx, devnet_slot, block_time, seq, applied)` — **every** `post_prices` entry that landed (relay rounds and the posts inside user txs), indexed from the oracle key's finalized signatures; `applied` mirrors the program (newer `publish_ts` than the market's last applied one). Built in V1 as migration `0001_v2_markets` with `indexer_cursors` and `symbols.asset_class`.
- `vault_ledger(market, kind[SEED|WITHDRAW|REDEEM|CLAIM|RESIDUAL|FEE], usdc_delta, tokens_json, tx, ts)`
- v1 tables unchanged; `event_trades` also holds refunded trades (moment = hour id).

### 6.2 Packages
- `packages/quote`: `quoteHourly({poolState, side, amount})`, `quoteRefunded({E, mm, maxLev, level, refundShare, touchPool, fees, amount})`, `touchPrior({σ_hour, d, remaining_s})`. Property tests: `debit ≤ amount`; `liq` beyond level for all inputs; refusal when `x ≤ mm + ε`.
- `packages/venues`: `PmAmmVenue.buildBuyNo`, `buildWithdrawLiquidity`, `buildRedeemPair`, `buildClaimLpResiduals`, `lpShares(market)`. `RisePerpVenue.liquidationPrice(authority, subaccount, symbol)` from trader state (R12).
- `packages/shared`: zod schemas `HourView`, `HourlyQuote`, `RefundedQuote`, `HourPositionView`; regenerate `docs/openapi.json`.

### 6.3 Workers (added to `/cron/tick`, idempotent, Redis-locked)
1. **price-relay**: posts every Hourly symbol at least once per tick while an hour is live (v1 relay, wider symbol set). **price-indexer** (built, V1) writes every landed post to `price_posts`: it walks the oracle key's signatures, so posts carried inside user txs are caught too. Resolution and the I2 check read only `applied` rows, which are exactly the prices the sim liquidated on.
2. **hour-creator**: at/after HH:00, for each `HOURLY_SYMBOLS` symbol without a book: one tx = price post + `initialize_market` + `deposit_liquidity(HOURLY_SEED_USD × busy multiplier)` + `init_hour_book`. Computes session flags from Phoenix session times (R7; Phoenix `calendarUri` already used by v1 calendar-sync).
3. **lp-withdrawer**: at `end_ts − 120 s` for every hour and touch market: `withdraw_liquidity(all shares)` → `redeem_pair(min(yes,no))`. Ledger entries.
4. **liquidator / keeper**: v1 jobs; keeper closes refunded trades at `end_ts`.
5. **hour-resolver**: after `end_ts`: Up/Down from the boundary posts (3.1.2); touch markets from `price_posts` in the hour vs level (3.2.2); `resolve_market`; evidence JSON lists the posts used with their txs.
6. **claimer**: `claim_hour` for Hourly positions; v1 `claim_protection` for refunds.
7. **lp-reclaimer**: `claim_winnings` on the LP's leftover winning side + `claim_lp_residuals`. Ledger entries.
8. **invariant-checker**: I1, I2, I3 (§1) + **vault report** (fees earned vs LP P&L per hour, per symbol, weekend vs weekday) to `/invariants` and alerts.
9. **calendar-sync** (hourly): busy-hour labels only.
10. **market-sync** (daily): + commodities and FX (R10).

### 6.4 Configuration (env, all with defaults)
`HOURLY_SYMBOLS=NVDA,GOLD,SKHY` · `REFUND_SYMBOLS=NVDA,GOLD,SKHY` · `HOURLY_SEED_USD=500` (devnet) · `BUSY_SEED_MULTIPLIER=3` · `REFUND_SEED_USD=300` · `REFUND_DISTANCE_BPS=NVDA:400,GOLD:250,SKHY:600,...` · `REFUND_SHARE_BPS=6000` · `HOURLY_CUTOFF_S=180` · `REFUND_CUTOFF_S=600` · `LP_WITHDRAW_LEAD_S=120` · `MAX_HOUR_AMOUNT_USD=250`.

---

## 7. API (added; v1 routes stay)

| Method | Path | Purpose |
|---|---|---|
| GET | `/hours?symbols=&from=&to=` | Timeline: current + upcoming hours per symbol, session label, busy label, open price, live price, Up/Down prices, cutoff time, rule text |
| GET | `/hours/:id` | Detail: rule, evidence when resolved, touch levels and markets, pool state |
| POST | `/hourly/quote` | `{hour_id, side, amount}` → `HourlyQuote{price, tokens_out, if_right, min_out, expires_at}` |
| POST | `/hourly/build` | `{quote_id, user}` → unsigned v0 tx (oracle-co-signed price post + `take_hour`), `position_id` |
| POST | `/refunded/quote` | `{hour_id, side, amount}` → `RefundedQuote{leverage, margin, notional, liq_price, level, refund, refund_cost, expires_at}` or `{tradable:false, reason}` |
| POST | `/refunded/prepare` | `{hour_id, side}` → creates the touch market if missing (server-signed); idempotent |
| POST | `/refunded/build` | `{quote_id, user}` → unsigned v0 tx (price post + `open_refunded_trade`), `trade_id` |
| POST | `/positions/:id/submitted` | `{signature}` (Hourly; refunded trades keep `/trades/:id/submitted`) |
| GET | `/positions?user=` | Hourly positions + refunded trades in one list |
| WS | `/live?symbols=&hour=&position=` | + Up/Down prices and countdown for the hour |
| GET | `/vault` | Public vault report (fees, LP P&L, per symbol, weekend split) |

Same rules as v1: the server never signs for the user (only the oracle price post and the market-creator `prepare` tx); geofence US/UK/CA (451); every response has `tradable` + plain-English `reason`.

---

## 8. Frontend changes (`frontend/`)

Per the owner's standing instruction: **no automated frontend or browser tests**; changes are reported as untested and checked manually.

- **Both products are first-class (owner decision, 2026-12-05).** Earnings stays home: `/app` is the moment calendar and `/app/m/[id]` the earnings sheet, unchanged and always on. Hourly gets its own tab.
- **Hourly timeline** (`/app/hourly`): rows per symbol (logo, live price, this hour's open, Up/Down prices, countdown to cutoff), a strip of the next 6 hours, busy/weekend/reopen labels.
- **Hourly sheet** (`/app/h/[hourId]`): price chart for the hour with the open line, Up/Down, amount presets, "If you're right: $X", rule disclosure, "Take Up · $20" (Signal on the button).
- **Refunded sheet** (same page, second tab "With leverage"): side, amount, shown leverage, liquidation price, **"Refund if liquidated: $60 (refund cost $3)"** with the refund number in Signal, cutoff notice.
- **Live** (`/app/t/[id]`, reused): countdown to hour end, open line, refund level line, P&L; "Liquidated, refund lands at {end}" state.
- **Result** (reused): brand.md §8 copy (win, loss, liquidated-and-refunded), "Next hour" CTA, share card.
- **Your trades** (reused): both position kinds.
- Copy pass against brand.md §8 words: no "bet", "insurance", "guarantee", "margin", "stake" in UI.

---

## 9. Build plan (each step ends with a check)

### Phase V1: Markets for every hour (sim + data)
- **V1.1** ✅ market-sync adds commodities and FX (R10). Passed 2026-12-05 (Saturday, all sessions closed): 59/59, max age 23 s, all within 1%. **Check:** `scripts/sim-check.ts` passes for 52 + 7 markets; GOLD, WTIOIL, USDJPY prices fresh and within 1% of Phoenix mark, including outside their sessions.
- **V1.2** ✅ (one gap, fixed) `price_posts` table + **price-indexer** (in `/cron/tick`, `services/workers/src/price-indexer.ts`). ~240 ms per tx on our RPC; capped at 120 txs per run. Run 2026-12-05 15:08–16:06 UTC (relay loop, 58 min): GOLD and SKHY 58/58 minutes, **NVDA 57/58**. 542 posts, all with tx and Phoenix timestamp, 14 correctly marked skipped. The gap: one relay tx expired before landing (block height exceeded) and the round gave up, leaving NVDA 93 s without a post (over the sim's 60 s age limit). Fix: the relay retries a failed batch once with a fresh blockhash and no longer drops the other batches. Not rerun (devnet runs kept to a minimum); V3's continuous relay exercises it. **Check:** one hour of posts for 3 symbols, ≥ 1/min, each with tx and Phoenix timestamp.
- **V1.3** ✅ session model in `packages/shared/src/sessions.ts` (`hourSession`, `offHoursBoundBps`; ET helpers moved there and fixed for DST-change Sundays). An hour is REOPEN if a reopen falls in [start, end] (boundaries included, since a snap on a boundary moves that reference price), CLOSED if internal at any moment, else OPEN. Tests use the real Phoenix calendars; reopen instants match Phoenix's `nextMarketTransitionUtc`. **Check:** unit tests for Fri 19:59/20:01 ET, Sun reopen, daily commodity break, a US holiday.

### Phase V2: Router v2
- **V2.1** ✅ `HourConfig`, `HourBook`, `HourPosition`, `RefundLink`, `set_hour_config`, `init_hour_book`, `set_touch_market`, `take_hour`, `claim_hour`, `register_refunded_trade` (§5.2). Passed 2026-12-05: LiteSVM 14/14 (v1 7/7 + 7 new); I2 over 1,000 random paths: 727 opened, 273 refused, 313 liquidated, every liquidation at or beyond its level; plus a 13k-case unit grid. **Check (LiteSVM with the devnet pm-AMM dump):** cutoff; take/claim roundtrip pays exactly tokens × $1; refund-level check; I2 property test over 1,000 random paths; v1 tests still 7/7.
- **V2.2** ✅ upgraded on devnet 2026-12-05 (same ID; program extended by 172,416 B to 495 KB), `HourConfig` `43NB8oPd…` set by `router-bootstrap.ts` (CHECK PASSED), Codama clients regenerated, v2 builders in `@desk/sdk` (`hours.ts`). v1 `e3-cycle.ts` against the upgraded router: 17/17 PASS (second run; the first run had one setup check fail once and was not reproducible). **Check:** `scripts/router-bootstrap.ts` verifies on-chain values; v1 `e3-cycle.ts` still passes.
- **V2.3** ✅ tx sizes, see `docs/tx-size.md`: `take_hour` 872 B, refunded open 947 B with the per-symbol ALT, hour creation 1,066 B and ≤ 843k CU in one tx. **Check:** `take_hour` and `open_refunded_trade` each fit one tx; record in `docs/tx-size.md`.

### Phase V3: Hour workers
- **V3.1** ⏸ hour-creator (paused, V8) (`services/workers/src/hours/{plan,creator}.ts`, `hours` + `vault_ledger` tables). One tx per hour: price post + `initialize_market` + `deposit_liquidity` + `init_hour_book`, ~565k CU. First devnet round 2026-12-05 16:20 UTC (10-min test hours, 50 mUSDC seed): NVDA, GOLD, SKHY created 3 s after the boundary, sessions CLOSED (Saturday), all three opens match the post in their own tx. The 6-hour run is folded into the V3.4 run. **Check:** 3 symbols × 6 consecutive hours created within 60 s of HH:00, open price = the post in the same tx.
- **V3.2** ✅ lp-withdrawer + lp-reclaimer + `vault_ledger` (`services/workers/src/hours/lp.ts`). Every ledger amount is the LP wallet's USDC change read from the tx's token balances; creator fees are booked as FEE from the market's other txs. Withdrawals run in parallel across hours. Devnet 2026-12-05 (the 16:20 test hours, one outside 5 mUSDC swap on NVDA): withdrawn at T−120 s; a direct swap after it fails with pm-AMM `InsufficientLiquidity` (6004, pool reserves 0/0). After resolution all three hours reconcile: ledger = chain to the base unit, nothing left to claim (NVDA +4.949999 = 5 swapped − 0.05 DAO fee − 1 unit rounding dust; GOLD and SKHY −1 unit dust). **Check:** after resolution the LP key's USDC + claimable equals ledger total to the base unit; a direct swap after T−120 s fails for lack of liquidity.
- **V3.3** ✅ hour-resolver (`hours/resolve.ts` pure + tested, `hours/resolver.ts`). Waits until the price indexer is past end + 60 s; touch levels and markets come from the on-chain `HourBook`; a market already resolved the other way is an error. Devnet: the three test hours resolved DOWN by the tie rule (no post within 60 s of the close, so the close is the opening post) and a replay of `price_posts` matches the stored evidence. Touch resolution is unit-tested; it runs live once V4 creates touch markets. **Check:** resolutions match a replay of `price_posts`; tie → NO tested.
- **V3.4** ⏸ hour-claimer + invariant-checker (`hours/settle.ts`): I1 debit ≤ amount; I2 via the sim's `PositionClosed.liquidated` event (the only on-chain record of a liquidation, decoded by `SimClient.decodePositionClosed`); I3 replays recent resolutions from `price_posts` and checks every paid position got its tokens iff its side won; vault report per hour, symbol, session and weekend. Merged into `/invariants` (`ok` = no breaches of any kind) with one alert per breach. The 6-hour devnet run (17:00–23:00 UTC) was **cancelled at 17:55 UTC** when Hourly was paused (V8); the hours it opened (16:00 and 17:00 UTC) settle through the normal withdraw/resolve/claim steps, which stay on. The 3-hour `/invariants` gate no longer applies to Hourly; the refund paths it covers (I2, I3 touch replay) are exercised by refund windows. **Check (was):** `/invariants` green on a 3-hour run.

### Phase V4: Quotes and API
- **V4.1** ✅ `quoteHourly`, `quoteRefunded`, `touchLevels`, `touchPrior` (`packages/quote/src/hours.ts`; distances and hourly σ in `@desk/shared`). The refunded quote lowers leverage a step at a time until the router's own level check (mirrored, cross-checked against `venues/sim-math`) passes. 20,000 seeded inputs across both sides, $0.10–$5,000 prices, 20–1,200 bps distances, 1×–100× caps: every quote has debit ≤ amount and the sim's liquidation price at or beyond the level; every refusal is a typed `QuoteError`. **Check:** 20k seeded inputs, `debit ≤ amount`, `liq` beyond level always.
- **V4.2** ✅ routes in §7 (`services/api/src/routes/hours.ts`, pure parts in `hours-view.ts`), zod contract (`@desk/shared` hours-api), `docs/openapi.json` regenerated (`openapi:check` green), `deskApi` v2 methods, WS `hour` frames, `hour_positions` table. Refunded trades carry a compact on-chain moment id `{SYMBOL}-{base36 minutes}` (hour ids can exceed 16 bytes). Sizing assumes the entry may be 20 bps further from the level than the quote price. `/refunded/prepare` also creates the symbol lookup table on first use. Worker `refund-claimer` added (v1's claimer only knows v1 markets). Devnet 2026-12-05 17:04 (`services/workers/src/hours/api-check.ts`): 15/15. The first attempt found prepare's tx over the 600k CU default (deposit ≈ 485k); fixed with a 1.4M limit. Live: Hourly position 799 B, refunded trade 947 B through `register_refunded_trade` (NVDA long 14.8×, liquidation $126.64 vs level $126.89, debit $19.83 of $20). **Check:** live against devnet: timeline for 3 symbols, quotes both products both sides, `prepare` idempotent, geofence 451.

### Phase V5: End-to-end exit gate (re-scoped for V8, 2026-12-05)
- ~~V5.1 `scripts/e2e-hours.ts` (Hourly, 30 positions)~~: dropped with Hourly.
- **V5.1** `services/workers/src/hours/refund-e2e.ts`: one short refund window (API with `REFUND_WINDOW_S=1200`, workers running), two refunded trades on a 10× symbol: UP is liquidated by a real oracle price post below its liquidation price (same tx as the permissionless liquidation, so the resolver sees the touch in `price_posts`), DOWN is held to the window's close. Then no user action. **Check:** UP settles refunded (payout ≥ refund), DOWN settles with no refund, `/invariants` green incl. I2, wallet USDC change = the two positions' P&L to the base unit. **This is the backend exit gate.**
  - Run 1 (18:01 UTC, AMD): window created; UP quote refused (`MOVE_TOO_LARGE`) → refund-distance floor bug, fixed in `db457e7` (see §3.2.2). AMD's window keeps its 4% level for that hour, so the re-run uses another 10× symbol (e.g. AMAT): `API=http://localhost:8788 SYMBOL=AMAT npx tsx src/hours/refund-e2e.ts`. **Pending.**

### Phase V6: Frontend (untested per owner instruction)
- **V6.1** timeline home · **V6.2** Hourly sheet · **V6.3** refunded tab · **V6.4** live/result/your-trades updates · **V6.5** copy pass · **V6.6** `next build` passes.
  - ✅ 2026-12-05, **untested in a browser** (owner checks by hand). `/app/hourly` = Timeline (`components/app/Timeline.tsx`; `/app` stays the earnings calendar): a row per symbol with live price, open, Up/Down in ¢ per $1, state and session label, then a strip of the next 6 hours. `/app/h/[hourId]` (`HourScreen.tsx`): chart with the open and refund-level lines, rule disclosure, and `HourSheet.tsx` with "Hourly" and "With leverage" tabs. The leverage tab shows the refund amount in Signal and the refund cost, prepares the touch market inside the take flow when needed, and shows the cutoff notice. Live and result screens are at `/app/p/[id]` (`PositionScreen.tsx`), a new route instead of reusing `/app/t/[id]` because positions and v1 trades are different records. It covers the liquidated-refund-lands state and brand.md §8 result lines, with a "Next hour" link. Your trades lists both kinds. API addition: `GET /positions/:id`. Copy pass: no "bet / insurance / guarantee / margin / stake" in v2 UI. `next build` green.

### Phase V8: Trade tab and standalone refund (direction change, 2026-12-05) · **built and checked**
- **V8.1 ✅** Router: `init_hour_book` takes no Up/Down market (system program passed as "none"), windows up to 24 h. Devnet upgrade (slot 529820874). LiteSVM 15/15 incl. `refund_only_window`.
- **V8.2 ✅** Workers: Up/Down creation only with `HOURLY_UPDOWN=true`; resolver, claimer and I3 replay work with no Up/Down market; `perp-liquidator` for Trade-tab perps (`perp_trades`, migration 0004).
- **V8.3 ✅** API: `/perps/*` (markets, quote, build, submitted, close, closed, positions) on all 59 sim markets, user-signed; `/refunded/window` creates the symbol's refund window on demand (starts UTC hour + 60 s, 4 h); `/positions/{id}/close` closes a refunded trade early. `prepare` answers 503 (not 500) when the market creator can't fund a touch seed.
- **V8.4 ✅ (untested in a browser)** Frontend: `/app/trade` (market list, Up/Down, amount, leverage, "Refund if liquidated" switch, open positions with Close). Nav: This week · Trade · Your trades; Hourly out of the nav. tsc + eslint pass.
- **V8.5 ✅** Devnet run (`services/workers/src/hours/trade-check.ts`, 2026-12-05 17:50 UTC): **14/14**. NVDA 5x $10 perp opened (entry 133.76, liq 110.35) and closed (payout $9.98); refund window `NVDA-202612051701` created once under two concurrent calls, book has no Up/Down market, 14,340 s; touch market prepared (level 128.39); refunded trade 14.9x $20 opened (refund $11.68 for $0.25) and closed early (CLOSING; refund leg settles at window end). Run 1 hit a 500 on prepare: the market creator held $25.69 test USDC against a $50 seed (the 6-hour run's seeds were out); fixed with the 503 precheck and $200 moved from the LP key.

### Phase V7: Devnet launch (re-scoped for V8)
- **V7.1** workers + API running for a full week incl. a weekend and the Sunday reopen; refund windows opened on demand across symbols; watch `/invariants`, the vault report and the market creator's USDC (each touch market seeds $50; keep it ≥ $200).
- **V7.2** 10–50 testers on the Trade tab and earnings moments. North Star: trades per week; share of Trade-tab trades with the refund on; refund cost as % of the refund.
- **V7.3** post-mortem: refund share and distances, window length (4 h), seed size, which symbols get liquidated most, mainnet path (Rise + Flight builder fee).

---

## 10. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Bots trade against our liquidity near the end of each hour (R13) | Liquidity withdrawn at T−120 s (acts as cutoff); router cutoff at T−180 s; `L_eff` decays anyway; small seeds; public vault report; tune per symbol from V7 data |
| Weekend prices are Phoenix-internal and thin (R7, R8) | Labelled in UI and rules; refund distance capped at 0.8 × bound; Reopen hour labelled; vault report split weekend vs weekday |
| Sunday reopen snap jumps through refund levels | Liquidation ⇒ refund still holds (I2); refund markets in the reopen hour priced from a wider σ; option to skip refunds in reopen hours (`REFUND_SKIP_REOPEN`) |
| Rent per market (~0.045 SOL) limits how many hours we run | Start with 3 symbols; lazy touch markets; Q1 (closing accounts); mainnet cost per market is a business input |
| Minute-granular price posts (serverless tick) | Rules are written against posted prices; liquidation and touch use the same posts, so I2 can't break; a missed post window is flagged `late` in evidence |
| Relay or Phoenix API down | v1: prices older than 60 s pause the sim; Hourly creation skipped for that symbol and hour (no market, nothing to settle); alert |
| Refund pricing wrong (touch prior) | Prior only sets the opening price; the pool reprices with trades; vault report per symbol |
| pm-AMM unaudited, single upgrade key, same ID on mainnet | Caps (`MAX_HOUR_AMOUNT_USD`, seeds), upgrade-authority watcher (v1), disclosure (brand.md §14) |
| Regulatory: hourly up/down reads as gambling | Brand.md §8 rules (no streaks, no "bet"); geofence; legal check before mainnet (brand.md §16.5) |

---

## 11. Open questions and decisions

**Questions**
1. Can pm-AMM market accounts (market, mints, vault, metadata) be closed to reclaim rent? Not in the docs (R13). Ask the Predict team.
2. Exact rent per `initialize_market` on devnet (measure in V3.1).
3. Does `deposit_liquidity` have a cutoff before `end_ts`? Not documented; measure.
4. Phoenix: liquidation fee and recipient (not documented, R11); per-market risk factors (Market Parameters page empty in our fetch; v1 reads them from the API).
5. Phoenix Flight: request fields and fee cap (R14), whether `buildDelegateTrader` covers isolated subaccounts (v1 Q2).
6. Phoenix REST candles or stats history for exact boundary prices (would replace "first post after the boundary").
7. Legal: where Hourly and refunded trades are allowed (brand.md §16.5).

**Decisions in this PRD (owner can overrule)**
- **D1** Hourly windows are 1 hour, starting on the UTC hour; settled on relayed Phoenix marks; tie = Down.
- **D2** Refunded trades are **hour-bounded** (closed by the keeper at hour end), so the refund window and the trade window are the same. brand.md §4 says refunded trades end "when you close it, or at liquidation"; update brand.md or overrule.
- **D3** Leverage on refunded trades is **set by the desk** from the hour's refund level, not picked from 2×/5×/10× presets (brand.md §4). Presets would need one touch market per preset per side per hour (3× the markets). Update brand.md or overrule.
- **D4** The "vault" is the LP key's positions plus a ledger in v2; an on-chain vault is phase 3.
- **D5** Start with `NVDA, GOLD, SKHY` (one stock, one commodity, the Korea name), add `WTIOIL, USDJPY` after V7.1.

---

## 12. Sources (read 2026-12-05 unless noted)

- Phoenix docs index: https://docs.phoenix.trade/llms.txt
- RWA index price and sessions: https://docs.phoenix.trade/phoenix/real-world-assets/index-price.md
- Impact pricing: https://docs.phoenix.trade/phoenix/real-world-assets/impact-pricing.md
- RWA mark price and bounds: https://docs.phoenix.trade/phoenix/real-world-assets/mark-price-and-bounds.md
- Market specs: https://docs.phoenix.trade/phoenix/real-world-assets/market-specs.md
- Margin math, liquidations, account health, accounts: https://docs.phoenix.trade/phoenix/margin-and-risk/margin-math.md , /liquidations.md , /account-health.md , https://docs.phoenix.trade/phoenix/collateral-and-accounts/accounts.md
- REST: mark price https://docs.phoenix.trade/api/exchange/get-mark-price.md · stats https://docs.phoenix.trade/api/exchange/get-latest-market-stats-by-symbol.md · market config https://docs.phoenix.trade/api/exchange/get-market.md · trader state https://docs.phoenix.trade/api/trader/get-trader-state.md · positions https://docs.phoenix.trade/api/trader/list-user-positions.md
- WebSocket: https://docs.phoenix.trade/api/websocket.md
- Builder codes (Flight): https://docs.phoenix.trade/builder-codes.md · Orders: https://docs.phoenix.trade/sdk/orders.md
- pm-AMM on-chain reference: https://github.com/sparkfun-labs/pm-amm/blob/main/doc/api-reference.md
- pm-AMM devnet kit: https://predict-pm-amm.dev/hackathon.md · https://predict-pm-amm.dev/llms.txt
- `@pm-amm/sdk@0.2.0` llms.txt (installed, `node_modules/@pm-amm/sdk/llms.txt`)
- Paradigm pm-AMM: https://paradigm.xyz/2024/11/pm-amm
- v1 sources (Rise SDK, isolated order REST, phoenix-rise crate): see the v1 PRD in git history
