# Ideation: desk.sol always-on features

- Date: 2026-12-05 (Sat)
- Target: none (own product). Colosseum winner history used as precedent source.
- Topic: features that make desk.sol usable every day, not only on earnings nights (e.g. trade US stocks anytime).
- Scope: Solana stock perps / tokenized stocks / prediction markets, plus the broader retail-trading market for non-US users.
- Track: startup / product

## Product today (from PRD.md / brand.md)
- Event trades on earnings: isolated Phoenix perp + pm-AMM gap-protection token, one signature, max loss on the button.
- 52 Phoenix equity/ETF perps mirrored on devnet; Phoenix mark price is 24/7.
- Audience: non-US retail (Korea, SEA, India) trading US stocks at night.
- Gap: earnings cluster ~4x/yr per name, so most days have no moment to trade.

## Round 1 (2026-12-05) — 14 web + 5 Colosseum Copilot calls
Key signals:
- 0DTE ~half of US retail options (Citadel 1H26); non-US retail can't buy them.
- Weekend tokenized stocks ~$1.01B over Labor Day wknd 2026; HIP-3 OI >$4B over a weekend (Aug 2026), $4.19B on 2026-11-28.
- Hot problem: off-hours stock-perp liquidations: $52M chip perps 2026-10-18 (Wall St closed); ~$36M SOXL closures 2026-11-21.
- Korea: SOXL top retail US buy Nov 2026; ~2.98T won net US buys 1st wk Nov; Citi ~$38.7B lost on single-stock lev ETFs.
- Binance TradFi perps $433B/mo (Aug 2026), 79% equity; options on 1,000 US stocks. Bybit 24/7 options on stock perps (Sep 2026).
- Kalshi daily S&P range buckets are thin ($4-7k vol); Robinhood plans markets on stock pages.
- Phoenix: 40+ stock perps (Nov 2026), but ~1,300 traders (Galaxy). Liquidity risk.
- Bitget CFD copy trading (Apr 2026); est. 10-20M active copy traders industry-wide.

Colosseum winners (Radar, Breakout, Cypherpunk, Frontier = 146 winners). Trading-ish counts R/B/C/F:
prediction 0/2/3/4 rising · sports-betting(PvP/fantasy) 4/3/0/1 · trading-tools 2/4/0/1 · perps 2/1/2/0 · consumer-finance 2/3/1/0 · trading-liquidity 2/1/1/2
Repeated shapes: consumer/social prediction markets 4/4 · group/social trading 3/4 (Trenches, Fora, Alpha Group) · baskets of stocks for retail 3/4 (Quantro, Myfye, Cesto/Peaks) · gamified mobile perps 2/4 (BananaZone, Rekt, toaster) · PvP trading 2/4 falling.

Directions: D1 daily moments · D2 off-hours/weekend defined-risk · D3 always-on capped-loss stock trade · D4 social/group layer · D5 baskets/themes · D6 more catalysts beyond earnings

## Round 2 (2026-12-05) — 13 web + 2 Copilot. Running total 34 (web 27)
User picked all 6 directions + asked: what fits naturally on top of brand.md.
Brand constraints: moment + side + max loss (3 inputs), every trade has an end, calendar = home, no raw perp screen / leverage slider, copy/social/leaderboards were out of v1, roadmap phase 2 = "something to trade every week", phase 3 = protection layer.
Lens: every new feature must be a MOMENT WITH A WINDOW.
New findings:
- HIP-4 (Hyperliquid) outcome markets live 2026-05-02: "limited-risk options without leverage or liquidation risk". Direct threat to desk's core claim.
- Coinbase 24/7 stock perps for non-US (2026-03-20), 10x stocks / 20x ETFs. Nobody sells a capped-loss window.
- Phoenix trades weekends via order-book impact pricing; $17-32M/day weekend volume (30d to 2026-11-10); snaps to the external price at reopen = the weekend gap.
- IG Weekend Wall Street = web2 precedent for a weekend index product.
- Polymarket daily NVDA/TSLA up-down boards thin ($5-12k). Kalshi Tesla deliveries ~$735k/qtr; product-launch markets ~$15k.
- Fixed-time apps (IQ Option, Quotex, Olymp) are on the RBI alert list and count as gambling in Indonesia. Binary-looking products carry regulatory/brand risk for the India and SEA personas.
- Crypto World's Fair (judging pending) is CROWDED with gap/overnight protection on tokenized stocks: Atticus, GapShield, Afterbell, Sherwood, EverTrade, Credence. Also a 0DTE binary (Manic.Trade).
- Social: dYdX+Pocket Pro Telegram group perps (Oct 2025), Gate stock copy trading (2026-07-24), Bitget CFD copy (Apr 2026). No group product on stock *events*.
- Baskets: smallcase India 3.5M users (2021), 4-5M 2026 [unverified]. No Solana theme-basket consumer app found.

## Step 4 answer (user)
"Not necessarily a moment with a window. That's one feature. Windows don't always stay open; being able to trade or do something 24x7 is bigger." -> window lens dropped; the goal is 24/7 usability. Went to ideas.

## Red-team (pre-ideas)
- Korea FIU ordered 27 offshore exchange sites blocked 2026-10-13. Tests: Korean-language site, Korean marketing, won payments. FSC/FSS targeting offshore perps on Korean stocks. Hits brand.md's ₩ display plan.
- trade.xyz already lists SOXL and SMH perps; Paragon semis index on HL. Exposure exists, a cap does not.
- Alpha Group Trading (Frontier winner) = friends' group trading app, closed beta. Same shape as the group idea.

## Ideas v1: see chat. Top 3 = 24/7 stock price markets (4/4) · trading circles (3/4) · chip basket with max loss (3/4)

## Refine round 1 (user picked #1, #4, #2)
- #4 capped stock trade anytime: isolated subaccount, margin = max loss, low default leverage. Promise = "never more than $X". Customer: Linh-type burned on 2026-10-18 / 11-21. Test: Hyperliquid stock-perp liquidation data (<$1k accounts, repeat rate).
- #1 standing markets: 3 templates per name (weekly close, Monday gap, weekend range), ~150 live. Weakest: pm-AMM seed liquidity cost. Test: Polymarket daily stock-board volume split by US vs Asia hours.
- #2 circles: chat stays the feed, desk is where trades are placed; each member picks own cap. Vs Alpha Group: US stocks + per-member cap + Asia. Test: 5 group leaders on Oracle earnings (~Dec 10); kill if <20% of members join.
- Proposed merge: "desk.sol, always open" = #4 core + #1 always-live markets + #2 distribution + event trades for spikes.

## Round: event expansion + wild desk (2026-12-05)
User: "expand event trades (more events), and the desk needs something wild; plain trading isn't enough".
Phoenix live list = 115 markets (not 52): equities incl. SKHY, TSM, ASML, LLY, MRNA, COIN, MSTR, HOOD, CRCL, IREN, CRWV, NBIS; ETFs SPY, QQQ, TLT, SOXL; commodities GOLD, SILVER, COPPER, WTIOIL; FX EURUSD, GBPUSD, USDJPY; pre-IPO ANT (Anthropic), CBRS; SPCX listed on Nasdaq 2026-06-12 at $135.
Signals: NANC ETF $282M (2026-06-30), +88% since 2023; Stop Insider Trading Act pending. Kalshi mention markets small (~$84k on Coinbase's call). Unusual Whales 100k+ community, now on Robinhood's agent marketplace; Citadel retail options $5.4B premium/day (Jul 2026). Agent trading shipped by Binance (Agent OS 2026-08-20), Coinbase, MetaMask (08-06), Bybit, Robinhood: soft, policy-based limits ("keeping them in check is largely up to users", TechCrunch). Allium: on-chain pre-IPO venues priced SpaceX's open closely.
Key design insight: every event resolves on PRICE over a window, so the resolver stays generic; new events = timestamp + history.

## Refine round 2: W3 + W5 + return loop (user: "something that brings users back")
- Data: Unusual Whales API ~$150/mo (vendor guide, Jun 2026; a third party says $48 retail/API on request) with pre-classified sweeps/blocks over WebSocket. Polygon = raw trades, unclassified.
- Retention evidence: Kalshi cofounder (CFTC, 2026-08-20): >3/4 of users come for information, not trading. Pew (2026-07-22): median Polymarket user trades 10 of 42 days. -> People return to LOOK; trading follows.
- Return loop = standing calls (renew every time the event repeats, paid from a monthly risk budget via SPL token approve) + personal record by event type + daily flow board (W3) + creator earnings (W5).

# RUN 2 (2026-12-05): /ideation re-run
User verdict on W3/W5/standing calls: "not really product worthy, very projecty".
Track: startup/product (stated). New lens: what real retail trading apps in KR/IN/SEA ship that drives daily use + revenue, and what desk.sol's users lack there. Mechanisms invented from scratch = banned unless an incumbent's users already show the behaviour.

## RUN 2 · Round 1 (14 web; Colosseum winner data reused from run 1)
- Access is commoditizing: Groww US stocks to all users 2026-10-23 (13M active total); Zerodha/Groww/Angel/Upstox GIFT City nod Jun 2026; Robinhood Stock Tokens 120+ countries 2026-07-01, Singapore licence; Pluang 24h US stocks (11M users); Toss 21.6% of KR foreign-securities trading H1 2026, 6.3M MAU.
- US brokers add event contracts (moomoo 2026-06-04, Webull, Robinhood), US-only. Non-US users don't get them.
- Habit features that work: Toss Stock Accumulation ~2M users (54% daily); stock gifting; community 1.8M MAU (Dec 2024), 75% of active posters have shareholder badges; Robinhood Gold 5.2M subs (18%, ~40% of new users), 200k agentic accounts.
- HOT PROBLEM (trust): KR leading-room scams 658.1B won (2025, 6,853 cases), FSS alert 2026-01-26 (deepfakes); 2,774 cases H1 2026; Toss AI moderation vs illegal tip solicitations Nov 2026. India: SEBI orders on Telegram tip channels Feb/Apr/May 2026; warning on invite-only WhatsApp groups Oct 2026. People PAY tip rooms.
- Dollar balance: KAST ~7% vault; OKX Money up to 10% (South Asia); cross-border stablecoin flows $220.3B (+77.5%, 12m to Jun 2026). KR won swing: 20% stock gain -> ~4% in won (Sep 2026).
- Reliability: Blue Ocean cancelled 630B won of KR trades (Aug 2024); daytime service resumed Nov 2025 with 2-venue rule.
Directions: R1 trust/verified calls · R2 accumulate-and-hold layer · R3 dollar balance that earns · R4 event layer for people who already hold US stocks elsewhere

## RUN 2 · Round 2 (10 web). Run-2 total 24 web (+34 from run 1)
- R1: Robinhood Social beta 2026-03-18: KYC-verified trades, P&L, manual copy only, US-only, 10k invite. eToro Popular Investor: pays 1.5%/yr of copied AUC, 5,000+ members, 40M registered. Solana KOL trackers (Kolscan -> Pump.fun mid-2025; MadeOnSol 1,069 verified wallets), memecoins only. KOREA: 2024 amendment restricts PAID two-way channels (leading rooms) to registered advisers (3y / ₩100M); FSS found 133 violations at 105 firms in 2025. => verified calls must be FREE; no paid tips.
- R2: Kraken xStocks bundles with recurring buys + rebalancing (2026-04-30), custodial, withdrawable on-chain. Phoenix (2026-11-17) plans a native app + tokenized equities as perp collateral.
- R3: GENIUS bans issuer yield; CLARITY compromise 2026-05-01 bans passive yield via intermediaries (US), stalled Oct 2026; Korea's draft Digital Asset Basic Act bans stablecoin yield. DeFi lending supply not the primary target. => R3 = feature, high regulatory risk.
- R4: Solflare embeds Phoenix perps natively (65+ markets); Phantom Perps $50B cumulative, 192k traders (2026-10-15), ~$20M builder revenue. Korean retail bought ~$5.0B of SOXS and ~$3.58B of SQQQ in 2025 (decaying 3x inverse ETFs) = revealed demand for the DOWN/hedge side.

## RUN 2 · Round 3 (wallet partners, 6 web). Run-2 total 30 web
- Solflare (4M+ active) added Phoenix perps Aug 2026: $15M in 6 days; Solflare fee up to 0.085% vs Phoenix taker 0.035% (≈0.05% wallet markup). Phoenix Flight builder fee = taker orders only, beta.
- Phantom: Kalshi event markets for US users only (CFTC no-action relief Mar 2026); 'World' prediction app inside Phantom; 20M users. Non-US Phantom users have no stock event product.
- Bitget Wallet: claims 100M users; 1,700 tokenized US stocks via Reality (Sep 2026); South Asia + SEA among top RWA markets, +27% QoQ (Q2 2026). Not Solana-first.
- Backpack Securities: 1:1 SPCX (2026-06-12), 10k+ holders, $734M tokenized-stock volume; 24/7 market (SPCX, MU, SNDK) from 2026-07-10.
- OKX X-Perps on US tech (EEA, 2026-06-09); Trust Wallet perps via Hyperliquid/Aster.
Top-3 gate adapted (no organizer): shape must have PAYING users at scale today (revealed money) + fresh wedge + red-team. Colosseum precedent shown as secondary.

## RUN 2 · User verdict on top 3: "this max loss thing doesn't really sound all that good" -> picked "Rethink the core entirely".
Evidence agreeing: KR retail keeps buying lev ETFs after ~90% losses; Kalshi parlays ~70% of volume (Oct 2026); HIP-4 also sells "limited risk". Max loss = trust line, not a hook.
## RUN 3 (core rethink): what do Asian US-stock traders want and pay for? Defined risk is no longer the identity.

## RUN 3 · Round 1 (9 web)
- KR offshore perps on Korean stocks: ~307T won cumulative Feb-Aug 2026 (Tiger Research). Korean-linked Hyperliquid wallets: SK hynix products 5.3x BTC volume (Jan-Jul 2026). Binance listed Samsung/SK hynix/Hyundai perps 2026-06-02 but blocks Korean-KYC users. Up to 150x offshore (JoongAng).
- KR domestic single-stock leveraged ETFs (Samsung/SK hynix 2x) listed 2026-05-27, turnover peaked 19.44T won on 06-24; FSC 07-16 suspended new listings, cash minimum ₩30M from 07-31; turnover -97%.
- KR govt plans 11% tax from 2027 on gains from offshore US-stock perps (vs 22% on overseas spot; proposed). Crypto tax deferral to 2029 proposed 2026-11-05. MOEF: tokenized stocks = securities (Jun 2026).
- Behaviour: Toss Insight (Nov 2026): 42.2% hold losers, 24.4% average down; rule-based cutters lost less (26.5% vs 41.7% reporting losses). Amundi 2026: FOMO + retirement anxiety; only 22% diversified (lowest of 26 countries).
- Contests: Kiwoom Hero ~270k domestic + ~150k overseas participants (Jan 2025); 2024 prize pool ~580M won.
- India: RBI bars using LRS money for derivatives or margin abroad -> perps products are out for Indian residents. TCS 20% above ₹10 lakh.
- Vietnam fines users of unlicensed offshore venues (up to ~$1,900). Indonesia >20M retail investors (Mar 2026).
- Hyperliquid: 23 of its top 30 perp assets are stocks/commodities (mid-2026). TradFi perps volume $1.32T YTD (CoinGecko).
Directions: C1 single-stock leverage (the actual demand) · C2 the discipline gap · C3 real-money contests · C4 the regulatory map decides the market

# RUN 4: Solana Foundation "Perps and Prediction Markets" hackathon (date 2026-12-05). Track: startup/product.
Target: hackathons.solana.com/hackathons/perps-and-prediction-markets. Close 2026-12-08 16:00 ET, judging to 12-15. Main track $50k, 6 slots ($9.9k..$7.1k), judged by Solana Foundation + partners World, Phoenix, Solflare. Spark pm-AMM bounty $1k investment (traction-weighted: real on-chain users/volume/fees). Judging: "could this be a real product people will actually use?" Existing projects allowed; only hackathon-built work scored, must be clearly stated. 1,579 registered / 195 submissions.
## Round 1 (13 web + 1 Copilot)
- Solana perps ~$630M/day vs Hyperliquid ~$10B (2026-11-11, ~16x). Jupiter ~80% of Solana perps, -13% QoQ, MAT 83k->67k (Q3 2026). SF 2026-06-01 "Build fully onchain perps" call: on-chain CLOB, two-sided liquidity, open source.
- Phoenix: mobile web (Jun 2026), SOL collateral 80%, Flight builder fee (taker only, beta), Solflare perps channel $15M/6d, native app + tokenized-equity collateral announced 2026-11-17.
- Solflare: Kalshi/DFlow prediction markets 2025-12-26 (zero added fees), Phoenix perps Aug 2026, 134 xStocks Jun 2026. 4M+ users.
- World (world.xyz): on-chain PM, in Phantom 2026-07-01, standalone 2026-09-09 to 1M waitlist, Chainlink Data Streams auto-resolution, CASH settlement; roadmap: equity, commodity, compute, weather markets.
- Solana PM flow is ported: DFlow (Kalshi) 98% via Phantom; Jupiter->Polymarket (Feb 2026). Early TVL ~$1.15M.
- Convergence: HIP-4 outcomes on mainnet 2026-05-02 sharing margin with perps; Kalshi perps (May 2026), Polymarket perps 20x (Sep 2026); Gondor margin on Polymarket portfolios. No Solana venue unifies perps + outcomes.
- Resolution trust: >1,150 Polymarket disputes in 2026; ~9 wallets ~half of UMA vote; Strategy BTC market dispute (Jun 2026).
- Failures: Drift ~$285M (2026-04-01, social engineering); Bulk Exchange BTC cascade to $123k (2026-09-06, no price band, mark leaned on local book); Ostium $18M oracle signer (Arbitrum).
- Thin markets: Risk.net: Kalshi/Polymarket too thin for institutions; long-tail markets lock capital.
- Colosseum winners in space: Trepa, Melee, Capitola, Pregame, Fora, Mentioned, Bench, Memetic Machines, Senthos (PM-structured products), Pythia; perps: Rekt, toaster.trade, BananaZone, Squeeze; Reflect (grand prize, hedging).
Directions: P1 retail flow into Solana venues · P2 one account for perps + outcomes · P3 auto-resolved price markets · P4 wick/cascade protection · P5 liquidity for new outcome markets (pm-AMM)
User picked P1, P2, P3, P5 and said: don't worry about prior build or time; focus on ideas.
## Round 2 (14 web + 1 Copilot; target total 30)
- Hyperliquid builders: Phantom $25M+, MetaMask $10.5M (Oct 2026); builders ~10% of HL volume, mostly mobile. Axiom: HL perps inside Solana memecoin terminal.
- HIP-4: unlevered outcomes, same account as perps; hedge use (BTC perp + touch contract on same mark). Outcome volume ~3bp of perp volume in same accounts (4pillars).
- Kalshi parlays/combos: ~22-27% notional (Apr-Jun 2026), ~70% on peak days; 99.89% of legs sports; Kalshi earned ~$35M parlay fees.
- Polymarket up/down stock dailies since Oct 2025, earnings markets since Sep 2025. Kalshi S&P/NDX range markets.
- Fast markets: 5/15-min crypto up/down = 74% of monthly crypto PM volume (Messari); >80% fast formats (Dune, Mar 2026); bots 55-62% of their volume; ~$70M/day Polymarket+Kalshi.
- pm-AMM: Paradigm 2024; Moallemi/Robinson/Zhu AFT 2026 uniform-loss paper; dynamic pm-AMM reduces liquidity toward expiry. Paradigm distribution markets (range) still research, no product.
- Oracles: Chainlink 24/5 US equities streams (Jan 2026), 24/7 select names from perp prices; Pyth 24/7 equity indices (Jun 2026); Stork 24/7 NVDA/TSLA/MSTR.
- HIP-3 equity perps ~50% HL perp volume weekdays (Jul 2026) but weekends keep only 13% of weekday activity; spreads track # of MMs (-0.72). trade.xyz 98-99% of HIP-3.
- Copy trading: HL has no native copy; 9,477 vaults, vault creation 1,087 (Dec 2024) -> 133 (Jan 2026); influencer vault -$1M in 2 weeks.
- Seeker dApp Store 1,561 apps; perps (GetRekt, Flash incentives) + PM aggregators (Predikt, Hivy, Tessera ~19% of Kalshi Solana Mobile conversions); ManicTrade 1-5 min higher/lower.
- Agents: ~18.8% of Polymarket financial-market volume from agent wallets (LSE draft 2026); Public agents trade event contracts (Sep 2026).
Colosseum last 4 (Radar, Breakout, Cypherpunk, Frontier) repeated shapes:
 consumer PM new format 4/4 (Pregame; Trepa, Melee; Capitola, Fora, Pythia; Mentioned, Bench, Memetic)
 retail leveraged trading app 3/4 (Squeeze, The Arena; BananaZone; Rekt, toaster) - missing Frontier
 group/social trading 3/4 (The Arena; Fora; Alpha Group Trading) + DeStreet (Renaissance)
 retail baskets 3/4 (Quantro; Myfye; Cesto, Peaks)
 PM infra/aggregation/liquidity ~3/4 loose (MetEngine B; Capitola C; Dropset, Senthos F)
 hedging/structured from derivatives 2/4 (Reflect, Watt R; Senthos F)
## Round 3: trader demand (6 web) + red-team (3 web). Total for this hackathon: 39
- Hyperdash: ~400k wallets on 6 consumer HL apps lost ~$280M; deposits $30-60; ~half novices; 3-month retention ~1 in 7.
- Jia, Moallemi, Wang, Zeng (AFT 2026, HL Mar 2025-Jun 2026): forced liquidations cost front-end traders $344M; ADL returned $118M.
- Pew (Jul 2026): typical Polymarket trader ~$600 spent, net ~-$2; sports median 69 trades / 6 wks. Kalshi 18-21 yr olds ~$5.4B volume; $2,500 deposit cap for 18-20 (Oct 2026). 60% of Polymarket traders new to on-chain (Bitget Wallet survey).
- Polymarket holding rewards ~4% APY on long-dated markets (Treasury-funded, since Sep 2025).
- Jupiter forum: daily volume ~$150-170M, "power-user pool, not CEX-like".
Red-team: Polymarket daily stock/gold/oil up-down via Pyth; 15-min gold since 2026-10-29, stocks/FX planned; World plans equity up/down + commodities. 5-min stock windows barely move. No liquidation-refund product exists (Synthetix wick-insurance test only). No one-click basket perps found.
## Step 6: user picked "Merge #1 + #2, final idea should fit my existing idea well"
Merged: desk.sol = one engine (pm-AMM vault + Phoenix 24/7 marks + resolver) -> three surfaces: hourly Up/Down on stocks/gold/oil (daily habit, incl weekends), refunded perps (touch contract at liquidation price, Phoenix flow), event nights (existing calendar trades). Primary shape: consumer PM new format 4/4. Refund replaces "max loss" as the safety story.
## Refine: user picked lead with refunds + lead with hourly + cut event nights
Headline: "US stocks, gold and oil on Solana, every hour of the week. If you get liquidated, you get refunded." Two equal halves (refunded perps / hourly Up/Down), one pm-AMM vault on Phoenix 24/7 marks. Event nights folded into the hourly calendar (earnings hour = busier hourly market). Weakest assumption: bot arbitrage on weekend marks.
