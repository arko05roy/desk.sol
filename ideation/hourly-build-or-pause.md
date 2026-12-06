# Ideation: build Hourly or pause it?

- Date: 2026-12-05 (Sat, 22:56 IST)
- Target: none (own product). Colosseum winner history used as the precedent source (same as ideation/desk-always-on.md).
- Topic: should desk.sol build the Hourly Up/Down product (fixed-payout binary per symbol-hour on pm-AMM, plus the leveraged "refunded trade" whose refund comes from hourly touch markets), or pause it and focus on earnings moments (fixed max loss) plus plain perps on all 59 symbols?
- Scope: Solana stock perps, short-dated binaries / up-down markets, prediction markets on stocks; non-US retail (Korea, SEA, India).
- Track: (pending)

## State of the build (2026-12-05)
- Hourly V1–V4 built and checked live on devnet (3 symbols: NVDA, GOLD, SKHY). V6 frontend built, untested in a browser.
- Cost: ~0.029 SOL rent per symbol-hour, not reclaimable; $100 test-USDC seed per symbol-hour (mostly returned).
- Perps: all 59 sim markets live (5–25× stocks, 100× FX, 0.04% fee); no per-market cost. Vault ~$983, $91 locked.
- Owner's question: "isn't that what a perp is doing, every second? why is hourly needed?"
- Track: startup / product. Target: Solana Foundation "Perps and Prediction Markets" hackathon (close 2026-12-08 16:00 ET, judging to 12-15). Main $50k / 6 slots; Spark pm-AMM bounty ($1k investment + help raising up to $25k), traction-weighted.

## Round 1 (12 web; prior run-4 research reused: 39)
- Hourly/daily single-stock up/down is thin: Polymarket NVDA daily up/down ~$1.5k (Nov 23); Kalshi S&P hourly ~$351 (Jun 26 contract).
- Fast formats with volume: Kalshi S&P 15-min ~$15.9M/30d; Polymarket crypto 5/15-min >$11B cumulative; Polymarket US crypto up/down $1B in 6 wks; Polymarket 15-min gold/silver since 2026-10-29, commodities category $4.3M (Nov 1-18), stocks/FX "planned"; Kalshi 15-min gold 542M contracts Sep.
- HIP-4 outcomes: $252.6M cash vol Nov, 87% sports; financial "small share".
- Stock perps are where retail money is: HIP-3 stock/commodity perps >$4B/day (Delphi, 2026-11-19), 44% of HL 7d vol (Nov 9); Phoenix ~$1.2B/30d, 46 stocks/ETFs; Kalshi stock perps live Nov 2026 (4.6x NVDA).
- Event contracts big at brokers: Robinhood 16.4B contracts Q3 2026, $173M rev (mostly sports).
- Earnings markets: thin per market (NVDA beat ~$13k; mention markets ~$20k).
- Liquidation refund: no retail product found (only ad-hoc compensation: Paradex, Ventuals). Unique.
- Spark bounty judged on real on-chain pm-AMM users/trades/volume/fees + how central pm-AMM is. Plain perps don't touch pm-AMM.
User picked D2 (refund wedge), D3 (hourly Up/Down), D1 (stock perps core).

## Round 2 (10 web). Running total 61
- Hourly format is weak even in crypto: Polymarket US first full week, BTC 15-min $91.8M vs 1-hour $8.7M (~10x). Single hourly BTC market ~$47k.
- Regulation: ESMA 2026-07-03 says event contracts = binary options = EU retail ban; FCA same. RBI alert list / Indonesia gambling (run 4). Fixed-payout Up/Down is the most regulated shape.
- Leverage-with-a-known-exit has a huge Web2 market: German knock-outs = 62.6% of leverage-product turnover; leverage products ~€33B in Q1 2026 (BSW). IG guaranteed stops: premium charged only if triggered; IG waived it in the Apr 2025 tariff swings. = revealed willingness to pay for exit protection.
- No CEX sells user-facing liquidation protection (Binance/Bybit/OKX only insurance funds + ADL; Bexplus once).
- HIP-4: outcomes in the same account as perps, but no touch contracts and a perp liquidation can take the hedge with it.
- Retention: Hyperdash 400k wallets, ~1 in 7 keep trading after 3 months; front-end traders lost $344M to forced liquidations (AFT 2026).
- Colosseum Frontier (2026-06-26): PM winners Bench, Mentioned, Senthos; no perps-first winner; Alpha Group (social), Peaks.
- 0DTE ~48% of retail options volume (Citadel/MEMX 2026): short-dated speculation is real, but it's options with continuous payoff.
User picked: last round on "refund without Hourly".

## Round 3 (6 web + code check). Running total 67
- Code: HourBook requires an Up/Down market (init_hour_book -> check_our_market(updown)); refund window capped by MAX_HOUR_LEN_S = 3600; register_refunded_trade checks hour_book touch market + window. Standalone refund = router change (optional updown, longer windows) + devnet upgrade.
- Exchanges already use liquidation refunds to win retail: dYdX $1M liquidation-rebate pilot (Dec 2025, 2nd distribution Jan 2026); Bitget up to 200 USDT if liquidated (Feb 2026); MEXC 10% recovery rebate + $10k/day loss pool. All promos, none priced or permanent.
- DeFi Saver liquidation protection: ~$263M across 873 positions (Aug 2026); launched dedicated Liquidation Protection 2026-08-10.
- Knock-outs: retail prefer "max loss = capital, no margin call" (Vontobel, IG). 62.6% of German leverage turnover.
- Phoenix Flight builder fee (taker only) + Flight Club $420k rewards: Phoenix pays for routed flow -> a refund front-end that routes to Phoenix fits a judge's KPI.
- Regulatory: EU binary measures name "one-touch" options explicitly. A touch contract sold alone to EU retail = binary. Bundled as a refund inside a perp: untested; desk's users are non-EU (KR/SEA). Keep "refund" copy, no standalone touch sale.

## Verdict (Step 5)
Pause the Hourly Up/Down market. Keep the touch-market engine, untie it from hourly, and ship it as "refund if liquidated" on the perp Trade tab (59 symbols), with earnings moments as home.

## LOCKED (2026-12-05): one-pager
- One-liner: Stock perps on Solana where liquidation refunds you.
- Problem: retail on stock perps get liquidated (HL front-end traders lost $344M to forced liquidations; ~1 in 7 still trade after 3 months); exchanges only offer refunds as one-off promos (dYdX $1M pilot, Bitget, MEXC).
- Users: non-US/non-EU retail trading US stocks, gold and FX at night (KR, SEA); HL stock perps >$4B/day.
- Payer: the trader pays a visible refund cost (pm-AMM touch market) + taker fee; the perp venue gains flow (Phoenix Flight builder fee / Flight Club).
- Wedge: nobody sells a priced, permanent liquidation refund; HIP-4 can't (no touch contracts, a perp liquidation takes the hedge with it).
- Why now: HL stock perps boom (Nov 2026), Phoenix 46 stock perps + builder fees, pm-AMM on Solana devnet + Spark bounty.
- Win evidence: hedging/structured from derivatives 2/4 (Reflect grand prize, Senthos); retail leveraged app 3/4; PM new-format 4/4 (refund is priced by a PM).
- Tracks: main track + Spark pm-AMM bounty (pm-AMM is what pays the refund).
- Product: earnings moments = home; Trade tab = perps on all 59 symbols + "Refund if liquidated" switch; Hourly Up/Down paused (code kept, off).
- Risks: router change + devnet redeploy before 2026-12-08 16:00 ET; EU one-touch = binary (never sell the touch alone; non-EU users); weakest assumption = traders pay a visible refund cost instead of lowering leverage (test: 10 Phoenix traders).
