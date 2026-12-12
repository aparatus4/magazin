"use client";

import { useEffect, useState, type ComponentType } from "react";

import { supportsWebGL } from "@/lib/three/support";
import { Turntable } from "./turntable";
import type { HeroVariant } from "./hero-scene";

type SceneProps = { variant: HeroVariant; loadingLabel: string };

/** Studies that have a pre-rendered spin in `public/turntables/`. */
const TURNTABLES = new Set<HeroVariant>(["portrait", "vase", "printer"]);

type Capability = "pending" | "live" | "fallback";

/**
 * Chooses how the hero study is shown (PLAN.md §9.10 VF-2).
 *
 * Live three.js is the enhancement: it needs a WebGL context, a renderer chunk
 * and a GPU. A pre-rendered turntable costs ~290 kB of stills and works
 * everywhere. So the order is: turntable when the device or connection cannot
 * afford the scene (narrow viewport, data saver, no WebGL), live scene
 * otherwise, and the poster underneath as the last resort.
 *
 * The capability is measured once: a device that cannot afford WebGL stays
 * that way, and re-probing per carousel step would churn state and re-request
 * the chunk for no gain. The turntable itself is derived from the slide, so a
 * slide without frames never inherits the previous slide's spin.
 */
export function Hero3D({ variant, loadingLabel }: SceneProps) {
  const [capability, setCapability] = useState<Capability>("pending");
  const [Scene, setScene] = useState<ComponentType<SceneProps> | null>(null);

  useEffect(() => {
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } })
      .connection;
    const affordable =
      window.matchMedia("(min-width: 1200px)").matches &&
      connection?.saveData !== true &&
      supportsWebGL();

    // Deferred one frame so the effect body never sets state synchronously.
    const frame = requestAnimationFrame(() => setCapability(affordable ? "live" : "fallback"));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (capability !== "live") return;

    let alive = true;
    void import("./hero-scene").then((module) => {
      if (alive) setScene(() => module.HeroScene);
    });
    return () => {
      alive = false;
    };
  }, [capability]);

  if (capability === "fallback" && TURNTABLES.has(variant)) {
    return <Turntable variant={variant} />;
  }

  if (!Scene) {
    return (
      <div className="hero-scene hero-scene--pending" aria-hidden="true">
        <span className="hero-scene__orb" />
      </div>
    );
  }

  return <Scene variant={variant} loadingLabel={loadingLabel} />;
}
