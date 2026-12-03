"use client";

import { useEffect, useRef } from "react";
import { ShaderImage, type ShaderHandle } from "./ShaderImage";
import { gsap, reducedMotion } from "./motion";
import { Remind } from "./Remind";

/** Dot-matrix reveal: the meadow monitor resolves as you arrive. */
export function Meadow() {
  const section = useRef<HTMLElement>(null);
  const shader = useRef<ShaderHandle>(null);

  useEffect(() => {
    if (reducedMotion()) return;
    const ctx = gsap.context(() => {
      gsap.timeline({
        scrollTrigger: {
          trigger: section.current,
          start: "top bottom",
          end: "top top",
          scrub: 0.5,
          onUpdate: (s) => shader.current?.setProgress(s.progress),
        },
      });
    }, section);
    return () => ctx.revert();
  }, []);

  return (
    <section ref={section} id="remind" className="meadow" aria-labelledby="remind-title">
      <ShaderImage ref={shader} src="/brand/monitor-meadow.jpg" mode={1} focus={[0.5, 0.64]} initial={reducedMotion() ? 1 : 0} className="meadow-canvas" />
      <div className="meadow-copy">
        <h2 id="remind-title">Get early access to desk.sol.</h2>
        <p>One email when trading opens in your country. Nothing else.</p>
        <Remind />
      </div>
    </section>
  );
}
