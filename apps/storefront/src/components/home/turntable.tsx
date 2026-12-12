"use client";

import { useEffect, useRef, useState } from "react";

const FRAMES = 24;
/** Matches the capture step in scripts/render-turntables.mjs (~1047 px / 24). */
const STEP_PX = 44;

function frameUrl(variant: string, index: number): string {
  return `/turntables/${variant}/${String(index).padStart(2, "0")}.webp`;
}

type Props = { variant: string };

/**
 * A pre-rendered spin: 24 WebP stills captured from the real scene by
 * `scripts/render-turntables.mjs`, played back as a turntable.
 *
 * It costs no GPU context, no renderer chunk and roughly 290 kB, which is why
 * it is what phones, data-saver connections and browsers without WebGL get.
 * The study still rotates, still responds to drag, and looks identical on a
 * five-year-old phone — the live scene is the enhancement, not the baseline.
 *
 * The frames are fetched in two steps, and that is a measurement, not a
 * preference: decoding all 24 before claiming ready kept the stage blank until
 * the whole ~290 kB burst had crossed the link, which on a throttled phone put
 * the hero's largest paint at 16 s (PLAN.md §9.10 VF-9). Frame 00 is the
 * poster's replacement and the only one the first paint needs, so it is
 * fetched alone; the other 23 arrive on the first idle callback and the spin
 * starts once they have decoded. Until then the study holds one frame.
 */
export function Turntable({ variant }: Props) {
  const [index, setIndex] = useState(0);
  const [ready, setReady] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; index: number } | null>(null);
  const frames = useRef<HTMLImageElement[]>([]);

  useEffect(() => {
    let alive = true;

    const first = new Image();
    first.src = frameUrl(variant, 0);
    frames.current = [first];

    // `ready` means "one frame is paintable", not "the spin is ready": the
    // poster underneath can step aside as soon as a frame has decoded, and if
    // it never does the poster stays instead of a blank box.
    void first.decode().then(
      () => {
        if (alive) setReady(true);
      },
      () => undefined,
    );

    const prefetch = () => {
      if (!alive) return;
      const rest = Array.from({ length: FRAMES - 1 }, (_, step) => {
        const image = new Image();
        image.src = frameUrl(variant, step + 1);
        return image;
      });
      // Held so the decoded bitmaps stay addressable while the sequence plays.
      frames.current = [first, ...rest];

      void Promise.all(rest.map((image) => image.decode())).then(
        () => {
          if (alive) setLoaded(true);
        },
        () => undefined,
      );
    };

    const idle = window.requestIdleCallback
      ? window.requestIdleCallback(prefetch, { timeout: 2_000 })
      : window.setTimeout(prefetch, 1_200);

    return () => {
      alive = false;
      if (window.cancelIdleCallback) window.cancelIdleCallback(idle);
      else window.clearTimeout(idle);
    };
  }, [variant]);

  useEffect(() => {
    if (!loaded) return;
    const element = wrap.current;
    if (!element) return;

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let visible = true;
    let timer = 0;
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
    });
    observer.observe(element);

    const tick = () => {
      if (visible && !drag.current) setIndex((value) => (value + 1) % FRAMES);
      timer = window.setTimeout(tick, 130);
    };
    timer = window.setTimeout(tick, 130);

    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [loaded]);

  return (
    <div
      ref={wrap}
      className={`hero-scene turntable${ready ? " is-ready" : ""}`}
      aria-hidden="true"
      onPointerDown={(event) => {
        drag.current = { x: event.clientX, index };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (!start) return;
        const steps = Math.round((event.clientX - start.x) / STEP_PX);
        setIndex((((start.index + steps) % FRAMES) + FRAMES) % FRAMES);
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- a frame sequence, not content */}
      <img src={frameUrl(variant, index)} alt="" draggable={false} />
    </div>
  );
}
