"use client";

import { useEffect } from "react";

/**
 * Fades in every [data-reveal] element as it scrolls into view. Only elements
 * still below the screen are hidden, so the page reads fine without JavaScript.
 */
export function Reveal() {
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const seen = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          e.target.classList.replace("wait", "in");
          seen.unobserve(e.target);
        }
      },
      { threshold: 0.12 },
    );
    const hidden = [...document.querySelectorAll("[data-reveal]")].filter(
      (el) => el.getBoundingClientRect().top > window.innerHeight,
    );
    for (const el of hidden) {
      el.classList.add("wait");
      seen.observe(el);
    }
    return () => {
      seen.disconnect();
      for (const el of hidden) el.classList.remove("wait");
    };
  }, []);
  return null;
}
