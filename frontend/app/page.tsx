import Link from "next/link";
import { Nav } from "@/components/Nav";
import { Hero } from "@/components/Hero";
import { World } from "@/components/World";
import { SmoothScroll } from "@/components/SmoothScroll";
import { Wordmark } from "@/components/Mark";

const STATS = [
  {
    n: "$43.8M",
    t: "of chip-stock perp positions were force-closed in ten minutes on 17 Oct 2026, when perps fell 6% while the reference price fell 1.5%.",
    src: "Bitquery",
    href: "https://bitquery.io/investigations/hyperliquid-stock-perps-saturday-crash",
  },
  {
    n: "5%",
    t: "is all it takes to wipe out a 20× position. An ordinary earnings move is bigger than that.",
    src: "Hyperliquid guide",
    href: "https://hyperliquidguide.com/guides/trading/hyperliquid-stock-perps-weekend-gaps",
  },
  {
    n: "905M",
    t: "options contracts traded on Robinhood in Q3 2026. Retail traders in India and much of Asia can't buy US options at all.",
    src: "Robinhood Q3 2026",
    href: "https://investors.robinhood.com/news-releases/news-release-details/robinhood-reports-third-quarter-2026-results",
  },
];

const FEATURES = [
  { img: "/brand/hero.png", pos: "50% 100%", t: "Pick the moment.", b: "The home screen is a calendar of upcoming earnings, each with its expected move. You trade the event, not a ticker." },
  { img: "/brand/reader-wave.jpg", pos: "60% 40%", t: "Your max loss is on the button.", b: "You choose the most you can lose before you sign. That number is fixed and shown on every screen where money is at risk." },
  { img: "/brand/monitor-meadow.jpg", pos: "50% 72%", t: "No liquidation.", b: "The position is sized so the expected event move can't close it, and protection pays out if the stock gaps hard against you." },
  { img: null, pos: "", t: "It settles itself.", b: "When the event window ends, the trade closes and USDC lands in your own wallet. Nothing stays open overnight by accident." },
];

export default function Home() {
  return (
    <>
      <SmoothScroll />
      <Nav />
      <main>
        <Hero />
        <World />

        <div className="stack-strip">
          <p className="stack-label">Built on</p>
          <ul>
            <li><img className="plogo" src="/partners/solana.svg" alt="" />Solana</li>
            <li>Phoenix</li>
            <li><img className="plogo" src="/partners/usdc.svg" alt="" />USDC</li>
          </ul>
        </div>

        <section id="why" className="section problem" aria-labelledby="problem-title">
          <p className="kicker">The problem</p>
          <h2 id="problem-title" className="two-tone">
            Stock perps grew from $15B to $250B a month in 2026.{" "}
            <span>Their liquidations grew with them.</span>
          </h2>
          <ul className="stats">
            {STATS.map((s) => (
              <li key={s.n}>
                <p className="stat-n">{s.n}</p>
                <p>{s.t}</p>
                <a href={s.href} target="_blank" rel="noreferrer" className="source">
                  Source: {s.src}
                </a>
              </li>
            ))}
          </ul>
        </section>

        <section id="product" className="section features" aria-labelledby="features-title">
          <p className="kicker">The product</p>
          <h2 id="features-title" className="two-tone">
            One trade type.{" "}
            <span>A moment, a side and a max loss. Everything else is our job.</span>
          </h2>
          <ul className="feature-cards">
            {FEATURES.map((f, i) => (
              <li
                key={f.t}
                className={`feature-card fc-${i}${f.img ? "" : " fc-dots"}`}
                style={f.img ? { backgroundImage: `url(${f.img})`, backgroundPosition: f.pos } : undefined}
              >
                <h3>{f.t}</h3>
                {!f.img && (
                  <div className="receipt" aria-hidden="true">
                    <p className="receipt-top"><span className="mono">ORCL</span><span>Settled</span></p>
                    <p className="receipt-amt mono">+83.20 <span>USDC</span></p>
                    <p className="receipt-row"><span>Max loss</span><span className="mono">$50.00</span></p>
                    <p className="receipt-row"><span>Sent to</span><span className="mono">7xKp…9fQa</span></p>
                  </div>
                )}
                <p>{f.b}</p>
              </li>
            ))}
          </ul>
        </section>
      </main>

      <footer className="footer">
        <div className="footer-top">
          <div className="footer-brand">
            <Wordmark />
            <p>Earnings trades with a fixed max loss, settled on Solana.</p>
          </div>
          <nav aria-label="Product" className="footer-col">
            <p>Product</p>
            <a href="#how">How it works</a>
            <a href="#why">Why desk.sol</a>
            <a href="#product">Features</a>
          </nav>
          <nav aria-label="Legal" className="footer-col">
            <p>Legal</p>
            <Link href="/terms">Terms of Service</Link>
            <Link href="/privacy">Privacy Policy</Link>
          </nav>
        </div>
        <p className="footer-giant" aria-hidden="true">desk.sol</p>
        <div className="footer-bottom">

          <p className="footer-copy">© 2026 desk.sol <a href="#top" className="footer-top-link">Back to top ↑</a></p>
        </div>
      </footer>
    </>
  );
}
