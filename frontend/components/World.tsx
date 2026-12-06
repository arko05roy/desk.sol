"use client";

import { useEffect, useRef } from "react";
import { gsap, reducedMotion } from "./motion";

/*
 * The world behind the door. Its top is the exact last frame of the hero portal.
 * A short bold claim in the sky, and two product objects either side of the reader:
 * the max-loss dial (left) and the event clock (right). Values are illustrative.
 */
export function World() {
  const section = useRef<HTMLElement>(null);

  useEffect(() => {
    if (reducedMotion()) return;
    const ctx = gsap.context(() => {
      gsap.from(".world-claim > *", { opacity: 0, y: 40, duration: 1, ease: "power3.out", stagger: 0.12, scrollTrigger: { trigger: ".world-claim", start: "top 85%" } });
      gsap.from(".pcard", { y: 80, opacity: 0, duration: 1, ease: "power3.out", stagger: 0.12, scrollTrigger: { trigger: ".pcards", start: "top 85%" } });
    }, section);
    return () => ctx.revert();
  }, []);

  return (
    <section ref={section} id="how" className="world" aria-labelledby="world-title">
      <div className="world-claim">
        <h2 id="world-title">We fixed the worst part of perps.</h2>
        <p>Liquidation used to be the end of your trade. On desk.sol it&rsquo;s a payout.</p>
      </div>

      <div className="pcards">
        <a href="#product" className="pcard pc-c">
          <p className="pc-kicker">Perp + prediction</p>
          <h3>Two markets. One click.</h3>
          <p className="pc-sub">We open your Phoenix perp and its prediction market in the same transaction. Go find that anywhere else.</p>
          <span className="pc-go" aria-hidden="true">›</span>
        </a>
        <a href="#product" className="pcard pc-a">
          <p className="pc-kicker">Worst case</p>
          <h3>We show you the bottom.</h3>
          <p className="pc-sub">Your refund and its cost sit on the button before you sign. Other exchanges would rather you didn&rsquo;t ask.</p>
          <span className="pc-go" aria-hidden="true">›</span>
        </a>
        <a href="#product" className="pcard pc-b">
          <p className="pc-kicker">Refunded</p>
          <h3>Wiped out? We pay.</h3>
          <p className="pc-sub">Price hits your level, the market resolves, USDC lands in your wallet. No claim form. No support ticket.</p>
          <span className="pc-go" aria-hidden="true">›</span>
        </a>
      </div>
    </section>
  );
}
