"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

/**
 * Scroll choreography (PLAN.md §9.10 VF-1), ported from `legacy/src/components/Reveal.tsx`.
 *
 * The concept hid its content until an `IntersectionObserver` fired. On the
 * server that is an invisible page: with JavaScript off, or before hydration,
 * every band would sit at `opacity: 0` forever. So this version starts from
 * "visible" and only hides what is still below the fold once it is mounted —
 * an element the visitor can already see never blinks — and a bounded timer
 * reveals anything an observer never reports (a missed callback, a zero-size
 * element, a browser without `IntersectionObserver`).
 *
 * `prefers-reduced-motion` never hides anything: the CSS collapses the
 * transition and the transform, and this component stops observing entirely.
 */
export function Reveal({
  children,
  delay = 0,
  className = "",
  style,
  as: Tag = "div",
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
  style?: CSSProperties;
  as?: "div" | "section" | "article" | "li";
}) {
  const ref = useRef<HTMLElement | null>(null);
  const [state, setState] = useState<"idle" | "pending" | "shown">("idle");

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (media.matches) return;
    if (typeof IntersectionObserver === "undefined") return;

    // Only hide what cannot already be seen: a band the visitor is looking at
    // must not disappear when hydration lands.
    const bounds = element.getBoundingClientRect();
    if (bounds.top < window.innerHeight * 0.92 && bounds.bottom > 0) return;

    // The pending state is applied on the next frame, not synchronously in the
    // effect body: React's lint rules (and the renderer) treat a sync setState
    // here as a cascading render, and one frame is imperceptible.
    let observer: IntersectionObserver | null = null;
    const frame = window.requestAnimationFrame(() => {
      setState("pending");
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            setState("shown");
            observer?.disconnect();
          }
        },
        { threshold: 0.08, rootMargin: "0px 0px -6% 0px" },
      );
      observer.observe(element);
    });

    // A callback that never arrives must not leave the content invisible.
    const fallback = window.setTimeout(() => setState("shown"), 4000);

    return () => {
      window.cancelAnimationFrame(frame);
      observer?.disconnect();
      window.clearTimeout(fallback);
    };
  }, []);

  return (
    <Tag
      ref={ref as never}
      className={`reveal ${className}`.trim()}
      data-reveal={state === "idle" ? undefined : state}
      style={{ "--reveal-delay": `${delay}ms`, ...style } as CSSProperties}
    >
      {children}
    </Tag>
  );
}

/** Reports whether an element is in view; used by the 3D surfaces to pause. */
export function useInView<T extends HTMLElement>(rootMargin = "160px") {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(true);

  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => setInView(Boolean(entries[0]?.isIntersecting)),
      { rootMargin, threshold: 0.01 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [rootMargin]);

  return { ref, inView };
}

/** True when the visitor asked for reduced motion; false during SSR. */
export function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  return reduced;
}
