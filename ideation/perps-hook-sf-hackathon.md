# Ideation: perps hook for the Solana Foundation Perps & Prediction Markets hackathon

- Date: 2026-12-06 IST (2026-12-05 UTC)
- Target: Solana Foundation "Perps and Prediction Markets" (hackathons.solana.com). Main track $50k, 6 paid slots ($9.9k → $7.1k). Judges: World, Phoenix, Solflare. Deadline Tue 2026-12-08 16:00 ET. 1,602 registered / 217 submissions.
- Judging question: "could this be a real product that people will actually use?" Real user + problem, working end-to-end demo, why Solana, execution. Existing projects OK; judged on work built during the hackathon.
- Side bounty: PREDICT pm-AMM $1k investment (traction-weighted, pm-AMM must be core).
- Topic: a perps hook beyond a basic DEX/market; fundable; one coherent product (no devnet/mainnet split story).
- Scope: Phoenix, World, Solflare + Solana perps/prediction ecosystem.
- Track: startup / product (user: "a good product to fund").
- Context: desk.sol devnet stack (Phoenix-priced sim, pm-AMM, refund-if-liquidated, earnings max-loss). User has no conviction in refund = "stop-loss with extra steps".
- Prior research: ideation/desk-always-on.md (2026-12-05) — Colosseum winner counts reused.

## Round 1 (15 searches/fetches, web 14)
Sponsors:
- Phoenix: perps since Dec 2025 beta, equities Jun 2026, 100+ markets by Nov; plans native mobile app + tokenized equities as margin (2026-11-17, plans only); Decrypt integration 2026-11-11; ~1,300 traders (Galaxy, prior notes). Needs: order flow / traders through integrators.
- Solflare: Phoenix perps in-wallet since ~2026-08-24, $15M in 6 days, 65+ markets, isolated margin, 0.085% taker (Phoenix 0.035%, markup to Solflare). Needs: volume + retention of wallet perps.
- World (world.xyz): Solana prediction market, in Phantom since Jul 1, standalone 2026-09-09, 1M waitlist, 150k+ markets, CASH settlement, Chainlink resolution; no volume disclosed. Needs: real usage/volume.
- SF June 2026 perps call: wants fully onchain perps + complementary products: frontends, vaults, structured products, aggregators, social trading.
Defined-risk wave:
- Perpetuals.com Barrier Futures (2026-02-10): embedded stop barrier, "no margin calls or forced liquidations" — regulated version of the refund/guaranteed stop.
- Ocelot leveraged tokens beta 2026-11-03 (rebalanced, no per-user liquidation; $4k cap per token).
- HIP-4 outcome markets (2026-05-02): "limited-risk options without leverage or liquidation risk".
- Bybit 24/7 options on stock perps (2026-09-17, CEX). No onchain stock options on Solana found.
Hot problem: liquidations/ADL — Oct 2025 $19B cascade; Gauntlet: HL ADL overused 28x; weekend stock-perp liquidations ($52M 2026-10-18, ~$36M SOXL 2026-11-21, prior notes).
Winners (Colosseum, prior notes): consumer prediction 4/4 · group/social trading 3/4 · baskets 3/4 · gamified mobile perps 2/4 · PvP falling. Squeeze (long/short tokens, Radar consumer), Capitola (pred agg, Cypherpunk 1st consumer), Fora (group-chat trading), Alpha Group Trading / Cesto / Peaks (Frontier).

## Round 1 pick (user): D1 no-liquidation leverage · D3 option-shaped perps · D4 prediction × perps bridge

## Round 2 (11 searches, all web; running total 26)
- Europe knock-outs/turbos: knock-out warrants = 54% of German structured-leverage volume (BSW, Dec 2025). Issuer model: buyer pays outlay, loss capped at outlay even through gaps; issuer delta-hedges, earns spread + gap/financing premium, bears gap risk (Vontobel, UBS, Passau paper). IG Turbo24 (24/5, knock-out out of hours only if still beyond at reopen). BaFin restricted retail turbos 2025-10-15 (74.2% lose, €3.4B over 5y).
- Leveraged tokens died on CEX (Binance delisted FTX tokens 2020: volatility decay, users held long-term, fees). Ocelot retrying on Solana (2026-11-03, $4k cap/token).
- Probability perps (D8X, SynFutures, Helix on election odds, 2024): failed — funding mean-reversion breaks near resolution, binary jumps; SynFutures $141/day vs $5.1M Polymarket. DEAD shape.
- PM→perps convergence: Polymarket Perps 2026-09-03 (67 markets, 20x, non-US). Kalshi perps $45.6B Nov 2026, stock perps $10.5B (23%) after CFTC 2026-11-03 opened equity perps (DeFi Rate, single source).
- HIP-4: ~$158M/30d (Blocmates 2026-11-17), ~85% via one deployer (Outcome), incentive-led.
- Onchain options: Derive 88% of premiums, $421M premiums Jan-Sep 2026 (CryptoRank); none for stocks on Solana. Bybit 24/7 stock-perp options (CEX, 2026-09-17).
- Phoenix now: ~$31-41M/day volume, OI ~$41M (DefiLlama, 2026-12-01); surges incentive-driven (Flight Club 166x, $420k payout).
- Solana perps trust: Drift exploited $285M (2026-04-01, admin key / durable nonce), relaunched as Velocity 2026-09-29.

## Step 4 (user): give me ideas (26 searches; missing: hackathon field scan, PM→perps funnel data)
## Ideas v1: see chat. Top 3 = prediction→knock-out (consumer prediction 4/4) · knock-out theme baskets (baskets 3/4) · trading circles with per-member knock-outs (social 3/4). Engine for all: desk-issued knock-outs hedged on Phoenix.

## Ideas v1 + wraps rejected by user ("separate products", "don't make sense"). Re-run with brand.md as frame.
## Round 3 — new lens: what brand.md's user (Asia US-stock night traders) actually does on perps (10 web; running total 36)
- Nasdaq + NYSE Arca go 23/5 from Sun 2026-12-06 21:00 ET (nasdaq.com/23-5-trading; 247wallst 2026-11-30). Weekday "desk is closed" pain mostly solved by incumbents THIS WEEK; what stays closed: weekends, the 20:00-21:00 ET pause, KRX hours for Korean names.
- SK hynix perp on trade.xyz fell ~17.9% on ONE share printed on NXT premarket (2026-07-28): $57.4M liquidated across 960 longs in seconds; trade.xyz then reimbursed (~$60M). Cause: off-hours oracle follows thin external/internal prints (Galaxy, Cointelegraph, Allium).
- Same pattern: EdgeX XYZ100 -3.5% weekend cascade (Dec 2025); trade.xyz whale weekend liquidations backlash (Defiant); chip perps -6% vs ref -1.5% on 2026-10-17.
- Korean demand: ~1,200 Korea-linked wallets did ₩7.4T ($5.31B) notional on Hyperliquid in Jul 2026; SK hynix products 5.3x BTC volume (Tiger Research x Chainalysis). Offshore Korean-stock perps ₩307T in ~8 months.
- Korea FSC/FSS (≈Oct 2026): crackdown on offshore perp platforms soliciting Koreans (referral codes); not covered by investor protection. → don't market in Korean/₩.
- Weekend perp prices predict Monday open: within ~50 bps 6h before pre-market (Allium); direction ~90% over 9 weekends but closer only 50.7% of the time (Blockworks) — mixed.
- Earnings: NVDA options implied 8% vs 4.8% realized avg (Cboe, wk of 2026-11-16); Asia investors struggle to position for US earnings (Syfe).
- Web2 precedent: IG Turbo24 — a knock-out hit out of hours only terminates if the market is still beyond it at reopen.

## Re-run 2 (user: "real novel idea which can win"; not domain-restricted; legality not a filter; track: startup)
"Fake off-hours price" idea rejected ("bad").
### Round 1b (10 web; running total 46)
- Pre-IPO perps: $2.94B cumulative across 10 venues (CMC, Jun 2026); SpaceX listing day $1.39B on HL (98.5% xyz). Ventuals wound down HL markets 2026-06-15; OpenAI/Anthropic warned on tokenized shares (May).
- AI compute perps: Polymarket H100 perps 2026-11-26, B200/B300 next day (3x, Ornn index); HL H100 perps; AX GPU perps; CME/ICE compute futures pending. Manifold founders building H100 perps on MegaETH.
- PM volume: sports 78-82% (Jul 2026); "combos" fastest-growing wager type (Fortune 2026-07-19); Kalshi $98.2B Oct 2026.
- Long-tail PM liquidity thin: capital opportunity cost (lock $10k/yr for $100), tail markets held by 1-3 maker wallets; Risk.net "too thin for institutions".
- AI agents: >30% of PM traders (Valory CEO, interested estimate); Polystrat on Polymarket.
- PM positions as collateral: Gondor v1 cross-margin borrowing vs whole Polymarket portfolio (announced 2026-07-13, public Sep); PolyLend fixed-rate loans. Manifold market ~13% that such loans widely available by EOY.
- Kalshi: Predictions account and Perps account fully separate; no cross-margin between them.
- PM open interest > $1B, capital locked till resolution (Finance Magnates Apr 2026; arXiv 2605.31431).
- Phoenix multicollateral: SOL 2026-09-16 (80% weight), cbBTC 2026-11-12; "designed to support additional collateral types". Backpack: 17 stocks/ETFs as collateral.
- Sports perps: none live; CME FSPI sports index futures (monthly/quarterly, Nov 2026); BofA: "perpetuals on athletes, teams and cities" logical. Onyx Odds perps 2026-11-23 (category unclear).
### Round 3 (user: "PRODUCT IS A TOKENIZED STOCK PRODUCT") (10 web; running total 64)
- Solana tokenized equities: ~$607M supply, ~1.89M holder addresses (AMBCrypto); xStocks >57k holders, $3B onchain vol (SF, 2026-01-19); Ondo GM on Solana 2026-01-21, TVL $1.26B (all chains).
- Holders are small + idle: NVDAx avg balance $519 (CoinShares Jul 2026); xStocks median trade $101 (Goldsky). Only ~$53M in Solana lending (Kamino 82%); Kraken xStocks Vaults (2026-09-14) ~2% APY, lending-based.
- No covered-call / options product on tokenized stocks on Solana found; Bybit Dual Asset (CEX) closest.
- Stock-as-perp-margin: Kraken Pro (Jun 2026), Ondo perps (Jul 2026), Backpack (2 names at launch). Phoenix: PLANS only (2026-11-17).
- TradFi-linked perp funding ~12.6% annualized vs 2.8% crypto (1Token, Jun-Jul 2026); worked carry ~7.5% net. Phoenix stock markets: longs pay shorts base rate.
- Weekend: onchain equity volume falls to <=30% of weekday; peg drift, wide spreads, MMs can't hedge till Monday (Blockworks; BoF 2026). Perps DO trade weekends.
## Step 5 ideas v2: see chat (top 3 = covered-call via earnings outcome markets · funding carry on held stocks · stocks-as-margin for Phoenix perps)

## 2026-12-06 Positioning pass (user: no new features, sharpen 10-sec pitch for existing product)
New searches: 4 web (running total 68). Hackathon opened 2026-12-01, ~$51k, closes 2026-12-08, judging to 12-15; Phoenix + World on panel, Solflare role unclear (solanacompass). Phoenix 24h vol $28.5M (DefiLlama 2026-12-01), ~29+ equity perps. Perp "insurance funds" protect the protocol, not the trader (search 2026-12-06) -> no trader-side liquidation refund found.
Decision: lead with refund-if-liquidated = perp (Phoenix) + prediction market (pm-AMM) in one tx. Stocks/Earn reframed as "who pays the refund" (underwriters), not a separate stock product. Earnings moments = demo extra or cut.
10-sec: "desk.sol lets you trade stocks with leverage on Phoenix, and if a wick liquidates you, you get refunded. The refund is a prediction market on your liquidation price, and stock holders earn yield by backing it."

## 2026-12-07 New question (user): use deposited Earn vault positions to go long/short? Track: startup. Target: same SF hackathon, "only if it makes sense".
Round 1c (4 web; running total 72)
- Vault = tokens + short perp (delta-neutral, nav.rs) → share ≈ yield-bearing dollar, not a stock.
- Precedent: Drift accepts syrupUSDC as margin, yield keeps running (Blockworks). Synthetix announced sUSDe multi-collateral margin [status unverified]. Ondo Perps + Backpack (17 names) take stocks as margin; Phoenix: SOL (80%), cbBTC; stock collateral PLANS only.
- No incident found of basis-vault shares as collateral depegging; NY Fed 2026 on USDe unwind loop = closest risk.
- Key observation: long = drop your slice's hedge (you already own the stock); short = add more short. No new collateral system needed.
Picks: shares-as-margin · hedge dial · yield pays the cover.
Round 2c (4 web; running total 76)
- HL portfolio margin (spot+perp netted, one maintenance ratio) beta 2026-06-25, BTC/HYPE only, <$25M accounts [secondary sources].
- JLP as lending collateral: 85% LTV / 90% liq threshold (Jupiter risk report 2026-04-30). Chaos Labs: perp MM vaults ≠ cash, haircut conservatively.
- Hedge dial: no product lets users pick their own hedge ratio (Kvants = manager-driven 2%/100%); Jupiter JLP delta-neutral vault reduce-only (deprecated). Morpho AlphaUSDC "delta-neutral" froze $18M Jun 2026.
- Yield-funded protection on Solana: Cega (knock-in barrier vaults), Exponent tranching; none tied to perps liquidation.
Step 4 (user): ideas. Ideas v3 (chat): #1 hedge dial (trade from Earn balance) · #2 Earn balance as margin (~85%) · #3 funding pays the cover. Recommended submission = #1 + #3 merged. Strict top-3 win-evidence gate: none pass (new organizer, no repeated-shape history) — flagged.
