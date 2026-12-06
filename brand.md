# desk.sol: Brand & Vision

> **US stocks, gold and oil, open all week. If you get liquidated, you get refunded.**

This is the source of truth for desk.sol. The pitch, the deck, the PRD, the landing page and all product copy start here. If something here conflicts with a later doc, this wins until this file is updated.

Last updated: 2026-12-06 (Stocks + Earn: holders back the refunds; see sections 4 and 18)

---

## 0. TL;DR

- **What:** desk.sol is liquidation protection for Phoenix perps on Solana (**US stocks, gold, oil, FX**, open every day). Locked 2026-12-06:
  1. **Trade (home):** go up or down with leverage. Flip on **"Refund if liquidated"** and, if a wick liquidates you, a **refund** pays you back.
  2. **Protect any position:** one tap on a position you already hold buys its own liquidation market (`protect_position`; the on-chain check proves liquidation ⇒ touch ⇒ paid). Devnet: positions on desk.sol's sim. Phoenix mainnet positions are shown read-only (trader state API) until mainnet routing.
  3. **Earn:** deposit a stock; the vault hedges it and sells the cover. Holders earn cover fees + funding. (Test stock tokens exist only as the way in.)
  - **Paused 2026-12-06:** earnings moments, pay-with-stock, standalone stock buying, mainnet routing.
- **Who:** retail traders **outside the US** who trade US stocks and commodities at night and on weekends. First audience: **Asia's US-stock night traders** (Korea, Southeast Asia, India).
- **Why now:**
  - Retail traders lost **$344M** to forced liquidations on Hyperliquid's ten biggest markets, and no venue refunds a liquidation.
  - Phoenix now publishes stock and commodity prices **24/7**, and the pm-AMM was built for short-lived outcome markets.
- **How it works:** a refunded trade is an isolated-margin Phoenix perp plus a pm-AMM outcome token that pays if price touches the liquidation level, settled on the same Phoenix mark. Both legs go in one transaction.
- **Business:** a builder fee on every perp we route, plus a 1% creator fee on every outcome market we open (refunds and covers).
- **One line for investors:** *Hyperliquid liquidates you. desk.sol refunds you. And it's open on Sunday.*

---

## 1. Name

**desk.sol**

- **"Desk"** is a trading desk: the place professionals sit when the market moves. Ours never closes.
- **".sol"** says where it lives: Solana. It's a native on-chain product, not a crypto feature added to a broker.
- **Spelling:** always lowercase **desk.sol**, including at the start of a sentence. Never "Desk.sol", "DESK.SOL" or "DeskSol".
- **Short form:** "desk" is fine in casual copy ("open desk", "on desk tonight"). Never shorten it to "the Desk".
- **Domain/handle direction:** desk.sol (SNS name), plus a matching web domain and X handle. Ownership is not verified yet; secure them before the name is announced.

---

## 2. Vision, mission, belief

### Vision
**A desk that never closes: anyone, anywhere, can trade the world's biggest companies and commodities at any hour, and being right always pays.**

### Mission
**Give the rest of the world an always-open way to trade US stocks and commodities, where a wick can't take your money without paying some of it back.**

### What we believe
1. **Being right should pay.** The worst outcome in trading is being right and still losing because a wick liquidated you first. When that happens on desk.sol, you get refunded.
2. **Markets don't sleep anymore, so neither does the desk.** People in Seoul and Bengaluru trade at night and on weekends. Wall Street's opening hours shouldn't decide when they can trade.
3. **Short and simple beats complex.** A market, a side, an amount, a refund switch. Maintenance margin and funding rates are the exchange's job.
4. **Prices, not opinions, settle trades.** Every market settles on a published price at a published time. Nobody votes on the result. (Polymarket had more than 1,150 disputed markets in 2026.)
5. **On-chain because it has to be.** We combine a perp venue and an outcome market into one position in one transaction, from the user's own wallet, at 3 a.m. on a Sunday. No broker can do that, and no broker is allowed to sell it to our users.

---

## 3. The problem

### The story (use this in every pitch)
It's Saturday night in Seoul. Nvidia has been all over the news all day, and Wall Street won't open for another 36 hours.

Your choices:
- **Wait until Monday,** and watch the move happen without you.
- **A stock perp at 10×** on a weekend order book with almost nobody in it. One thin-market wick and you're liquidated.

So you take the perp. Nvidia dips 4% for two minutes on a quiet book, and you're liquidated. By Monday it's up 3%.

**You were right, and you still lost. And it was the only way to trade at all.**

### The two pains

**Pain 1: the desk is closed when they're awake.**
- Asian retail trades US stocks at night and on weekends, but US markets are open 6.5 hours a day, 5 days a week.
- Stock perps on Hyperliquid keep only **13% of their weekday activity on weekends** (Dune, Jul 2026). [Dune](https://dune.com/blog/digital-asset-brief-5)
- Korean retail holds about **$194B of US stocks**, concentrated in **3× leveraged chip ETFs** that trade only in US hours. [Korea Times](https://www.koreatimes.co.kr/economy/20260804/korean-investors-flock-to-leveraged-us-etfs-take-another-hit)

**Pain 2: the 24/7 alternative liquidates you.**
- Forced liquidations cost front-end retail traders **$344M** on Hyperliquid's ten biggest markets (Mar 2025 to Jun 2026). [Jia, Moallemi et al., AFT 2026](https://drops.dagstuhl.de/entities/document/10.4230/LIPIcs.AFT.2026.36)
- About **400,000 wallets** on Hyperliquid consumer apps lost about **$280M**. Typical deposits are $30–60, and only **about 1 in 7** new traders is still trading after three months. [Hyperdash via KuCoin](https://www.kucoin.com/blog/hyperliquid-retail-traders-280-million-losses)
- On **17 Oct 2026**, chip-stock perps on Hyperliquid fell **6% on a Saturday night** while the reference price fell **1.5%**, and **$43.8M** was force-closed in **ten minutes**. [Bitquery](https://bitquery.io/investigations/hyperliquid-stock-perps-saturday-crash)
- No venue refunds a liquidation today. Synthetix tested "wick insurance" in a trading competition only. [Synthetix](https://blog.synthetix.io/wick-insurance/)

### The user's words
> "I was right about Nvidia and still got liquidated."
> "Why can't I trade Nvidia on Saturday?"
> "I just want up or down on Nvidia's earnings, with a loss I can live with."

*(These are representative quotes for copy. Replace them with real user quotes as soon as interviews exist.)*

---

## 4. The product

### Two tabs, one engine

| | **Earnings moments** (home) | **Trade** |
|---|---|---|
| What it is | Up or Down on a stock around its earnings report, with a max loss | Up or Down with leverage on any of 59 Phoenix markets, with an optional refund if you're liquidated |
| The user picks | Moment, side, max loss | Market, side, amount, leverage, "Refund if liquidated" on/off |
| Ends | After the event, automatically | When you close it, at liquidation, or (refund on) at the end of the refund window |
| What you can lose | The max loss shown on the button | Your margin, minus the refund if liquidated |
| Underneath | An isolated-margin Phoenix perp + a pm-AMM protection token, bought in one transaction | An isolated-margin Phoenix perp; with the refund on, + a pm-AMM outcome token that pays if price touches the liquidation level, on the same mark |
| Why it exists | The weekly habit: the moments everyone is already watching | The order flow: leverage people can trust, any day of the week |

**The shared engine:**
- **pm-AMM outcome markets** for protection and refunds, created by desk.sol on demand.
- **Phoenix's 24/7 mark prices**, posted on-chain by our price relay, settle both.

### Stocks + Earn: who pays the refund
- **Buy** a token of any listed stock, commodity or currency at the Phoenix price. Sell it back any time.
- **Earn:** put it in its symbol's holder vault. The vault shorts the same amount, so price moves are hedged. Holders earn funding plus refund costs, and pay the refunds. Withdraw any time; your own tokens come back first.
- **The answer to "who pays my refund?":** that stock's holders. The result card says so.

### What the user sees

**Refunded trade:**
```
Gold · Up · 5×
Amount:  $100

Refund if liquidated:  $60   (refund cost $3)
Liquidation price:  $2,431

[ Open with refund ]
```

### The loop
```
 1. PICK A MARKET  →  2. TAKE A SIDE  →  3. WATCH IT LIVE
        ↑                                       ↓
 5. RESULT + NEXT TRADE  ←───  4. SETTLE / CLOSE ←┘
```
1. **Pick a market:** this week's earnings moments on the home screen, or any market on the Trade tab.
2. **Take a side:** Up or Down; on Trade, choose leverage and the refund switch.
3. **Watch it live:** price, your P&L and your liquidation price on one screen.
4. **Settle or close:** moments settle after the event; trades close when you close them. If a refunded trade is liquidated, the refund lands in your wallet.
5. **Result and the next trade:** a shareable result card, then back to 1.

**Rule:** a feature that isn't part of this loop doesn't ship in v1.

### In and out for v1
| In | Out (later, or never) |
|---|---|
| Earnings moments calendar ("This week") | Hourly or other fixed-window Up/Down markets (paused 2026-12-05) |
| Perps on all 59 Phoenix markets with a "Refund if liquidated" switch | A raw order book screen |
| Live screen + result card | Copy trading, social feed, leaderboards |
| Published settlement rule for every outcome market | Parlays |
| Self-custodial, one signature per trade | Building our own exchange |

### Product principles
1. **Four inputs for a trade, three for a moment.** Anything more is a bug.
2. **The refund is always visible.** With the switch on, the refund amount and its cost are on the button before signing, every time.
3. **Rules before the trade.** Every outcome market's settlement price source and time are published before trading opens. Nothing is decided after the fact.
4. **Self-custody by default.** Users trade from their own wallet. Funds sit in on-chain programs, never with us; Earn deposits withdraw any time.

---

## 5. Who it's for

### Beachhead: Asia's US-stock night traders
- US market hours are their evening and night, and they're awake when Wall Street is closed.
- They already trade Nvidia, Micron, SK Hynix, gold and oil, and they already use leverage.
- They're the most-burned and least-served traders in the market.

### Personas

**Ji-ho, 29, Seoul. The night trader.**
- Software engineer who checks US pre-market at 10 p.m. and crypto on weekends.
- Holds 3× chip ETFs and has been burned twice this year.
- Tried stock perps once and was liquidated on a weekend wick.
- **Wants:** "Let me trade Nvidia on Saturday without waking up to zero."
- **desk.sol for Ji-ho:** "SK Hynix up, 5×, refund on, ₩30,000." (Show local currency in the UI; settlement is in USDC.)

**Arjun, 26, Bengaluru. The locked-out investor.**
- Invests in US stocks through an overseas-remittance (LRS) app and follows Big Tech closely.
- Can't buy US options or trade at night. Sees US friends trade earnings night.
- **Wants:** "A simple way to trade the move, at my hours."
- **desk.sol for Arjun:** earnings moments. One side, one max loss, settled after the report. *(Check India rules before targeting; see open questions.)*

**Linh, 31, Ho Chi Minh City. The crypto-native.**
- Trades perps on centralized exchanges and Hyperliquid and knows the tools.
- Got caught in the 17 Oct stock-perp weekend crash.
- **Wants:** leverage on stocks and gold without losing everything to one wick.
- **desk.sol for Linh:** refunded trades on gold and NVDA, any day of the week.

### Not for (v1)
- US, UK and Canadian residents (blocked; Phoenix already geo-blocks them).
- Professional market makers (except as vault liquidity providers, later).
- People looking for passive long-term investing.

---

## 6. Positioning

### Positioning statement
**For** retail traders outside the US who trade US stocks and commodities at night and on weekends,
**desk.sol is** the always-open trading desk
**that** lets you trade any day of the week and refunds you if a wick liquidates you,
**unlike** leveraged ETFs that only trade in US hours, stock perps that liquidate on thin weekend books, or prediction markets that only cover crypto and sports,
**because** desk.sol pairs Phoenix perps with pm-AMM refund markets, settled on Phoenix's 24/7 prices.

### Category
**The always-open desk.** We are not "a perps DEX" or "a prediction market". Those are our plumbing.

### Our comparison
**"Hyperliquid liquidates you. desk.sol refunds you."** We use these comparisons to explain what we are. We never call the product a bet, an option or insurance.

### Competitive map
| Alternative | What it is | Why desk.sol wins |
|---|---|---|
| **3× leveraged ETFs** | Daily-leveraged products | US hours only; decay over time |
| **Hyperliquid stock perps (trade.xyz)** | About $4B a day, 120+ markets | Liquidates with no refund; weekend books are thin; not on Solana |
| **World (world.xyz)** | Solana prediction market, Chainlink-settled; stocks and commodities on its roadmap | No perps, no refunds |
| **Binance / centralized exchanges** | Custodial perps | Custodial, account-based, no refunds |
| **Tokenized stocks (xStocks, Ondo, Backpack)** | Spot stock tokens | No leverage, no refunds, thin weekends |
| **Phoenix's own app** (announced 17 Nov) | Phoenix's frontend | A partner: we send it refunded-trade volume and give its weekend prices a use |

### What we are / what we are not
| We are | We are not |
|---|---|
| An always-open trading desk | A perps exchange |
| Leverage with a refund | A leverage casino |
| Settled by published prices | Settled by votes |
| Self-custodial | A broker holding your money |

---

## 7. Messaging

### Tagline (primary)
**Open all week. Refunded if you're liquidated.**

### Tagline options (for testing)
- **Open on Sunday.**
- **Get liquidated, get refunded.**
- **Up or down, with a refund.**
- **The desk that never closes.**

### Elevator pitches
- **5 seconds:** "US stocks, gold and oil on Solana, open all week, and a refund if you're liquidated."
- **15 seconds:** "Pick Nvidia, gold or oil, pick up or down, pick your leverage. Flip on the refund and, if a wick liquidates you, money comes back. Open on weekends, on Solana."
- **30 seconds:** "Retail traders lost $344M to forced liquidations on Hyperliquid, and no venue refunds a liquidation. desk.sol lets you trade US stocks, gold and oil with leverage, any day of the week, with a refund if a wick takes you out. Plus a weekly calendar of earnings moments with the max loss on the button. Phoenix perps and pm-AMM refund markets, one transaction."

### Message pillars
1. **Always open.** Every day, including Saturday and Sunday.
2. **Refunded leverage.** If a wick takes you out, part of your money comes back. The refund is on the button.
3. **Prices settle everything.** A published price at a published time. No votes, no disputes.
4. **Yours, on-chain.** Your wallet, your funds, rules published before every trade.

### Proof points (cite in the deck)
- Retail liquidation losses: $344M on Hyperliquid's ten biggest markets (AFT 2026); about 400k app wallets down about $280M (Hyperdash).
- Weekend gap: Hyperliquid stock perps keep 13% of weekday activity on weekends (Dune, Jul 2026); $43.8M force-closed in 10 minutes on 17 Oct 2026.
- Korean retail: about $194B in US stocks, concentrated in 3× chip ETFs.
- Wallet distribution: Phantom earned $25M+ in Hyperliquid builder fees (Oct 2026).

---

## 8. Voice & tone

### Voice
**A calm, sharp trader friend.** Someone who's traded at every hour of the night, explains it in one sentence, and never hypes.

| We are | We are not |
|---|---|
| Clear | Jargon-heavy ("delta-neutral basis capture") |
| Calm | Hype ("🚀 100× moon!!") |
| Honest about risk | Hiding the downside |
| Short | Lecturing |
| Confident | Bro-y, casino-coded |

### Rules
- **Lead with the asset and the side, then the number.** "NVDA up, 5×, $20."
- **Say "refund", never "insurance" or "guarantee".** Insurance is regulated language. The refund is an amount shown before signing, not a promise to make you whole.
- **Never say "guaranteed profit",** "free money", "can't lose" or anything like it.
- **Never use "bet" in product UI.** Use "trade" and "take a side". (Marketing to crypto-native audiences may say "call it" or "make the call".)
- **Not gambling copy.** No streaks, no "hot hand", no countdown pressure beyond a real closing time.
- **No emojis in product UI.** Sparingly on social.
- **Numbers are exact.** "$20", not "about twenty bucks".

### Words
| Use | Avoid |
|---|---|
| trade, moment | round, game, spin |
| refund, refunded trade | insurance, cover, guarantee |
| up / down | long / short (fine for crypto-native audiences only) |
| settles, lands | expires, is exercised |
| amount | stake, wager, margin (in UI) |
| leverage 2× / 5× / 10× | leverage slider, max leverage |
| this week, Trade | instruments |

### Sample copy
- **Empty state:** "No open trades. Gold is moving: take a side?"
- **Confirm (refunded):** "Gold up at 5×, $100. If you're liquidated, $60 comes back. Refund cost: $3."
- **Win:** "You closed NVDA up 5×. You made $18.46."
- **Loss:** "You closed NVDA up 5×. You lost $7.20."
- **Liquidated:** "Gold hit your liquidation price. Your refund of $60 is in your wallet."
- **Error:** "That didn't go through. Nothing was charged. Try again?"

---

## 9. Visual identity (direction for the deck and the app)

### Mood
**A trading desk at night that never turns the lights off:** dark, focused, quietly premium. Closer to a Bloomberg terminal redesigned by a consumer app than to a casino or a meme coin.

### Colors (proposal)
| Role | Name | Hex | Use |
|---|---|---|---|
| Background | Night Desk | `#0B0D10` | App and deck backgrounds |
| Surface | Graphite | `#16191E` | Cards, panels |
| Line | Slate | `#2A2F37` | Dividers, borders |
| Text primary | Paper | `#F2F1EC` | Headlines, body |
| Text secondary | Ash | `#8A9099` | Labels, captions |
| Brand accent | Signal | `#C6F432` | The refund amount, primary buttons, brand mark |
| Up | Rise | `#3DDC97` | Up side, gains |
| Down | Fall | `#FF5C5C` | Down side, losses |
| Event | Moment | `#7C8CFF` | Earnings moments, countdowns, live indicator |

- **Signal** (lime) belongs to the **refund amount** and the primary action. It's the brand's signature.
- Up/down colors are only for direction and P&L, never decoration.
- Light mode (for docs and print) inverts to Paper background and Night Desk text; Signal darkens to `#7FA319` for contrast.

### Typography (proposal)
- **Headlines:** Inter Tight or Geist, semibold, tight tracking.
- **Numbers:** JetBrains Mono or Geist Mono, with tabular figures so prices don't jump.
- **Body:** Inter, regular.
- **Rule:** every money number and every clock time is set in the mono face.

### Brand mark (direction)
- A wordmark, **desk.sol**, in lowercase, with the dot set in **Signal**.
- Optional symbol: a horizontal line (the desk) with one short vertical tick (the moment). It also reads as a marker on a timeline.

### Imagery
- Real interface screens over stock photos.
- Timelines, clocks, countdowns and single big numbers.
- **Never:** rockets, moons, lambos, casino chips, dice, slot-machine motion, cartoon mascots.

### Deck style
- One idea per slide, one big number per slide where possible.
- Dark slides, Signal used once per slide at most.
- Charts: thin lines, no 3D, no gradients.

---

## 10. Business model

### Revenue
1. **Builder fee on every perp leg** of a refunded trade, through Phoenix's Flight builder program. *(Fee rates aren't confirmed, and Flight fees currently apply to taker orders only; check before publishing projections.)*
2. **1% creator fee on every market we open**: the pm-AMM charges a 2% swap fee split 50/50 between the protocol and the market creator. desk.sol creates every refund and earnings-moment market. [predict-pm-amm.dev](https://predict-pm-amm.dev/)
3. **Later:** vault fees from outside liquidity providers.

### Why the model compounds
- **Always open:** 59 markets, 7 days a week. Earnings season brings users back every week.
- **Every refunded trade generates both fees** (perp leg + refund market).

### Comparisons for sizing
- Hyperliquid third-party apps: Phantom $25M+ in builder fees cumulative. [Crypto Briefing](https://cryptobriefing.com/phantom-20m-builder-code-revenue-hyperliquid/)

---

## 11. Roadmap

| Phase | What | Goal |
|---|---|---|
| **0. Launch (Dec 2026)** | Earnings moments; Trade tab on all 59 Phoenix markets with "Refund if liquidated" | 50 real traders through the whole loop; at least one full weekend live |
| **1. Wallets (Q1 2027)** | Solflare refund toggle on its Phoenix perps screen; local-currency display; macro moments (Fed, CPI, jobs) | Weekly active traders; share of trades with the refund on |
| **2. More moments (2027)** | Listing-day moments, more refund tuning per market | Something to trade every week for every interest |
| **3. Refund layer (2027+)** | Refunds as a drop-in for other wallets and perps apps; outside vault liquidity providers | Every leveraged trader on Solana can add a refund |

---

## 12. Metrics that matter

**North Star:** **trades per week** (settled earnings moments + Trade-tab trades). It captures acquisition, habit and the completed loop in one number.

| Metric | Why |
|---|---|
| Trades / week | Full loop completed |
| Days active per user per week | Proof of the habit |
| Share of Trade-tab trades with the refund on | Whether the refund is the reason people come |
| Weekend share of volume | Proof that "always open" is real |
| Routed perp volume (USD) | Revenue + Phoenix value |
| pm-AMM volume and fees (USD) | Revenue + pm-AMM traction |
| Vault P&L vs fees earned | Whether refund pricing holds up |
| % of liquidations where the refund paid as shown | Trust in the core promise; must be 100% |

---

## 13. Ecosystem fit

| Partner | What desk.sol gives them |
|---|---|
| **Phoenix** | Refunded-trade volume on its perps through our builder code, and a product that uses its 24/7 weekend prices |
| **pm-AMM (Predict)** | Refund and earnings markets with constant churn and real fees, the short-lived use case the dynamic pm-AMM was designed for |
| **Solflare** | A refund toggle for the Phoenix perps it already offers, consistent with its safety message |
| **Solana Foundation** | Perps volume won back from Hyperliquid |
| **World (prediction market)** | Stock and commodity markets settled by price data, live now; a peer on the same market type |

---

## 14. Trust, risk and honesty

desk.sol only works if people trust the refund and the settlement price. These are brand commitments, not just legal lines.

1. **The refund shown is the refund paid.** If a refund ever fails to pay as shown, we cover the difference and publish what happened.
2. **Rules before the trade.** Every outcome market's price source and settlement time are published before trading opens, and never changed after.
3. **Settlement today is by our relay.** The pm-AMM has no oracle yet. Our resolver settles each market from the Phoenix mark price at the published time, automatically, and we say this openly. On weekends, the Phoenix mark comes from Phoenix's own order book because no stock exchange is open; we say that too. We move to a third-party oracle (Pyth or Chainlink) as soon as it fits.
4. **Unaudited components.** The pm-AMM is unaudited and has a single upgrade key. We cap position sizes and vault size until that changes, and we say so.
5. **Bots are real.** We publish vault P&L and change fees, refund distances or caps if the vault is being drained.
6. **Geography.** We launch only where it's allowed. The US, UK and Canada are blocked from day one.
7. **No promises of profit.** Ever.

---

## 15. Glossary (one meaning per word)

| Term | Meaning |
|---|---|
| **Earnings moment** | An Up or Down trade around one company's earnings report, with a max loss shown before signing |
| **Refunded trade** | A leveraged Up or Down position on a Phoenix market with "Refund if liquidated" on |
| **Refund** | The pm-AMM outcome token inside a refunded trade that pays if price touches the liquidation level |
| **Refund cost** | What the refund costs, shown before signing |
| **Refund window** | The period (up to 4 hours) a refund covers; refunded trades close at its end |
| **Side** | Up or Down |
| **Amount** | What the user puts in |
| **Settle** | The automatic close and payout after an earnings moment, or the refund payout at liquidation |
| **Vault** | The liquidity behind every refund and earnings market |
| **Holder vault (Earn)** | One per symbol: holders' tokens, hedged with a short, backing that symbol's refunds |
| **Result card** | The shareable summary of a settled position |

---

## 16. Open questions (resolve before launch)

1. Phoenix's exact builder fee and whether the Flight builder program is open to us.
2. Refund pricing: how to price a touch contract at the liquidation level, and how much refund (as % of margin) we offer by default.
3. Vault design against bots: fee level, refund window length, per-trade caps, weekend fee premium.
4. Whether "refund" needs legal review in target countries (we avoid "insurance").
5. Where refunded trades and earnings moments are legally permitted (Korea restricts offshore derivatives; India's remittance rules bar derivatives abroad; Vietnam fines offshore venues). Start with Southeast Asia ex-Vietnam and crypto-native users.
6. Which Phoenix markets have enough depth on weekends for refunded trades.
7. Availability of the desk.sol SNS name, domain and handle.

---

## 17. Source list

- Retail liquidation losses on Hyperliquid (AFT 2026): https://drops.dagstuhl.de/entities/document/10.4230/LIPIcs.AFT.2026.36
- Hyperliquid app-user losses and retention: https://www.kucoin.com/blog/hyperliquid-retail-traders-280-million-losses
- Weekend activity on HIP-3 stock perps: https://dune.com/blog/digital-asset-brief-5
- Hyperliquid weekend crash, 17 Oct 2026: https://bitquery.io/investigations/hyperliquid-stock-perps-saturday-crash
- Synthetix wick insurance: https://blog.synthetix.io/wick-insurance/
- Polymarket resolution disputes: https://blogs.law.ox.ac.uk/oblb/blog-post/2026/11/illusion-justice-dispute-resolution-polymarket
- HIP-4 outcome markets: https://www.galaxy.com/insights/research/hyperliquid-hip-4-prediction-markets-polymarket-kalshi-analysis , https://research.4pillars.io/en/research/permissionless-deployment-triples-hip-4-volume-with-permission-the-remaining-constraint
- World prediction market: https://thedefiant.io/news/markets/world-xyz-opens-solana-prediction-market-to-1m-person-waitlist-with-chainlink-powering-resolution
- Solflare Phoenix perps: https://solanacompass.com/news/solflare-perps-hits-15m-in-six-days-as-phoenix-trades-wallet-channel-gains-traction
- Phoenix app + tokenized collateral plan: https://cryptobriefing.com/phoenixtrade-mobile-app-tokenized-equity-perps/
- Hyperliquid builders (Phantom): https://cryptobriefing.com/phantom-20m-builder-code-revenue-hyperliquid/
- 24/7 equity oracles: https://www.theblock.co/news/business/2026-06-10-pyth-launches-24-7-proprietary-indices-for-us-equities-oil-and-metals-404238 , https://chain.link/blog/chainlink-24-5-us-equities-streams
- pm-AMM: https://paradigm.xyz/2024/11/pm-amm , https://ideas.repec.org/p/arx/papers/2607.17428.html , https://predict-pm-amm.dev/
- Korean retail flows: https://www.koreatimes.co.kr/economy/20260804/korean-investors-flock-to-leveraged-us-etfs-take-another-hit
- Phoenix market specs: https://docs.phoenix.trade/phoenix/real-world-assets/market-specs
- Solana Foundation perps call (1 Jun 2026): https://solana.com/news/build-onchain-perps

---

## 18. What changed on 2026-12-05

| Before | Now | Why |
|---|---|---|
| "Trade the moment. Know your max loss before you click." | "Open all week. Refunded if you're liquidated." | "Max loss" didn't land as a hook on its own; earnings moments stay as the home screen |
| One product: the event trade | Earnings moments (home) + Trade tab with "Refund if liquidated" | Weekly habit + order flow for Phoenix |
| — | Hourly Up/Down: added, then dropped the same day | Hourly is ~10× weaker than 15-min even for BTC; single-stock up/down is thin; EU/UK treat it as a retail-banned binary |
| Max loss on the button (Signal color) | Refund amount on the button (Signal color) | Same protection underneath, sold as a refund |
| No leverage choice | Three leverage presets on refunded trades | Leverage traders are the Phoenix flow |
| Manual resolution | Automatic settlement from the Phoenix mark by our relay | Refunds settle on the same price posts the perp liquidates on |
| The desk funds every refund | Stocks + Earn (2026-12-06): holders of each symbol back its refunds | Answers "who pays the refund?" and gives holders a yield |
