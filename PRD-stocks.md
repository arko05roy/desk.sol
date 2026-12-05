# desk.sol: PRD v3, Stocks (buy, earn, trade with it) on Solana devnet

> Adds a third flow **alongside** the two that ship today, without changing them:
> 1. **Earnings moments** (home, the weekly earnings calendar): unchanged, see `PRD.md` §3.1.
> 2. **Trade** (perps on 59 markets with "Refund if liquidated"): unchanged, see `PRD.md` §3.2.
> 3. **Stocks (new):** buy a tokenized version of any of the 59 markets, then let it **earn** by backing refunds, or use it as the **amount** for a refunded trade.
>
> Pitch line: *Traders get refunded. Stock holders get paid to refund them.*
> Status: draft, 2026-12-06. Nothing in this file is built yet. Hackathon deadline 2026-12-08 16:00 ET.

---

## 0. Reality check (read 2026-12-06)

| # | Finding | Source | Impact |
|---|---|---|---|
| S-R1 | **xStocks and Ondo tokens exist on mainnet only.** No devnet or testnet mints were found, and Jupiter has no devnet route. | solana.com/news/case-study-xstocks, solana.com/news/ondo-global-markets-tokenized-stocks-etfs-solana | Devnet uses **desk-issued test tokens** (one per market, labelled "test"). Mainnet uses xStocks/Ondo through Jupiter where they exist. |
| S-R2 | Phoenix lists **115 markets**. The 59 non-crypto ones are 48 stocks, 4 ETFs (SPY QQQ SOXL TLT), 4 commodities (GOLD SILVER COPPER WTIOIL) and 3 FX pairs (EURUSD GBPUSD USDJPY). These are the Trade tab's 59. | `GET perp-api.phoenix.trade/v1/view/exchange/markets`, 2026-12-06 | A test token for **all 59**, so every Trade row has a Buy. The 56 crypto markets get no token (they are already real tokens). |
| S-R3 | **No real tokenized version** exists for ANT, SPCX (pre-IPO), CBRS, SHAZ, COPPER, WTIOIL or the FX pairs. Gold has PAXG/XAUt. | search, 2026-12-06 | The UI marks each row "mainnet: xStocks / Ondo / none yet". No claims about tokens that don't exist. |
| S-R4 | Solana tokenized equities: ~$607M across ~1.89M holder addresses. Average NVDAx balance $519. Best yield today ~2% (Kraken xStocks Vaults, 2026-09-14). | AMBCrypto; CoinShares Jul 2026; Finance Magnates | The holder problem: idle stock. |
| S-R5 | Stock-linked perp funding averaged ~12.6%/yr (Jun–Jul 2026), against 2.8% on crypto perps. On Phoenix stock markets, longs pay shorts a base rate. **Funding can go negative** (weekend NVDA −0.048%/h on one reading). | blog.1token.tech/tradfi-perpetual-arbitrage; solanacompass.com stock-perps; buildix.trade | The vault's main income. It must be shown live, and the vault must be capped. |
| S-R6 | **`desk_perp_sim` has no funding.** | `programs/desk_perp_sim` (grep, 2026-12-06) | On devnet, funding is **accrued off-chain** from Phoenix's live funding rate into `vault_ledger` (kind `FUNDING`), labelled as such. No sim program change. |
| S-R7 | Phoenix announced tokenized stocks as perp collateral (2026-11-17), with no date. Kraken (3× max), Ondo perps and Nado already have it. | cryptobriefing.com/phoenixtrade-mobile-app-tokenized-equity-perps | "Trade with your stock" is a feature, not the moat. It ships last (Phase S4) and can be swapped for Phoenix's version later. |

---

## 1. Goal and done-when (devnet)

**Goal:** a devnet user can buy any of the 59 test stock tokens at the live Phoenix price, switch it to **Earn** so it backs refunds, see what it earned, and withdraw it. A refunded trade's refund is visibly **paid from the holder vault**.

**Done when:**
1. 59 test mints exist, and each Trade row shows **price · Buy · Trade** plus "You hold X".
2. Buy and Sell are **one signature** each, filled at the relayed Phoenix mark ± spread posted in the same transaction.
3. A holder can **Earn** (deposit) and **Withdraw** per symbol. The vault opens and closes the matching short on the sim.
4. Every refund market's liquidity comes from the vault, and a liquidated refunded trade's refund shows up as a vault payout.
5. The vault screen shows, per symbol: deposits, short size, funding accrued, refund costs earned, refunds paid, net P&L and APY so far.
6. Invariants hold:
   - **I1–I3** are unchanged (PRD §1).
   - **I4 (full backing):** test tokens in circulation × mark ≤ issuer USDC reserve + spread earned.
   - **I5 (delta-neutral):** for each symbol, the vault's short size is within 2% of its deposited tokens after every tick.
   - **I6 (ledger):** depositors' total claim = vault assets, to the base unit.

**Non-goals:** real xStocks/Ondo on devnet; mainnet; outside custody; dividends and corporate actions; same-stock leverage (§3.4); weekend buy-then-convert-to-spot (roadmap).

---

## 2. The user flows

### 2.1 Buy (and sell)
```
NVDA   $182.40   ▲1.2%     [ Buy ]  [ Trade ]      You hold 0.54 NVDAx · Earning
```
- Inputs: symbol and amount in USD (presets $20 / $50 / $100, custom 5–1,000).
- Shown before signing: tokens received, price, spread ("Price: Phoenix mark, $182.40 · spread 0.30%"), and on weekends "Weekend price: Phoenix order book".
- After the buy there is one switch, **Hold / Earn**. The default is **Earn**, with the current APY so far shown next to it.
- Sell is the mirror: burn tokens, receive USDC at mark − spread.

### 2.2 Earn (the holder vault)
- Earn = deposit the token into that symbol's vault. The holder sees the token "Earning" with a running amount earned and can **Withdraw** at any time (the vault closes that much of its short in the same transaction).
- Copy: "Your NVDAx earns while it backs refunds. You keep the stock. Earnings: funding from shorting NVDA on Phoenix, plus refund costs. If many traders are refunded at once, you can earn less, or lose some."
- The holder keeps **no price exposure** while earning (delta-neutral). That's the honest trade-off and is shown as: "While earning, your NVDAx's price moves are hedged."

### 2.3 Trade with your stock (Phase S4, last)
- On a refunded trade, the amount can be paid with held tokens of **another** symbol. The router sells them at mark into margin, with a haircut:

| Asset class | Haircut |
|---|---|
| ETFs and mega caps | 20% |
| Other stocks | 30% |
| Commodities | 20% |
| FX | 10% |

- The same symbol as the trade is **blocked** in v3: a drop would hit the collateral and the position at once.

### 2.4 How the three flows meet
| Flow | Gives the others |
|---|---|
| Earnings moments | The weekly reason to open the app. Earnings weeks lift refund demand, and with it holder income. |
| Trade (refunds) | Refund costs, which are holder income. |
| Stocks (buy + earn) | The liquidity behind every refund. Answers "who pays the refund?" |

---

## 3. Mechanics

### 3.1 Test tokens and the issuer (`desk_spot`, new program)
- **59 Token-2022 mints**, 6 dp, named `<SYMBOL>x`, metadata name "<Name> (desk test)". The mint authority is a PDA of `desk_spot`.
- `buy(symbol, usdc_in)`: reads the relay's `mark_price` (posted in the same tx, freshness ≤ 30 s), takes USDC into the issuer reserve, mints `usdc_in / (mark × (1 + spread))`.
- `sell(symbol, tokens)`: burns them, pays `tokens × mark × (1 − spread)` from the reserve.
- Spread `SPOT_SPREAD_BPS`: 30 in session, 80 off-hours (R7: the weekend mark is internal). Spread income stays in the reserve, so I4 holds by construction.
- Per-wallet buy cap `SPOT_MAX_USD` (default 1,000) and a global cap per symbol, because the issuer carries the price risk of tokens outstanding. Devnet test USDC only.
- *Mainnet path (not built):* `buy` routes a Jupiter swap to the real xStock/Ondo mint, and `desk_spot` does not issue.

### 3.2 The holder vault (`desk_vault`, new program, one vault per symbol)
- Assets per symbol: deposited tokens, a USDC buffer, the sim short position, and the vault's share of touch-market liquidity.
- `deposit(symbol, tokens)`: mints vault shares at NAV. The keeper (same tick) raises the sim short by `tokens` at leverage `VAULT_SHORT_LEV` (default 2×), with margin from the buffer.
- `withdraw(symbol, shares)`: returns tokens plus earned USDC. The short is reduced in the same tx, so I5 holds.
- **Buffer:** `VAULT_BUFFER_BPS` of deposits' value (default 60%) is kept as USDC. The desk seeds it on devnet; on mainnet it comes from selling a slice of deposits. It funds (a) the short's margin and (b) refund-market liquidity.
- **Income:**
  1. **Funding:** accrued per tick from Phoenix's live funding rate × short notional (S-R6). Negative funding is a cost.
  2. **Refund costs:** the vault is the LP in every touch market for its symbol (it replaces today's LP key). Swap fees plus LP residuals land in the vault.
  3. A share of the 1% creator fee (`VAULT_CREATOR_SHARE`, default 50%).
- **Payouts:** refunds paid out of the touch markets the vault seeded (a YES resolution drains that LP position).
- **The natural hedge:** Down-trader refunds pay when price spikes up. The vault holds the stock, so the spike also raises the token side. The short offsets it. Net delta stays ~0, and the refund is paid from the buffer.
- **Caps:** `VAULT_MAX_USD` per symbol (default $5,000), and refund seeding per window ≤ 20% of the buffer. If the buffer drops under 30%, new refunds on that symbol are paused ("Refund paused on NVDA: refund liquidity is being topped up").

### 3.3 What changes in the refund engine (PRD §3.2)
- The touch-market seed (`REFUND_SEED_USD`) comes from `desk_vault` for that symbol instead of the LP key. If the vault is empty, it falls back to the LP key, so refunds still work on symbols nobody holds.
- `vault_ledger` gains `vault_symbol` and kinds `DEPOSIT | WITHDRAW | FUNDING | SHORT_PNL | REFUND_PAID | REFUND_FEE`.
- The refund quote (§3.2.3) is unchanged. Pricing doesn't depend on who supplies the liquidity.

### 3.4 Not in v3
- Same-stock leverage (blocked; double exposure).
- Real xStocks as perp margin on Phoenix (wait for Phoenix's native version, S-R7).
- Covered-call-only mode (holder keeps price exposure and backs only Down refunds): roadmap, once the delta-neutral vault has a track record.

---

## 4. On-chain

| Program | Change |
|---|---|
| `desk_spot` (new) | `init_symbol` (creates mint + reserve), `buy`, `sell`, `set_params`. Reads the relay price account `desk_router` already uses. |
| `desk_vault` (new) | `init_vault(symbol)`, `deposit`, `withdraw`, `keeper_rebalance` (short size to match deposits), `seed_touch_market` / `reclaim` (CPI into pm-AMM, PDA as LP), `accrue_funding` (keeper-signed, rate posted with evidence). |
| `desk_router` | `register_refunded_trade` records which vault seeded the touch market. No other change. |
| `desk_perp_sim` | Unchanged. The vault holds a normal isolated short position (PDA authority). |

Budget: buy/sell ≈ price post + one mint/burn; aim < 200k CU. Deposit with the short open in one tx ≈ the existing open path (731k CU measured), so keep the short rebalance in the keeper tick if it doesn't fit.

---

## 5. Backend
- **Workers (on `/cron/tick`):**
  - `spot-indexer`: reads buys, sells and holdings.
  - `vault-keeper`: rebalances shorts to deposits (I5), accrues funding from `GET /v1/market/{symbol}/stats/latest`, pauses refunds under the 30% buffer floor.
  - `vault-nav`: computes per-symbol NAV, APY so far, and I4–I6.
- **Data:**
  - `spot_holdings(wallet, symbol, tokens, earning_shares)`
  - `vault_state(symbol, tokens, short_size, buffer_usdc, nav, ts)`
  - `vault_ledger` with the kinds above.
- **Config:** `SPOT_SPREAD_BPS`, `SPOT_MAX_USD`, `VAULT_SHORT_LEV`, `VAULT_BUFFER_BPS`, `VAULT_MAX_USD`, `VAULT_CREATOR_SHARE`.
- **API:** `GET /stocks` (59 rows: mark, token, mainnet equivalent, your holding, APY so far) · `POST /stocks/quote|build` (buy/sell) · `POST /vault/deposit|withdraw/build` · `GET /vault/{symbol}` · `GET /vault` (totals for the demo screen).

## 6. Frontend
- **Trade tab rows:** add **Buy** and the "You hold X · Earning" badge. Every one of the 59 rows has it.
- **Buy sheet:** amount, tokens, price and spread, Hold/Earn switch.
- **Your stocks** (new section under "Your trades"): holdings, Earning/Holding, earned so far, Withdraw, Sell.
- **Vault screen** (one per symbol, plus totals): deposits, short, funding, refund costs, refunds paid, net. This is the screen that answers "who paid my refund".
- **Result card of a liquidated refunded trade:** "Your $11.73 refund was paid by NVDAx holders."
- The earnings calendar (home) is unchanged.
- Per CLAUDE.md, frontend changes are reported as untested; no browser or e2e runs.

## 7. Build plan (each phase ends with a check)

| Phase | What | Check |
|---|---|---|
| **S1. Tokens + buy/sell** | `desk_spot` program; init all 59 symbols; `/stocks` API; Buy on every Trade row | Script buys and sells on 5 symbols across classes (NVDA, SPY, GOLD, EURUSD, SKHY); I4 green |
| **S2. Vault** | `desk_vault` deposit/withdraw; vault-keeper short rebalance; funding accrual | Deposit → short appears in the same or next tick; withdraw returns tokens + USDC; I5, I6 green |
| **S3. Vault backs refunds** | Touch markets seeded by the vault; refund payouts drain it; vault screen + result-card line | A V5-style run (`scripts/e2e-devnet.ts`-like) on one symbol: refunded trade liquidated, refund paid **from the vault**, I1–I6 green |
| **S4. Trade with your stock** | Router sells held tokens (another symbol) into margin with a haircut | One refunded trade paid in GOLDx on NVDA |
| **S5. Numbers for the pitch** | 90-day backtest: Phoenix funding history + refund-cost/payout model per symbol | One APY figure per symbol with its assumptions written down |

Order for the deadline: **S1 → S2 → S3** are the demo. S5 can run alongside. S4 only if time is left.

## 8. Risks
| Risk | Mitigation |
|---|---|
| Funding turns negative and the vault loses money | Live funding on screen, per-symbol caps, pause new deposits when the 7-day funding is < 0 |
| A crash pays many refunds at once | Seeding ≤ 20% of buffer per window; pause refunds under the 30% floor; publish vault P&L (brand §14) |
| Test tokens mistaken for real xStocks | "(desk test)" in the name, metadata and UI; a mainnet-equivalent column; said in the video |
| The issuer carries price risk on tokens outstanding (devnet) | Caps; test USDC only; on mainnet the issuer goes away (Jupiter route) |
| Weekend price is Phoenix-internal (R7) | Wider off-hours spread; "Weekend price: Phoenix order book" label |
| Phoenix ships stock collateral natively | S4 is last and swappable; the vault and refunds are the product |
| New unaudited programs | Devnet only, caps, both programs closeable by an admin key that is disclosed |

## 9. Open questions
1. Is a devnet funding accrual from Phoenix's mainnet rate acceptable to judges if it's labelled? (Proposed: yes, with the evidence posted per tick.)
2. Buffer level: is 60% too conservative for a good APY, or too thin for a crash weekend? The S5 backtest decides.
3. Is the default Earn on, or does the user pick after the buy? (Proposed: Earn on, with the switch on the same screen.)
4. Do Backed (xStocks) or Ondo have a private devnet mint? Ask both; swap to it if yes.
5. Mainnet: list a holder vault only for symbols with a real token (S-R3), or keep synthetic exposure for the rest?

## 10. Sources (read 2026-12-06)
- Phoenix live markets: https://perp-api.phoenix.trade/v1/view/exchange/markets
- xStocks: https://solana.com/news/case-study-xstocks · Ondo on Solana: https://solana.com/news/ondo-global-markets-tokenized-stocks-etfs-solana
- Holder sizes: https://www.advisorperspectives.com/coinshares-channel/tokenized-stocks-fuel-onchain-growth · Kraken vaults: https://www.financemagnates.com/cryptocurrency/exchange/kraken-lets-users-earn-defi-yield-on-nvidia-and-etf-xstocks/
- Stock-perp funding: https://blog.1token.tech/tradfi-perpetual-arbitrage/ · https://solanacompass.com/trading/perps/stock-perps · https://www.bitmex.com/blog/equity-perp-arbitrage · https://www.buildix.trade/blog/nvidia-perp-hyperliquid-weekend-huang-probe-funding-2026
- Phoenix collateral plan: https://cryptobriefing.com/phoenixtrade-mobile-app-tokenized-equity-perps/ · Kraken xStocks margin: https://blog.kraken.com/product/xstocks/eligible-as-collateral-for-futures-and-margin
- Weekend tokenized-stock liquidity: https://blockworks.co/news/tokenized-stocks-good-bad
- Delta-vault risk: https://coinmarketcap.com/academy/article/crypto-delta-neutral-strategy-2026 · https://messari.io/report/equity-perpetuals-landscape-report
