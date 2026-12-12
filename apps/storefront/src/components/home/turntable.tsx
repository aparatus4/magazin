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
 */
export function Turntable({ variant }: Props) {
  const [index, setIndex] = useState(0);
  const [ready, setReady] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; index: number } | null>(null);

  useEffect(() => {
    let alive = true;
    const images = Array.from({ length: FRAMES }, (_, i) => {
      const image = new Image();
      image.src = frameUrl(variant, i);
      return image;
    });

    // Every frame must decode before the stage claims to be ready: if one is
    // missing the poster underneath stays visible instead of a blank box.
    void Promise.all(images.map((image) => image.decode())).then(
      () => {
        if (alive) setReady(true);
      },
      () => undefined,
    );

    return () => {
      alive = false;
    };
  }, [variant]);

  useEffect(() => {
    if (!ready) return;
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
  }, [ready]);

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
