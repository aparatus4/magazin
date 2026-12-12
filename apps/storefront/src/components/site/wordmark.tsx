"use client";

import { useEffect, useRef } from "react";

type Props = {
  className?: string;
  /** Adds a cursor-following light, visible only through the letterforms. */
  spotlight?: boolean;
};

/**
 * The studio wordmark ("3D Print Studio").
 *
 * The supplied artwork is a single-colour SVG, so it is used as a mask rather
 * than an <img>: the shape is painted with `currentColor`, which lets the same
 * file sit on the ivory header and the ink footer without a second asset or a
 * CSS filter. The source lives at public/brand/3d-print-studio.svg.
 *
 * `spotlight` writes the pointer position into `--wordmark-x/--wordmark-y`; the
 * stylesheet paints a radial gradient there. Because the gradient is a
 * background of a masked element, the light can only be seen *through* the
 * letters — it never spills onto the footer around them.
 */
export function Wordmark({ className, spotlight = false }: Props) {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!spotlight) return;
    const element = ref.current;
    if (!element) return;

    let frame = 0;
    const onMove = (event: PointerEvent) => {
      const box = element.getBoundingClientRect();
      const x = event.clientX - box.left;
      const y = event.clientY - box.top;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        element.style.setProperty("--wordmark-x", `${Math.round(x)}px`);
        element.style.setProperty("--wordmark-y", `${Math.round(y)}px`);
      });
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove);
    };
  }, [spotlight]);

  return (
    <span
      ref={ref}
      className={className ?? "wordmark"}
      role="img"
      aria-label="3D Print Studio"
    />
  );
}
