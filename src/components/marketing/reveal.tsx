"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/**
 * A gentle entrance for content below the fold.
 *
 * Rendered visible. Only after hydration, and only for something the reader
 * has not reached yet, is it hidden to be revealed on arrival — so a failed
 * script, an old browser or reduced motion all leave it simply there.
 */
export function Reveal({
  children,
  className,
  delay = 0,
}: {
  children: React.ReactNode;
  className?: string;
  /** Position in a group, for a 50ms stagger. */
  delay?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || !("IntersectionObserver" in window)) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Already on screen (or scrolled past): hiding it now would be a flash.
    if (el.getBoundingClientRect().top < window.innerHeight) return;

    el.dataset.reveal = "pending";
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        el.dataset.reveal = "in";
        observer.disconnect();
      },
      { rootMargin: "0px 0px -8% 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      className={cn("ms-reveal", className)}
      style={{ "--stagger": delay } as React.CSSProperties}
    >
      {children}
    </div>
  );
}
