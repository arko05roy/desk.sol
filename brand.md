# desk.sol: Brand & Vision

> **Trade the moment. Know your max loss before you click.**

This is the source of truth for desk.sol. The pitch, the deck, the PRD, the landing page and all product copy start here. If something here conflicts with a later doc, this wins until this file is updated.

Last updated: 2026-12-03

---

## 0. TL;DR

- **What:** desk.sol is a consumer trading app for **stock moments**: earnings reports, IPO and listing days, and later macro events. You pick a moment, pick a side, and pick your maximum loss. You can't be liquidated, and the trade settles itself after the event.
- **Who:** retail traders **outside the US** who trade US stocks around big moments but can't buy US options. First audience: **Asia's US-stock night traders** (Korea, Southeast Asia, India).
- **Why now:** stock perps moved on-chain in 2026. Solana now has stock perps (Phoenix) and a market maker built for short-lived outcome markets (the pm-AMM). Nobody has turned them into a product for normal people.
- **How it works:** each **event trade** is an isolated-margin perp on Phoenix sized to survive the event, plus a protection token on the pm-AMM that pays out on a hard gap. Both are bought in one transaction from one wallet. The user sees three things: **Up, Down, and Max loss.**
- **Business:** a builder fee on every perp we route, plus a 1% creator fee on every event market we open.
- **One line for investors:** *Robinhood gave America the option. desk.sol gives it to everyone else, with the max loss on the button.*

---

## 1. Name

**desk.sol**

- **"Desk"** is a trading desk: the place professionals sit when the market moves. We give that seat to everyone.
- **".sol"** says where it lives: Solana. It's a native on-chain product, not a crypto feature added to a broker.
- **Spelling:** always lowercase **desk.sol**, including at the start of a sentence. Never "Desk.sol", "DESK.SOL" or "DeskSol".
- **Short form:** "desk" is fine in casual copy ("open desk", "on desk this week"). Never shorten it to "the Desk".
- **Domain/handle direction:** desk.sol (SNS name), plus a matching web domain and X handle. Ownership is not verified yet; secure them before the name is announced.

---

## 2. Vision, mission, belief

### Vision
**A world where anyone, anywhere, can trade the moments that move markets, with the downside they chose and nothing worse.**

### Mission
**Give the rest of the world the defined-risk trade that US retail takes for granted, and make it as simple as picking a side.**

### What we believe
1. **Being right should pay.** The worst outcome in trading isn't being wrong. It's being right and still losing because a wick liquidated you first. We build so that doesn't happen.
2. **Risk should be a number you pick, not math you do.** Leverage sliders, maintenance margin and funding rates are the exchange's job. The user's job is to pick a side and a max loss.
3. **Moments, not markets.** People don't wake up wanting "exposure to ORCL." They wake up thinking "Oracle reports tonight." We organize the product around events, not tickers.
4. **Access is the product.** 905 million options contracts traded on Robinhood in one quarter, and most of the world can't buy one. Closing that gap is the whole point.
5. **On-chain because it has to be.** We combine two venues into one position in one transaction, from the user's own wallet. No broker can do that, and no broker is allowed to sell it to our users. Solana isn't decoration.

---

## 3. The problem

### The story (use this in every pitch)
It's 2 a.m. in Seoul. Nvidia reports in ten minutes. You've followed the company for months, and you know which way this is going.

Your choices:
- **A 3× leveraged ETF**, which slowly loses value even when you're right.
- **A stock perp at 20×**, where one wick wipes you out before the real move arrives.
- **A US option**, which you're not allowed to buy.

So you take the perp. Nvidia beats. The stock spikes down for ninety seconds, then rips higher. Your position was liquidated in the dip.

**You were right, and you still lost.**

### The three pains

**Pain 1: no access to the right instrument.**
- US retail trades earnings through options. Robinhood's options revenue was **$399M in Q3 2026 (+31% YoY)** on a record **905M contracts**. [Robinhood Q3 2026](https://investors.robinhood.com/news-releases/news-release-details/robinhood-reports-third-quarter-2026-results)
- Retail is about **58% of SPX same-day-expiry options volume** (Cboe Q3 2026 earnings call). [transcript](https://www.tradingkey.com/news/transcripts/262261476-)
- Indian residents can't trade US options or futures through the official LRS route. [comparison](https://investingintheweb.com/brokers/best-apps-invest-us-stocks-india/)
- Korean retail holds about **$194B of US stocks**, concentrated in **3× leveraged chip ETFs** that took heavy losses in 2026. [Korea Times](https://www.koreatimes.co.kr/economy/20260804/korean-investors-flock-to-leveraged-us-etfs-take-another-hit), [Korea Herald](https://mbiz.heraldcorp.com/article/10919004)

**Pain 2: the crypto alternative liquidates you.**
- Stock perps on crypto exchanges went from about **$15B to about $250B a month** (April to July 2026). [Crypto Briefing](https://cryptobriefing.com/cex-stock-perpetual-volume-surges-2026/)
- On **17 Oct 2026**, chip-stock perps on Hyperliquid fell **6% on a Saturday night** while the reference price fell **1.5%**, and **$43.8M** of positions were force-closed in **ten minutes**. [Bitquery](https://bitquery.io/investigations/hyperliquid-stock-perps-saturday-crash)
- At 20× leverage, a 5% move against you wipes out the margin, and an ordinary earnings move is bigger than that. [guide](https://hyperliquidguide.com/guides/trading/hyperliquid-stock-perps-weekend-gaps)
- When a pre-IPO market converts to the listed stock, venues warn of "a step change in mark price" that can trigger liquidations. [Hyperliquid guide](https://hyperliquidguide.com/ecosystem/anthropic-ant-perp-pricing)

**Pain 3: everything is split.**
- Perps live in one place, prediction markets in another, tokenized stocks in a third.
- When Anthropic listed, it appeared on Solana as tokenized stock from **four issuers with four rule sets** (Backpack, Ondo, xStocks, Securitize).
- Venues price the same company differently because their settlement rules differ. [Talos](https://www.talos.com/insights/countdown-to-ant-what-the-pre-ipo-perps-markets-say-about-anthropics-ipo)

### The user's words
> "I was right about Nvidia and still got liquidated."
> "I just want to bet on the earnings, not manage margin at 2 a.m."
> "Why can Americans buy a $50 call and I can't?"

*(These are representative quotes for copy. Replace them with real user quotes as soon as interviews exist.)*

---

## 4. The product

### The one object: the event trade
An **event trade** is a position on one stock moment with:
- **a side:** Up or Down;
- **a max loss:** picked by the user, guaranteed by construction;
- **a window:** it opens before the event and settles itself after.

**What the user sees:**
```
Oracle reports Thursday · after the close
Expected move: ±8%

   ↑ Up          ↓ Down

Max loss:  $50
If you're right:  up to $X

No liquidation. Closes itself after the event.
[ Take the trade ]
```

**What's underneath (never shown by default):**
- an **isolated-margin perp on Phoenix**, sized so the expected event move can't liquidate it; and
- a **protection token on the pm-AMM** that pays out if the stock gaps hard against the user.
- **Max loss = isolated margin + protection cost**, shown and fixed before signing.
- Both legs go in **one Solana transaction** from the user's own wallet.

### The loop (the product is this loop, nothing else)
```
 1. THIS WEEK'S MOMENTS  →  2. TAKE AN EVENT TRADE  →  3. WATCH IT LIVE
          ↑                                                    ↓
 5. RESULT + NEXT MOMENT  ←───────  4. AUTO-SETTLE  ←──────────┘
```
1. **This week's moments:** the home screen is a calendar of upcoming events (Oracle Thursday, Micron Tuesday…), each with its expected move.
2. **Take an event trade:** Up or Down, max loss, one signature.
3. **Watch it live:** one screen for the moment results come out: price, your P&L, the reveal.
4. **Auto-settle:** the perp closes when the event window ends, the protection token resolves, and money lands in your wallet.
5. **Result and the next moment:** a shareable result card, then "Micron reports Tuesday." Back to 1.

**Rule:** a feature that isn't part of this loop doesn't ship in v1.

### In and out for v1
| In | Out (later, or never) |
|---|---|
| Earnings events for about 10 large US stocks (start with Phoenix's isolated-margin names: NVDA, AAPL, then others as available) | A raw perp trading screen, leverage slider |
| One trade type: side + max loss | A separate pre-IPO tab (returns as an event type) |
| Auto-close after the event window | Copy trading, social feed, leaderboards |
| Live event screen | Aggregating several venues |
| Result card + next-moment nudge | B2B protection API (phase 3) |
| Published resolution rule for every market | Building our own exchange |

### Product principles
1. **Three inputs, max.** Moment, side, max loss. Anything more is a bug.
2. **The worst case is always visible.** The max-loss number is on the button and on every screen where money is at risk.
3. **No position to babysit.** Every trade has an end. Nothing stays open overnight by accident.
4. **The calendar is the home screen.** We sell moments, not tickers.
5. **Rules before the event.** Every market's resolution rule and data source are published before trading opens. Nothing is decided after the fact.
6. **Self-custody by default.** Users trade from their own wallet. We never hold user funds.

---

## 5. Who it's for

### Beachhead: Asia's US-stock night traders
- US market hours are their evening and night.
- They already trade Nvidia, Micron, SK Hynix, Tesla, and they already use leverage.
- They're the most-burned and least-served traders in the market.

### Personas

**Ji-ho, 29, Seoul. The night trader.**
- Software engineer who checks US pre-market at 10 p.m.
- Holds 3× chip ETFs and has been burned twice this year.
- Has a crypto wallet and has tried stock perps once, liquidated on a wick.
- **Wants:** "Let me bet on Nvidia's earnings without waking up to zero."
- **desk.sol for Ji-ho:** "Nvidia up, max loss ₩70,000." (Show local currency in the UI; settlement is in USDC.)

**Arjun, 26, Bengaluru. The locked-out investor.**
- Invests in US stocks through an LRS app and follows Big Tech closely.
- Can't buy US options. Sees US friends post option wins on earnings night.
- **Wants:** "The same $50 earnings call everyone in the US gets."
- **desk.sol for Arjun:** the defined-risk trade he's not allowed to buy anywhere else.

**Linh, 31, Ho Chi Minh City. The crypto-native.**
- Trades perps on centralized exchanges and Hyperliquid and knows the tools.
- Got caught in a stock-perp weekend crash.
- **Wants:** leverage on stock events without liquidation risk.
- **desk.sol for Linh:** the event trade as a cleaner alternative to raw perps around events.

### Not for (v1)
- US, UK and Canadian residents (blocked; Phoenix already geo-blocks them).
- Professional market makers.
- People looking for passive long-term investing.

---

## 6. Positioning

### Positioning statement
**For** retail traders outside the US who trade US stocks around big moments,
**desk.sol is** the event-trading app
**that** lets you pick a side and a guaranteed max loss on any earnings or listing,
**unlike** leveraged ETFs that decay, stock perps that liquidate, or US options you can't buy,
**because** desk.sol combines a Solana perp and an outcome token into one defined-risk trade.

### Category
We **create** the category: **event trading**. We are not "a perps DEX", "a prediction market" or "an options protocol". Those are our plumbing.

### Our comparison
**"Options, for everyone else."** We use the comparison with options to explain what we are, but we **never call the product an option**. It's an **event trade**. (This keeps the meaning clear without making a regulatory claim.)

### Competitive map
| Alternative | What it is | Why desk.sol wins |
|---|---|---|
| **3× leveraged ETFs** | Daily-leveraged products | Lose value over time; no defined event window; no capped payoff |
| **Hyperliquid stock perps (trade.xyz)** | About $4B a day, 122 markets | Plain leverage that liquidates; not on Solana; no capped-loss product |
| **Binance / centralized exchanges** | Custodial perps, pre-IPO perps | Custodial, account-based, liquidate, no event product |
| **Kalshi / Polymarket earnings markets** | Yes/no "beat?" contracts | US-focused, separate from any position, no leverage on the stock |
| **Tokenized stocks (xStocks, Ondo, Backpack)** | Spot stock tokens | No leverage, no event product, split across issuers |
| **On-chain options protocols** | Calls and puts for experts | Built for experts; none won at Colosseum. We're consumer-first. |
| **Phoenix's own app** (announced) | Phoenix's frontend | A partner: we send them event-driven volume they don't acquire themselves |

### What we are / what we are not
| We are | We are not |
|---|---|
| An event-trading app | A perps exchange |
| A defined-risk product | A leverage casino |
| Built around moments | Built around tickers |
| Self-custodial | A broker holding your money |
| On Solana because we have to be | "X but on-chain" |

---

## 7. Messaging

### Tagline (primary)
**Trade the moment. Know your max loss before you click.**

### Tagline options (for testing)
- **Be right. Get paid. That's it.**
- **Your max loss is on the button.**
- **Earnings night, without the liquidation.**
- **Pick a side. Pick your risk. Watch it land.**

### Elevator pitches
- **5 seconds:** "Defined-risk earnings trades for people who can't buy US options."
- **15 seconds:** "Pick a company's earnings, pick up or down, pick your max loss. No liquidation, no margin math. It settles itself after the event, on Solana."
- **30 seconds:** "Americans trade earnings with options; Robinhood made $399M from options last quarter. Everyone else gets leveraged ETFs that decay or perps that liquidate on a wick. desk.sol turns every earnings report into one simple trade: a side and a max loss. Underneath, it's a Phoenix perp plus pm-AMM protection in a single Solana transaction."

### Message pillars
1. **Be right, get paid.** No wick-outs. If your call is right, the trade shows it.
2. **Your risk is a number.** You pick the max loss. It's guaranteed and always visible.
3. **Moments, not markets.** A calendar of what's moving this week, not a wall of tickers.
4. **Yours, on-chain.** Your wallet, your funds, rules published before every event.

### Proof points (cite in the deck)
- Robinhood options revenue: $399M in Q3 2026, +31% YoY, 905M contracts.
- Stock perps on crypto exchanges: about $15B → about $250B a month (April–July 2026).
- Hyperliquid stock and other third-party markets: about 40% of its volume; trade.xyz about $4B a day.
- $43.8M force-closed in 10 minutes on a weekend gap (17 Oct 2026).
- Korean retail: about $194B in US stocks, concentrated in 3× chip ETFs.
- Hyperliquid third-party apps: about 40% of daily users; Phantom earned $20–25M in builder fees.

---

## 8. Voice & tone

### Voice
**A calm, sharp trader friend.** Someone who's been through earnings night a hundred times, explains it in one sentence, and never hypes.

| We are | We are not |
|---|---|
| Clear | Jargon-heavy ("delta-neutral basis capture") |
| Calm | Hype ("🚀 100× moon!!") |
| Honest about risk | Hiding the downside |
| Short | Lecturing |
| Confident | Bro-y, casino-coded |

### Rules
- **Lead with the moment, then the number.** "Oracle reports Thursday. Max loss $50."
- **Say "max loss", not "risk" or "margin".**
- **Never say "guaranteed profit"**, "free money", "can't lose" or anything like it. Only the *loss* is guaranteed, and only up to the max.
- **Never use "bet" in product UI.** Use "trade" and "take a side". (Marketing to crypto-native audiences may say "call it" or "make the call".)
- **No emojis in product UI.** Sparingly on social.
- **Numbers are exact.** "$50", not "about fifty bucks".

### Words
| Use | Avoid |
|---|---|
| event trade, moment | option, contract, derivative (in UI) |
| max loss | margin, collateral, liquidation price |
| up / down | long / short (fine for crypto-native audiences only) |
| settles, lands | expires, is exercised |
| protection | hedge, insurance (insurance is regulated language) |
| this week's moments | markets, instruments |

### Sample copy
- **Empty state:** "Nothing reporting today. Micron reports Tuesday. Want a reminder?"
- **Confirm screen:** "You're taking Oracle up. Your max loss is $50. This trade closes itself after Thursday's results."
- **Win:** "Oracle beat. You made $83. Micron reports Tuesday."
- **Loss:** "Oracle missed. You lost $50, exactly what you set. Micron reports Tuesday."
- **Error:** "That didn't go through. Nothing was charged. Try again?"

---

## 9. Visual identity (direction for the deck and the app)

### Mood
**A trading desk at night:** dark, focused, quietly premium. Closer to a Bloomberg terminal redesigned by a consumer app than to a casino or a meme coin.

### Colors (proposal)
| Role | Name | Hex | Use |
|---|---|---|---|
| Background | Night Desk | `#0B0D10` | App and deck backgrounds |
| Surface | Graphite | `#16191E` | Cards, panels |
| Line | Slate | `#2A2F37` | Dividers, borders |
| Text primary | Paper | `#F2F1EC` | Headlines, body |
| Text secondary | Ash | `#8A9099` | Labels, captions |
| Brand accent | Signal | `#C6F432` | The max-loss number, primary buttons, brand mark |
| Up | Rise | `#3DDC97` | Up side, gains |
| Down | Fall | `#FF5C5C` | Down side, losses |
| Event | Moment | `#7C8CFF` | Event times, the live indicator |

- **Signal** (lime) belongs to the **max-loss number** and the primary action. It's the brand's signature.
- Up/down colors are only for direction and P&L, never decoration.
- Light mode (for docs and print) inverts to Paper background and Night Desk text; Signal darkens to `#7FA319` for contrast.

### Typography (proposal)
- **Headlines:** Inter Tight or Geist, semibold, tight tracking.
- **Numbers:** JetBrains Mono or Geist Mono, with tabular figures so prices don't jump.
- **Body:** Inter, regular.
- **Rule:** every money number is set in the mono face.

### Brand mark (direction)
- A wordmark, **desk.sol**, in lowercase, with the dot set in **Signal**.
- Optional symbol: a horizontal line (the desk) with one short vertical tick (the moment). It also reads as a chart marker on a timeline.

### Imagery
- Real interface screens over stock photos.
- Calendars, countdowns and single big numbers.
- **Never:** rockets, moons, lambos, casino chips, dice, cartoon mascots.

### Deck style
- One idea per slide, one big number per slide where possible.
- Dark slides, Signal used once per slide at most.
- Charts: thin lines, no 3D, no gradients.

---

## 10. Business model

### Revenue
1. **Builder fee on every perp leg**, through Phoenix's Flight builder program. *(Fee rates aren't confirmed yet; check before publishing projections.)*
2. **1% creator fee on every event market**: the pm-AMM charges a 2% swap fee split 50/50 between the protocol and the market creator, and desk.sol creates every event market. [predict-pm-amm.dev](https://predict-pm-amm.dev/)

### Why the model compounds
- **Events repeat:** earnings every quarter, IPOs, macro prints. The loop brings users back on a schedule.
- **Every user action generates both fees.**
- **Later:** a protection API that other apps pay for (phase 3).

### Comparisons for sizing
- Robinhood options: about $1.6B a year in revenue (Q3 2026 annualized).
- Hyperliquid third-party apps: Phantom $20–25M in builder fees cumulative; the top three apps more than $31M. [CoinGecko](https://www.coingecko.com/research/publications/top-hyperliquid-builders)

---

## 11. Roadmap

| Phase | What | Goal |
|---|---|---|
| **0. Launch (Dec 2026)** | Earnings events on about 10 large stocks, full loop live on mainnet. First live event: Oracle (~10 Dec), then Micron (~15 Dec); dates unconfirmed | 50 real traders through the whole loop |
| **1. Earnings season (Q1 2027)** | The whole January–February earnings calendar, reminders, local-currency display, Solflare connect | Repeat usage: traders taking 3+ events per season |
| **2. More moments (2027)** | IPO and listing days (OpenAI expected 2027), Fed decisions, inflation prints | Something to trade every week of the year |
| **3. Protection layer (2027+)** | desk.sol protection embedded in wallets and other perps apps | Every leveraged trader on Solana can add max-loss protection |

---

## 12. Metrics that matter

**North Star:** **event trades settled per week.** It captures acquisition, trading and the completed loop in one number.

| Metric | Why |
|---|---|
| Event trades settled / week | Full loop completed |
| % of users who trade a 2nd event | Proof that the loop works |
| Moments traded per user per season | Repeat usage (Toly's ask in the Solana Foundation's Request for Startups) |
| Routed perp volume (USD) | Revenue + Phoenix value |
| Event market volume (USD) | Revenue + pm-AMM traction |
| % of trades where the max loss held exactly | Trust in the core promise; must be 100% |

---

## 13. Ecosystem fit

| Partner | What desk.sol gives them |
|---|---|
| **Phoenix** | Event-driven volume on its stock perps, through our builder code. We turn Phoenix's own "earnings week" listings into a product. |
| **pm-AMM (Predict)** | Real event markets with real fees, the use case the pm-AMM was built for |
| **Solflare** | A defined-risk trading product for its users, consistent with its safety message |
| **Solana Foundation** | Growth in Solana's perps share plus repeat usage, both asks from the 9 Nov 2026 Request for Startups |
| **World (prediction market)** | A new kind of underlying (stocks) for event outcome markets |

---

## 14. Trust, risk and honesty

desk.sol only works if people trust the max-loss number. These are brand commitments, not just legal lines.

1. **The max loss is the max loss.** If it ever fails, we cover the difference and publish what happened.
2. **Rules before the event.** Every market's resolution rule and data source are published before trading opens, and never changed after.
3. **Resolution today is manual.** The pm-AMM has no oracle yet: the market creator, us, resolves each market. We resolve from a public price source, by the published rule, and we say this openly. We move to automated resolution as soon as it's available.
4. **Unaudited components.** The pm-AMM is unaudited and has a single upgrade key. We cap position sizes until that changes, and we say so.
5. **Geography.** We launch only where it's allowed. The US, UK and Canada are blocked from day one.
6. **No promises of profit.** Ever.

---

## 15. Glossary (one meaning per word)

| Term | Meaning |
|---|---|
| **Moment** | A scheduled stock event: earnings report, listing day, macro print |
| **Event trade** | desk.sol's single product: a side + a max loss on one moment |
| **Side** | Up or Down |
| **Max loss** | The most a user can lose on an event trade, fixed before signing |
| **Window** | The period an event trade is open, from entry until after the event |
| **Protection** | The pm-AMM outcome token inside an event trade that pays out on a hard gap |
| **Settle** | The automatic close and payout after the window ends |
| **Result card** | The shareable summary of a settled event trade |
| **This week** | The home calendar of upcoming moments |

---

## 16. Open questions (resolve before launch)

1. Phoenix's exact builder fee and whether the Flight builder program is open to us.
2. Which earnings names Phoenix lists with isolated margin and enough depth (confirmed today: NVDA, AAPL, SPCX).
3. Protection-token pricing and liquidity: how much we seed per event.
4. Where event trades are legally permitted among the target countries (Korea restricts offshore derivatives; start with Southeast Asia and crypto-native users).
5. Confirmed earnings dates for Oracle and Micron.
6. Availability of the desk.sol SNS name, domain and handle.

---

## 17. Source list

- Robinhood Q3 2026 results: https://investors.robinhood.com/news-releases/news-release-details/robinhood-reports-third-quarter-2026-results
- Cboe Q3 2026 earnings call: https://www.tradingkey.com/news/transcripts/262261476-
- CEX stock perps growth: https://cryptobriefing.com/cex-stock-perpetual-volume-surges-2026/
- Hyperliquid weekend crash, 17 Oct 2026: https://bitquery.io/investigations/hyperliquid-stock-perps-saturday-crash
- Stock-perp weekend gaps: https://hyperliquidguide.com/guides/trading/hyperliquid-stock-perps-weekend-gaps
- HIP-3 / trade.xyz share: https://castlelabs.io/research/hyperliquid , https://perpex.co/research/hyperliquid-stocks
- Hyperliquid builders: https://www.coingecko.com/research/publications/top-hyperliquid-builders
- Korean retail flows: https://www.koreatimes.co.kr/economy/20260804/korean-investors-flock-to-leveraged-us-etfs-take-another-hit , https://mbiz.heraldcorp.com/article/10919004
- India LRS restrictions: https://investingintheweb.com/brokers/best-apps-invest-us-stocks-india/
- Pre-IPO conversion risk: https://hyperliquidguide.com/ecosystem/anthropic-ant-perp-pricing
- Venue pricing gaps: https://www.talos.com/insights/countdown-to-ant-what-the-pre-ipo-perps-markets-say-about-anthropics-ipo
- Phoenix market specs: https://docs.phoenix.trade/phoenix/real-world-assets/market-specs
- Phoenix earnings-week listings: https://solanacompass.com/news/phoenix-trade-lists-cerebras-systems-tsmc-qualcomm-arm-holdings-and-asml-as-equity-perps-during-big-tech-earnings-week
- pm-AMM: https://predict-pm-amm.dev/ , https://www.npmjs.com/package/@pm-amm/sdk
- Solana Foundation Request for Startups (9 Nov 2026): https://solanacompass.com/news/solanas-new-request-for-startups-lists-11-ideas-from-housing-futures-to-ai-wallet-advisors
