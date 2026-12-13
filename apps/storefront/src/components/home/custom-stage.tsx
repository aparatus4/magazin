"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";

import { supportsWebGL } from "@/lib/three/support";

/**
 * The printer study, kept out of the home's initial JavaScript (PLAN.md §9.10
 * VF-9).
 *
 * `three` is 155 kB gzip and the stage sits six bands down the home page. A
 * static import from `custom-band.tsx` made the bundler put both of its chunks
 * in the route's parser-loaded set, so a visitor paid for a renderer before
 * reading the hero and — on a phone — often never reached it. The chunk is now
 * fetched only when the band is approaching the viewport *and* the device can
 * afford a renderer: below `MIN_WIDTH` the stage keeps the poster it already
 * paints (`custom-stage::before`), which is what a browser without WebGL has
 * always shown here.
 *
 * The decision is taken once, like the hero's (`hero-3d.tsx`): a device that
 * cannot afford the scene does not re-probe on every scroll.
 */
const PrinterStage = dynamic(
  () => import("./printer-stage").then((module) => ({ default: module.PrinterStage })),
  { ssr: false },
);

/** Below this the stage is a phone-width panel; 155 kB of three is not worth it. */
const MIN_WIDTH = 1040;

export function CustomStage({ label }: { label: string }) {
  const slot = useRef<HTMLDivElement>(null);
  const [mount, setMount] = useState(false);

  useEffect(() => {
    const host = slot.current;
    if (!host) return;

    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } })
      .connection;
    const affordable =
      window.matchMedia(`(min-width: ${MIN_WIDTH}px)`).matches &&
      connection?.saveData !== true &&
      supportsWebGL();
    if (!affordable) return;

    let alive = true;
    const observer = new IntersectionObserver(
      (records) => {
        if (!records.some((record) => record.isIntersecting)) return;
        observer.disconnect();
        if (alive) setMount(true);
      },
      // Start early enough that the study is up by the time the band is read.
      { rootMargin: "600px 0px" },
    );
    observer.observe(host);

    return () => {
      alive = false;
      observer.disconnect();
    };
  }, []);

  return (
    <div ref={slot} className="custom-stage__slot">
      {mount ? <PrinterStage label={label} /> : null}
    </div>
  );
}
