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
        <h2 id="world-title">Trade earnings. Never get liquidated.</h2>
        <p>Pick the event, the side and the most you can lose. We handle the rest.</p>
      </div>

      <div className="pcards">
        <a href="#product" className="pcard pc-c">
          <p className="pc-kicker">Pick the moment</p>
          <h3>Trade the event, not the ticker.</h3>
          <p className="pc-sub">Choose an upcoming earnings report and a side: Up or Down. That&rsquo;s the whole trade.</p>
          <span className="pc-go" aria-hidden="true">›</span>
        </a>
        <a href="#product" className="pcard pc-a">
          <p className="pc-kicker">No liquidation</p>
          <h3>Your loss is capped.</h3>
          <p className="pc-sub">Pick the most you can lose. The position is sized so the earnings move can&rsquo;t close it.</p>
          <span className="pc-go" aria-hidden="true">›</span>
        </a>
        <a href="#product" className="pcard pc-b">
          <p className="pc-kicker">Settles itself</p>
          <h3>Ends with the event.</h3>
          <p className="pc-sub">When the earnings window closes, USDC lands in your own wallet. Nothing left open.</p>
          <span className="pc-go" aria-hidden="true">›</span>
        </a>
      </div>
    </section>
  );
}
