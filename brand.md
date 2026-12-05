# desk.sol: Brand & Vision

> **US stocks, gold and oil, every hour of the week. If you get liquidated, you get refunded.**

This is the source of truth for desk.sol. The pitch, the deck, the PRD, the landing page and all product copy start here. If something here conflicts with a later doc, this wins until this file is updated.

Last updated: 2026-12-05 (repositioned from "event trades with a max loss" to "always-open desk with refunded leverage"; see section 18)

---

## 0. TL;DR

- **What:** desk.sol is a consumer trading app on Solana for **US stocks, gold, oil and FX**, open **every hour of the week, weekends included**. It does two things:
  1. **Hourly:** pick Up or Down on NVDA, SK Hynix, gold, oil or USDJPY for the current hour. It settles itself at the end of the hour.
  2. **Refunded trades:** go up or down with leverage on any Phoenix market. If a wick liquidates you, a **refund** pays you back.
- **Who:** retail traders **outside the US** who trade US stocks and commodities at night and on weekends. First audience: **Asia's US-stock night traders** (Korea, Southeast Asia, India).
- **Why now:**
  - Fast up/down markets are about **74% of crypto prediction-market volume**, and none exist on stocks or commodities on Solana.
  - Retail traders lost **$344M** to forced liquidations on Hyperliquid's ten biggest markets.
  - Phoenix now publishes stock and commodity prices **24/7**, and the pm-AMM was built for short-lived markets.
- **How it works:** one **pm-AMM liquidity vault** and **Phoenix's 24/7 mark prices** power both halves:
  - Hourly markets are pm-AMM outcome markets that settle on the Phoenix mark at the end of the hour.
  - A refunded trade is an isolated-margin Phoenix perp plus a pm-AMM outcome token that pays if price touches the liquidation level, settled on the same mark. Both legs go in one transaction.
- **Business:** a builder fee on every perp we route, plus a 1% creator fee on every market we open (hourly markets and refunds).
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
3. **Short and simple beats complex.** An hour, a side, an amount. Leverage sliders, maintenance margin and funding rates are the exchange's job.
4. **Prices, not opinions, settle trades.** Every market settles on a published price at a published time. Nobody votes on the result. (Polymarket had more than 1,150 disputed markets in 2026.)
5. **On-chain because it has to be.** We combine a perp venue and an outcome market into one position in one transaction, from the user's own wallet, at 3 a.m. on a Sunday. No broker can do that, and no broker is allowed to sell it to our users.

---

## 3. The problem

### The story (use this in every pitch)
It's Saturday night in Seoul. Nvidia has been all over the news all day, and Wall Street won't open for another 36 hours.

Your choices:
- **Wait until Monday,** and watch the move happen without you.
- **A stock perp at 10×** on a weekend order book with almost nobody in it. One thin-market wick and you're liquidated.
- **A crypto prediction market,** which only has Bitcoin and sports.

So you take the perp. Nvidia dips 4% for two minutes on a quiet book, and you're liquidated. By Monday it's up 3%.

**You were right, and you still lost. And it was the only way to trade at all.**

### The three pains

**Pain 1: the desk is closed when they're awake.**
- Asian retail trades US stocks at night and on weekends, but US markets are open 6.5 hours a day, 5 days a week.
- Stock perps on Hyperliquid keep only **13% of their weekday activity on weekends** (Dune, Jul 2026). [Dune](https://dune.com/blog/digital-asset-brief-5)
- Korean retail holds about **$194B of US stocks**, concentrated in **3× leveraged chip ETFs** that trade only in US hours. [Korea Times](https://www.koreatimes.co.kr/economy/20260804/korean-investors-flock-to-leveraged-us-etfs-take-another-hit)

**Pain 2: the 24/7 alternative liquidates you.**
- Forced liquidations cost front-end retail traders **$344M** on Hyperliquid's ten biggest markets (Mar 2025 to Jun 2026). [Jia, Moallemi et al., AFT 2026](https://drops.dagstuhl.de/entities/document/10.4230/LIPIcs.AFT.2026.36)
- About **400,000 wallets** on Hyperliquid consumer apps lost about **$280M**. Typical deposits are $30–60, and only **about 1 in 7** new traders is still trading after three months. [Hyperdash via KuCoin](https://www.kucoin.com/blog/hyperliquid-retail-traders-280-million-losses)
- On **17 Oct 2026**, chip-stock perps on Hyperliquid fell **6% on a Saturday night** while the reference price fell **1.5%**, and **$43.8M** was force-closed in **ten minutes**. [Bitquery](https://bitquery.io/investigations/hyperliquid-stock-perps-saturday-crash)
- No venue refunds a liquidation today. Synthetix tested "wick insurance" in a trading competition only. [Synthetix](https://blog.synthetix.io/wick-insurance/)

**Pain 3: fast markets exist, just not for stocks.**
- 5- and 15-minute up/down markets are about **74% of crypto prediction-market volume**, about $70M a day across Polymarket and Kalshi. [Messari](https://messari.io/report/a-game-of-volatility), [Dune](https://dune.com/blog/polymarket-fast-markets)
- They're almost all on crypto. Polymarket added 15-minute gold on 29 Oct 2026, has only daily markets on stocks, and doesn't run on Solana. [Fortune](https://fortune.com/2026/10/29/polymarket-now-lets-you-bet-on-golds-price-going-up-or-down-in-the-next-15-minutes/)
- On Solana there is no fast market on any stock, commodity or currency.

### The user's words
> "I was right about Nvidia and still got liquidated."
> "Why can't I trade Nvidia on Saturday?"
> "I just want up or down for the next hour, not margin math at 2 a.m."

*(These are representative quotes for copy. Replace them with real user quotes as soon as interviews exist.)*

---

## 4. The product

### Two halves, one engine

| | **Hourly** | **Refunded trades** |
|---|---|---|
| What it is | Up or Down on one asset for the current hour | Up or Down with leverage on any Phoenix market, with a refund if you're liquidated |
| The user picks | Asset, side, amount | Asset, side, amount, leverage (preset: 2×, 5×, 10×) |
| Ends | At the end of the hour, automatically | When you close it, or at liquidation (refund pays) |
| What you can lose | The amount you put in | Your margin, minus the refund if liquidated |
| Underneath | A pm-AMM outcome market that settles on the Phoenix mark at the end of the hour | An isolated-margin Phoenix perp + a pm-AMM outcome token that pays if price touches the liquidation level, on the same mark |
| Why it exists | The daily habit: something to trade every hour | The order flow: leverage people can trust |

**The shared engine:**
- **One pm-AMM liquidity vault** quotes every hourly market and every refund. It uses the dynamic pm-AMM, which reduces liquidity as each market nears its end.
- **Phoenix's 24/7 mark prices**, posted on-chain by our price relay, settle both.
- **Hourly-market fees fund the vault that backs refunds,** and refunds keep leveraged traders on desk.sol, so each half feeds the other.

### What the user sees

**Hourly:**
```
NVDA · this hour · closes 03:00
Now: $142.18

   ↑ Up  0.52        ↓ Down  0.48

Amount:  $20
If you're right:  $38.46

Settles on the Phoenix price at 03:00.
[ Take Up ]
```

**Refunded trade:**
```
Gold · Up · 5×
Amount:  $100

Refund if liquidated:  $60   (refund cost $3)
Liquidation price:  $2,431

[ Open with refund ]
```

### Earnings, Fed days and listings
There is no separate event product. Big moments are **busier hours on the same calendar**: Nvidia's earnings hour is NVDA's hourly market at 16:00 ET that day, marked **Earnings** on the timeline, with a wider expected move.

### The loop (the product is this loop, nothing else)
```
 1. THIS HOUR  →  2. TAKE A SIDE  →  3. WATCH IT LIVE
       ↑                                      ↓
 5. RESULT + NEXT HOUR  ←───  4. AUTO-SETTLE ←┘
```
1. **This hour:** the home screen is a **timeline** of the hours ahead: NVDA, gold, oil, USDJPY, SK Hynix. Busy hours (earnings, Fed, jobs reports) are marked.
2. **Take a side:** Hourly (one tap), or a refunded trade.
3. **Watch it live:** price, your P&L and the countdown on one screen.
4. **Auto-settle:** the hour ends and money lands in your wallet. If a refunded trade is liquidated, the refund lands too.
5. **Result and the next hour:** a shareable result card, then "Gold, next hour." Back to 1.

**Rule:** a feature that isn't part of this loop doesn't ship in v1.

### In and out for v1
| In | Out (later, or never) |
|---|---|
| Hourly markets on 5–8 assets (NVDA, SK Hynix, gold, oil, USDJPY first), 24/7 | Windows shorter than 15 minutes (stocks barely move in 5) |
| Refunded trades on the same assets, three leverage presets | A raw perp screen or free leverage slider |
| Earnings and macro hours marked on the timeline | A separate event-trade product |
| Live screen + result card + next-hour nudge | Copy trading, social feed, leaderboards |
| Published settlement rule for every market | Parlays across hours and assets (phase 2) |
| One pm-AMM vault for both halves | Building our own exchange |

### Product principles
1. **Three inputs for Hourly, four for refunded trades.** Anything more is a bug.
2. **The refund is always visible.** The refund amount and its cost are on the button before signing, every time.
3. **Every hour has an end.** Hourly markets close themselves. Nothing stays open by accident.
4. **The timeline is the home screen.** We sell hours, not tickers.
5. **Rules before the hour.** Every market's settlement price source and time are published before trading opens. Nothing is decided after the fact.
6. **Self-custody by default.** Users trade from their own wallet. We never hold user funds.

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
- **desk.sol for Ji-ho:** "SK Hynix up, this hour, ₩30,000." And when he wants leverage, the refund toggle. (Show local currency in the UI; settlement is in USDC.)

**Arjun, 26, Bengaluru. The locked-out investor.**
- Invests in US stocks through an overseas-remittance (LRS) app and follows Big Tech closely.
- Can't buy US options or trade at night. Sees US friends trade earnings night.
- **Wants:** "A simple way to trade the move, at my hours."
- **desk.sol for Arjun:** Hourly. One side, one amount, settled in an hour. *(Check India rules before targeting; see open questions.)*

**Linh, 31, Ho Chi Minh City. The crypto-native.**
- Trades perps on centralized exchanges and Hyperliquid and knows the tools.
- Got caught in the 17 Oct stock-perp weekend crash.
- **Wants:** leverage on stocks and gold without losing everything to one wick.
- **desk.sol for Linh:** refunded trades on gold and NVDA, plus Hourly as the quick daily trade.

### Not for (v1)
- US, UK and Canadian residents (blocked; Phoenix already geo-blocks them).
- Professional market makers (except as vault liquidity providers, later).
- People looking for passive long-term investing.

---

## 6. Positioning

### Positioning statement
**For** retail traders outside the US who trade US stocks and commodities at night and on weekends,
**desk.sol is** the always-open trading desk
**that** lets you trade any hour of the week and refunds you if a wick liquidates you,
**unlike** leveraged ETFs that only trade in US hours, stock perps that liquidate on thin weekend books, or prediction markets that only cover crypto and sports,
**because** desk.sol runs hourly markets and refunded perps on one pm-AMM vault and Phoenix's 24/7 prices.

### Category
**The always-open desk.** We are not "a perps DEX" or "a prediction market". Those are our plumbing.

### Our comparison
**"Hyperliquid liquidates you. desk.sol refunds you."** For Hourly: **"Polymarket's fast markets, for stocks and gold, on Solana."** We use these comparisons to explain what we are. We never call the product a bet, an option or insurance.

### Competitive map
| Alternative | What it is | Why desk.sol wins |
|---|---|---|
| **3× leveraged ETFs** | Daily-leveraged products | US hours only; decay over time |
| **Hyperliquid stock perps (trade.xyz)** | About $4B a day, 120+ markets | Liquidates with no refund; weekend books are thin; not on Solana |
| **Polymarket / Kalshi fast markets** | 5- and 15-minute crypto up/down; 15-minute gold since Oct 2026 | Almost all crypto; daily-only on stocks; not on Solana; Kalshi is US-only |
| **World (world.xyz)** | Solana prediction market, Chainlink-settled; stocks and commodities on its roadmap | No perps, no refunds; we're live on stocks and commodities hourly now |
| **Binance / centralized exchanges** | Custodial perps | Custodial, account-based, no refunds |
| **Tokenized stocks (xStocks, Ondo, Backpack)** | Spot stock tokens | No leverage, no hourly product, thin weekends |
| **Phoenix's own app** (announced 17 Nov) | Phoenix's frontend | A partner: we send it refunded-trade volume and give its weekend prices a use |

### What we are / what we are not
| We are | We are not |
|---|---|
| An always-open trading desk | A perps exchange |
| Leverage with a refund | A leverage casino |
| Built around the hour | Built around tickers |
| Settled by published prices | Settled by votes |
| Self-custodial | A broker holding your money |

---

## 7. Messaging

### Tagline (primary)
**Every hour of the week. Refunded if you're liquidated.**

### Tagline options (for testing)
- **Open on Sunday.**
- **Get liquidated, get refunded.**
- **Up or down, this hour.**
- **The desk that never closes.**

### Elevator pitches
- **5 seconds:** "US stocks, gold and oil on Solana, every hour of the week, and a refund if you're liquidated."
- **15 seconds:** "Pick Nvidia, gold or oil, pick up or down for the hour, done. Want leverage? Every trade comes with a refund if a wick liquidates you. Open on weekends, on Solana."
- **30 seconds:** "Fast up/down markets are three-quarters of crypto prediction volume, but nobody offers them on stocks or gold on Solana. And retail traders lost $344M to forced liquidations on Hyperliquid. desk.sol does both: hourly markets on stocks, gold and oil, open all week, plus leveraged trades that refund you if you're liquidated. One pm-AMM vault and Phoenix's 24/7 prices power both."

### Message pillars
1. **Always open.** Every hour, every day, including Saturday and Sunday.
2. **Refunded leverage.** If a wick takes you out, part of your money comes back. The refund is on the button.
3. **Prices settle everything.** A published price at a published time. No votes, no disputes.
4. **Yours, on-chain.** Your wallet, your funds, rules published before every hour.

### Proof points (cite in the deck)
- Fast markets: about 74% of crypto prediction-market volume; about $70M a day (Messari, Dune, 2026).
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
- **Lead with the asset and the hour, then the number.** "NVDA, this hour. $20 Up."
- **Say "refund", never "insurance" or "guarantee".** Insurance is regulated language. The refund is an amount shown before signing, not a promise to make you whole.
- **Never say "guaranteed profit",** "free money", "can't lose" or anything like it.
- **Never use "bet" in product UI.** Use "trade" and "take a side". (Marketing to crypto-native audiences may say "call it" or "make the call".)
- **Hourly is not gambling copy.** No streaks, no "hot hand", no countdown pressure beyond the real closing time.
- **No emojis in product UI.** Sparingly on social.
- **Numbers are exact.** "$20", not "about twenty bucks".

### Words
| Use | Avoid |
|---|---|
| hourly, this hour, next hour | round, game, spin |
| refund, refunded trade | insurance, cover, guarantee |
| up / down | long / short (fine for crypto-native audiences only) |
| settles, lands | expires, is exercised |
| amount | stake, wager, margin (in UI) |
| leverage 2× / 5× / 10× | leverage slider, max leverage |
| timeline, this hour | markets, instruments |

### Sample copy
- **Empty state:** "Gold's next hour opens at 14:00. Want a reminder?"
- **Confirm (Hourly):** "You're taking NVDA up for this hour. $20 in, $38.46 back if you're right. Settles at 03:00."
- **Confirm (refunded):** "Gold up at 5×, $100. If you're liquidated, $60 comes back. Refund cost: $3."
- **Win:** "NVDA closed the hour up. You made $18.46. Next hour opens at 03:00."
- **Loss:** "NVDA closed the hour down. You lost $20, the amount you put in."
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
| Event | Moment | `#7C8CFF` | The current hour, countdowns, busy-hour markers, live indicator |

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
- Optional symbol: a horizontal line (the desk) with one short vertical tick (the hour). It also reads as a marker on a timeline.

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
2. **1% creator fee on every market we open**: the pm-AMM charges a 2% swap fee split 50/50 between the protocol and the market creator. desk.sol creates every hourly market and every refund market. [predict-pm-amm.dev](https://predict-pm-amm.dev/)
3. **Later:** vault fees from outside liquidity providers.

### Why the model compounds
- **Hours repeat:** 24 a day, 7 days a week, per asset. The loop brings users back every day, not every quarter.
- **Every refunded trade generates both fees** (perp leg + refund market).
- **Hourly fees fund the vault that backs refunds,** so volume on one half lowers the cost of the other.

### Comparisons for sizing
- Fast crypto up/down markets: about $70M a day across Polymarket and Kalshi.
- Hyperliquid third-party apps: Phantom $25M+ in builder fees cumulative. [Crypto Briefing](https://cryptobriefing.com/phantom-20m-builder-code-revenue-hyperliquid/)

---

## 11. Roadmap

| Phase | What | Goal |
|---|---|---|
| **0. Launch (Dec 2026)** | Hourly markets on NVDA, SK Hynix, gold, oil, USDJPY, 24/7; refunded trades on the same assets; one vault | 50 real traders through the whole loop; at least one full weekend live |
| **1. Wallets (Q1 2027)** | Solflare refund toggle on its Phoenix perps screen; local-currency display; earnings and macro hours marked on the timeline | Daily active traders; 3+ hours traded per user per week |
| **2. More hours (2027)** | More assets (Phoenix lists 115 markets), parlays across hours and assets, listing-day hours | Something to trade every hour for every interest |
| **3. Refund layer (2027+)** | Refunds as a drop-in for other wallets and perps apps; outside vault liquidity providers | Every leveraged trader on Solana can add a refund |

---

## 12. Metrics that matter

**North Star:** **hours traded per week** (settled Hourly positions + refunded trades). It captures acquisition, habit and the completed loop in one number.

| Metric | Why |
|---|---|
| Hours traded / week | Full loop completed |
| Days active per user per week | Proof of the daily habit |
| Weekend share of volume | Proof that "always open" is real |
| Routed perp volume (USD) | Revenue + Phoenix value |
| pm-AMM volume and fees (USD) | Revenue + pm-AMM traction |
| Vault P&L vs fees earned | Whether the engine survives bots |
| % of liquidations where the refund paid as shown | Trust in the core promise; must be 100% |

---

## 13. Ecosystem fit

| Partner | What desk.sol gives them |
|---|---|
| **Phoenix** | Refunded-trade volume on its perps through our builder code, and a product that uses its 24/7 weekend prices |
| **pm-AMM (Predict)** | Hourly markets and refund markets with constant churn and real fees, exactly the short-lived use case the dynamic pm-AMM was designed for |
| **Solflare** | A refund toggle for the Phoenix perps it already offers, consistent with its safety message, plus hourly markets its users can open daily |
| **Solana Foundation** | Perps volume won back from Hyperliquid, plus daily repeat usage |
| **World (prediction market)** | Stock and commodity markets settled by price data, live now; a peer on the same market type |

---

## 14. Trust, risk and honesty

desk.sol only works if people trust the refund and the settlement price. These are brand commitments, not just legal lines.

1. **The refund shown is the refund paid.** If a refund ever fails to pay as shown, we cover the difference and publish what happened.
2. **Rules before the hour.** Every market's price source and settlement time are published before trading opens, and never changed after.
3. **Settlement today is by our relay.** The pm-AMM has no oracle yet. Our resolver settles each market from the Phoenix mark price at the published time, automatically, and we say this openly. On weekends, the Phoenix mark comes from Phoenix's own order book because no stock exchange is open; we say that too. We move to a third-party oracle (Pyth or Chainlink) as soon as it fits.
4. **Unaudited components.** The pm-AMM is unaudited and has a single upgrade key. We cap position sizes and vault size until that changes, and we say so.
5. **Bots are real.** Bots do 55–62% of fast-market volume elsewhere. We publish vault P&L and change fees, window lengths or caps if the vault is being drained.
6. **Geography.** We launch only where it's allowed. The US, UK and Canada are blocked from day one.
7. **No promises of profit.** Ever.

---

## 15. Glossary (one meaning per word)

| Term | Meaning |
|---|---|
| **Hour** | One hourly market: Up or Down on one asset, from the start of the hour to its end |
| **Hourly** | The product of trading hours |
| **Refunded trade** | A leveraged Up or Down position on a Phoenix market with a refund attached |
| **Refund** | The pm-AMM outcome token inside a refunded trade that pays if price touches the liquidation level |
| **Refund cost** | What the refund costs, shown before signing |
| **Side** | Up or Down |
| **Amount** | What the user puts in |
| **Busy hour** | An hour with a scheduled event (earnings, Fed, jobs report), marked on the timeline |
| **Settle** | The automatic close and payout at the end of an hour, or the refund payout at liquidation |
| **Vault** | The single pm-AMM liquidity pool behind every hourly market and refund |
| **Timeline** | The home screen: the hours ahead, per asset |
| **Result card** | The shareable summary of a settled position |

---

## 16. Open questions (resolve before launch)

1. Phoenix's exact builder fee and whether the Flight builder program is open to us.
2. Refund pricing: how to price a touch contract at the liquidation level, and how much refund (as % of margin) we offer by default.
3. Vault design against bots: fee level, window length (15 min vs 1 hour), per-hour caps, weekend fee premium.
4. Whether "refund" needs legal review in target countries (we avoid "insurance").
5. Where Hourly and refunded trades are legally permitted (Korea restricts offshore derivatives; India's remittance rules bar derivatives abroad; Vietnam fines offshore venues). Start with Southeast Asia ex-Vietnam and crypto-native users.
6. Which Phoenix markets have enough depth on weekends for refunded trades.
7. Availability of the desk.sol SNS name, domain and handle.

---

## 17. Source list

- Fast markets share: https://messari.io/report/a-game-of-volatility , https://dune.com/blog/polymarket-fast-markets
- Polymarket 15-minute gold (29 Oct 2026): https://fortune.com/2026/10/29/polymarket-now-lets-you-bet-on-golds-price-going-up-or-down-in-the-next-15-minutes/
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
| "Trade the moment. Know your max loss before you click." | "Every hour of the week. Refunded if you're liquidated." | "Max loss" didn't land as a hook; users waited weeks between events |
| One product: the event trade | Two halves: Hourly + refunded trades | Daily habit + order flow for Phoenix |
| Calendar of earnings moments | Timeline of hours; events become busy hours | Something to trade every hour, not every few weeks |
| Max loss on the button (Signal color) | Refund amount on the button (Signal color) | Same protection underneath, sold as a refund |
| No leverage choice | Three leverage presets on refunded trades | Leverage traders are the Phoenix flow |
| Manual resolution | Automatic settlement from the Phoenix mark by our relay | Hourly markets can't be settled by hand |
