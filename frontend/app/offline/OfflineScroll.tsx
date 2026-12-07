"use client";
import { useEffect } from "react";
import { gsap, reducedMotion } from "@/components/motion";

/** Scroll choreography for /offline. Lenis comes from the shared SmoothScroll. */
export function OfflineScroll() {
  useEffect(() => {
    if (reducedMotion()) return;
    const ctx = gsap.context(() => {
      // Hero hands off: copy lifts away, the TV drifts toward you and tilts.
      // Desktop only: on mobile the stacked TV would drift into the next section.
      const mm = gsap.matchMedia();
      mm.add("(min-width: 901px)", () => {
        const hero = { trigger: "[data-hero]", start: "top top", end: "bottom top", scrub: 0.6 };
        gsap.to("[data-hero-copy]", { y: -140, opacity: 0, ease: "none", scrollTrigger: hero });
        gsap.to("[data-hero-tv]", { y: 120, scale: 1.16, rotate: -3, ease: "none", scrollTrigger: hero });
      });

      // Tech section: heading rises, the video tilts up out of the floor.
      gsap.from("[data-tech-head] > *", {
        y: 70, opacity: 0, stagger: 0.12, ease: "none",
        scrollTrigger: { trigger: "[data-tech-head]", start: "top 92%", end: "top 50%", scrub: 0.6 },
      });
      gsap.from("[data-tech-frame]", {
        rotateX: 24, scale: 0.86, y: 90, opacity: 0.25, transformPerspective: 1400, transformOrigin: "50% 100%", ease: "none",
        scrollTrigger: { trigger: "[data-tech-frame]", start: "top 98%", end: "top 35%", scrub: 0.6 },
      });
      gsap.from("[data-score]", {
        y: 80, opacity: 0, ease: "none",
        scrollTrigger: { trigger: "[data-score]", start: "top 100%", end: "top 70%", scrub: 0.6 },
      });
    });
    return () => ctx.revert();
  }, []);
  return null;
}
