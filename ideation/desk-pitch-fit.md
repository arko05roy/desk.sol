# Ideation: desk.sol pitch fit, Solana Perps & Prediction Markets hackathon
- Date: 2026-12-06 (Sun). Track: startup. Fresh research (old notes not reused).
- Goal: no new features; find the market fit + 10-sec pitch for existing desk.sol (stock perps on Phoenix + refund-if-liquidated via pm-AMM + tokenized stocks/Earn backing refunds + earnings moments).

## Round 1 (web 10, copilot 6)
- Hackathon: $50k main (6 slots $9.9k→$7.1k) + $1k bounties; 228 subs / 1,622 reg; closes 2026-12-08 16:00 ET. Judging: TRACTION weighted most, then product working end-to-end, then standalone potential. (hackathons.solana.com)
- Phoenix: 100+ markets by Nov; Decrypt perps (11-11); mobile app + tokenized equities as collateral PLANNED (11-17); $28.5M/day (DefiLlama 12-01).
- World: Phantom-native PM (Jul 1), standalone 09-09, 1M waitlist, 150k markets, CASH, no volume disclosed.
- Solflare: Phoenix perps in wallet (65+ mkts, stock perps, 0.085%), Kalshi/DFlow PMs (2025-12-26).
- Phantom: Hyperliquid perps, Kalshi PMs (US 2026-10-28), tokenized stocks.
- Tokenized stocks Solana: 2.25M holders, $649M supply (Blockworks 12-02); record $1.8B weekly spot vol late Nov.
- Hot problem: off-hours stock-perp liquidations. SK hynix $57M (Jul), chip perps -6% Sat 10-17 $51.6M in 10 min (Bitquery). trade.xyz internal oracle off-hours.
- Retail perp losses: HL front-end traders -$1.11B, liquidations -$344M (AFT 2026 paper).
- PM: Kalshi+Poly ~$24B/mo Apr; sports 80% Kalshi.
- Jupiter perps $3.95B/wk (11-23).
- Colosseum winners: gamified mobile perps (toaster, Rekt, BananaZone, Arena, Squeeze); consumer PMs (Capitola, Melee, Pregame, Mentioned, Memetic, Bench); social trading (Fora, Alpha Group, DeStreet); structured-from-PM (Senthos, Frontier winner).
- RED FLAG: liquidation-cover shape tried, never won: Numera, Atticus, Hedge Fun (Cypherpunk), Perps.Club, Moxie — no awards.

## User correction after R1: read full codebase (brand.md, PRD.md, PRD-stocks.md, docs/s5-apy.md). Picks: perp+prediction one trade; weekend stock desk.
Product = two-sided: traders buy liquidation refunds (pm-AMM touch mkts, I2 on-chain); stock holders deposit into desk_vault (delta-neutral: token + sim short) earning funding + refund premiums, paying refunds. Backtest APY 24-95% (90d, $5k cap, model). Also pay-with-stock margin, earnings moments home.

## Round 2 (web 5, copilot 3; running total 24)
- Kraken xStocks Vaults (2026-09-14): lending-based, ~1.8-2% APY, EEA only. Only incumbent holder yield.
- Ethena moved USDe into equity perps (Apr-Aug 2026): equity funding positive 94-97% of days, median 13.9% vs BTC 3.9%. = validates desk_vault funding leg (desk backtest funding 9-22%).
- HLP (Hyperliquid): LPs earn from trader losses, 15-30% APR hist, 41% of profit from 2 events; TVL $174M (Oct 26) from $609M peak.
- DOVs (Ribbon/Friktion): short-vol vaults died on tail events, thin liquidity. Risk for refund-premium leg → cap/buffer story matters.
- IG guaranteed stops: premium charged only if triggered, shown on ticket; "higher leverage, lower risk" marketing. Web2 precedent for refund.
- Colosseum: Reflect Protocol (Radar GRAND PRIZE $50k) = collateral + perp short delta-neutral + funding = same shape as desk_vault. Senthos (Frontier) = structured products from PM outcomes.

## Round 3 — judges (web 5; running total 29 web + 9 copilot = 38)
- Phoenix: Rise SDK + Flight builder fees = "wallets, bots, agent frontends own distribution". BD on Decrypt (2025-11-11 launch): "take in a story, form a view, and trade it in the same place." Flight Club $420k incentives (Jul 27); incentive volume criticised.
- World: anonymous team; positioning = automatic, immediate settlement by oracle (Chainlink), no human resolution. Powers Phantom CASH PMs since 2026-06-01.
- Solflare: CEO Gencel at Breakpoint 2026: security, threat models, "bunker mode" (Nov). Perps in-wallet (Phoenix). Safety is their brand.
- SF perps call (2026-06-01): welcomes vaults, structured products, frontends; fully onchain; revenue routed to chain.
## Step 5 → see chat: positioning P1 two-sided protection market (lead), P2 earnings "story→view→trade", P3 weekend desk.

## LOCKED (2026-12-06): "The refund layer for Solana perps" — app today, protocol tomorrow
- Hackathon face: consumer app (weekend wick → refund → holder paid it → earnings).
- Grant face: open refund protocol any Phoenix front end (Solflare, Decrypt, Phantom-style wallets) can call; supply = tokenized-stock holder vaults; fees routed on-chain. Matches SF perps call (vaults, structured products, frontends, fully onchain, revenue to chain) and brand.md roadmap phase 3.
- 10s: "desk.sol is the refund layer for Solana perps. If a wick liquidates you, you're refunded on-chain, paid by stock holders who earn yield backing it. Live as an app today; any wallet can plug it in tomorrow."

## User feedback 2026-12-06: drop traction entirely (not an ideation input). "Refund layer" pitch rejected as incomprehensible. Rewrite in plain words, no jargon (wick, liquidated, layer, delta-neutral, pm-AMM).

## Round 4 — the hook (web 4)
- trade.xyz SK hynix (2026-07-27 23:01 UTC): mark 1,127.90→917.25 in one trade, ~$57-60M liquidated, ~960 accounts. Compensation confirmed Aug 1 (5 days); >10k USDC claims needed support + due diligence by Aug 15. trade.xyz: "one-time discretionary action, not a precedent." (Cointelegraph, CryptoBriefing, Galaxy)
- HLP earned ~$40-41.5M in one weekend (Oct 10 2025) from liquidations, ~10% in 48h (CoinGecko).
- Crypto liquidations H1 2026 ≈ $73.4B (CoinGlass monthly sum).
HOOK: "trade.xyz refunded $60M once and said never again. desk.sol writes the refund into every trade." Demo = replay the Jul 27 SKHY crash on devnet (oracle post, as in V5 e2e).

## Round 5 — need-first rethink (web 4; user: "no reason to win, too many features, can change/remove")
- Convergence is real but as separate tabs: Polymarket Perps (2026-09-04, 67 mkts, 20x, no volume disclosed); Kalshi perps; HIP-4 outcomes (2026-05-02, ~$100M first month, Galaxy: "no leverage and no liquidations").
- Defined-risk leverage demand (Web2): German turbos ~543k retail traders, ~113M transactions/yr (BaFin, 2023 data). No on-chain equivalent on Solana found.
- Thesis proposed: "Leverage with a worst case" = perp (leverage) + prediction market (capped loss) in one tx. Keep: refund engine, earnings moments. Backstage: vault. Cut from pitch: spot buy, pay-with-stock, 59-market breadth.
