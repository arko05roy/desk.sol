# Ideation: why desk.sol wins + add/remove (2026-12-06)
Target: Solana Foundation Perps & PM hackathon (judges Phoenix, World, Solflare). Track: startup. Feasibility ignored (user).
## Round 1 (web 10, fetch 1)
- Page (fetched): main track single question "could this be a real product that people will actually use?"; real user+problem, end-to-end demo, why Solana, execution. NO weights. Traction weighting is PREDICT $1k bounty only (my earlier claim wrong). Brief ends: "Pick one wedge and make it excellent." Areas: perps (risk engines, liquidations+keepers), PM (designs, AMMs, resolution), trading (terminals, mobile), infra, consumer (copy trading, markets inside existing apps). 236 subs / 1,636 reg.
- Competing entries (GitHub): PerpCast (PM + perp hedge), PaperMarkets (perps+PM+copy, play money), StrikeBook (perps-priced strike ladders on pm-AMM), PredLane (perps+PM desk), PriceCall, FlashMarkets, OddsBoard, PartyMarkets, Veiled Markets. → "perps + PM in one app" is CROWDED; side-by-side tabs common.
- SF wants: fully onchain perps (Jun 1); vaults/structured products/frontends. Toly (May 2026): atomically composable perp DEX inside SVM — apps can't compose with Hyperliquid. SF RFS (Nov 9): Toly perps market share; Kyle Samani game-day PM interface.
- Phoenix: 106 mkts (46 stocks/ETFs), Decrypt (11-11), mobile + tokenized-equity collateral planned (11-17), SOL collateral (09-16).
- World: equity up/down, commodities, weather markets PLANNED (not live); Chainlink resolution at stock close.
- Solflare: Phoenix perps in-wallet, 0.085% taker, US/UK blocked; Frontier Traders S1 counted Phoenix+Solflare vol (ended 11-11).
- Hot problem: venues refunding bad stock-perp liquidations MANUALLY: Ventuals SpaceX pre-IPO -45% (May 2026, oracle error, compensated in 48h); trade.xyz SKHY $57-128M (Jul 27, compensated, "not a precedent"); trade.xyz whale weekend backlash.
## Round 2 (web 5; running 16 this run, + 38 prior today)
- Nexus Mutual Leveraged Liquidation Cover: >$9.5M active, covers Morpho/Euler/Aave/KAMINO positions (company stated). = paid liquidation cover exists, for lending, not perps.
- Bybit "Mutual Insurance" retail protection product (review-sourced). CEX insurance funds protect venue, not trader.
- JLP: LP is counterparty to Jupiter traders, TVL ~$770M (Sep 2026), 75% of fees. = Solana users already fund trader-facing pools at scale.
- Web2: NBP mandatory in UK/EU since 2018; guaranteed stops charge fee only if triggered.
- PM volume: Kalshi+Poly $44.8B June 2026 (World Cup); no stock/earnings PM volume data found.
## Verdict (Step 5) — see chat
Wedge = automatic, on-chain-enforced liquidation refund on Phoenix perps, funded by a vault.
TOP moves: (1) ADD protect-any-Phoenix-position (refund attaches to positions opened in Solflare/Phoenix/Decrypt via trader-state liq price) (2) ADD real Phoenix mainnet routing (Rise + Flight) (3) REMOVE earnings moments, desk_spot test tokens, pay-with-stock from product/pitch; vault takes USDC.
Other adds: public liquidation-level markets anyone can trade; Pyth/Chainlink resolution; public refunds-paid proof page; incident replay demo (SKHY Jul 27, SpaceX May).
Flag: hero says "Tokenized [X] perps" — Phoenix perps are not tokenized stocks; mislabels.
## LOCKED (user): protect-any-Phoenix-position; CUT earnings moments, desk_spot, pay-with-stock, vault entirely. NO mainnet routing for now. Wants liquidation cover "even wild".
## Wild cover mutations (chat): A Saved-before-liquidation (touch market above liq pays INTO margin) · B Second life (refund atomically reopens at lower leverage) · C Liquidation markets on any public Phoenix position (incl. whales) · D Cascade markets (aggregate weekend liquidations) · E Always-on rolling cover.
## UPDATE: user brings back vault as a USDC vault (JLP-style protection pool). Stock-token vault stays cut.
## UPDATE: vault accepts ANY STOCK (not USDC) = existing desk_vault (delta-neutral per symbol). Needs stock tokens on devnet → desk_spot test tokens stay (as vault input only, not a separate Buy product).
