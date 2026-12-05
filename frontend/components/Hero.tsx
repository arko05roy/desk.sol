"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { ShaderImage, type ShaderHandle } from "./ShaderImage";
import { gsap, ScrollTrigger, reducedMotion } from "./motion";

/**
 * Load: the field resolves out of a dot matrix, centre first.
 * Scroll: fly into the dark door; its darkness becomes the next section.
 */
export function Hero() {
  const section = useRef<HTMLElement>(null);
  const shader = useRef<ShaderHandle>(null);

  useEffect(() => {
    if (reducedMotion()) {
      shader.current?.setDots(1);
      return;
    }
    const ctx = gsap.context(() => {
      const intro = { d: 0 };
      gsap.to(intro, { d: 1, duration: 2.2, ease: "power2.inOut", delay: 0.15, onUpdate: () => shader.current?.setDots(intro.d) });
      gsap.from(".hero-name > *", { opacity: 0, y: 24, filter: "blur(8px)", duration: 1, ease: "power3.out", stagger: 0.08, delay: 1.1 });
      gsap.from(".hero-foot > *", { opacity: 0, y: 16, duration: 0.8, ease: "power3.out", stagger: 0.08, delay: 1.5 });

      // Scroll (pinned): fly into the door. Its dark interior IS the next section's background:
      // as the door fills the screen the photo fades and the section underneath is already there.
      const tl = gsap.timeline({
        scrollTrigger: {
          trigger: section.current,
          start: "top top",
          end: "+=120%",
          pin: true,
          scrub: 0.7,
          onUpdate: (s) => {
            shader.current?.setProgress(s.progress);
            section.current?.style.setProperty("--p", String(s.progress));
            section.current?.classList.toggle("hero-done", s.progress > 0.995);
          },
        },
      });
      tl.to(".hero-name", { scale: 0.6, y: "18vh", opacity: 0, ease: "power2.in", duration: 0.15 }, 0);
      tl.to(".hero-foot", { y: 60, opacity: 0, ease: "power2.in", duration: 0.1 }, 0);
      tl.to(".hero-cue", { opacity: 0, duration: 0.05 }, 0);
      tl.to({}, { duration: 1 }, 0);
    }, section);
    return () => {
      ctx.revert();
      ScrollTrigger.refresh();
    };
  }, []);

  return (
    <section ref={section} className="hero" aria-labelledby="hero-title">
      {/* The photo's own lockup (mark + desk.sol in the sky) is the hero name; it resolves with the dots. */}
      <ShaderImage
        ref={shader}
        src="/brand/hero.png"
        mode={0}
        focus={[0.5, 0.62]}
        zoom={1.25}
        initialDots={0}
        className="hero-canvas"
      />
      <div className="hero-name">
        <p className="hero-tag">Wall Street&rsquo;s trading desk, in your wallet.</p>
      </div>
      <p className="hero-cue" aria-hidden="true"><span />Scroll to step through</p>
      <div className="hero-foot">
        <h1 id="hero-title">
          Any US stock, from <span className="coin-word"><span className="coin" style={{ ["--c" as string]: "#76b900", ["--src" as string]: "url(/coins/nvidia.svg)" }} aria-hidden="true" />Nvidia</span> to pre-IPO <span className="coin-word"><span className="coin" style={{ ["--c" as string]: "#d97757", ["--src" as string]: "url(/coins/anthropic.svg)" }} aria-hidden="true" />Anthropic</span>.
          Any country. No liquidation.
        </h1>
        <div className="hero-side">
          <p className="hero-sub">
            Long or short with full upside, a max loss you lock in, built-in protection against hard gaps,
            and USDC paid straight to your wallet. One tap.
          </p>
          <div className="hero-ctas">
            <Link href="/app" className="btn btn-paper">Open the app</Link>
            <a href="#how" className="btn btn-ghost">How it works</a>
          </div>
        </div>
      </div>
    </section>
  );
}
