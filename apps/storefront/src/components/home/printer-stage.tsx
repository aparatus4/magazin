"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";

import { createPrinter } from "@/lib/three/printer";
import { createStudio, resizeRenderer } from "@/lib/three/studio";
import { supportsWebGL } from "@/lib/three/support";

/**
 * The printer study inside the custom-bureau stage (PLAN.md §9.10), loaded on
 * mount so `three` stays out of the route's initial JavaScript.
 *
 * The concept's stage carried fake telemetry ("live build · 62% · 4h 20m").
 * This one moves — the print head traverses the bed — but the labels around it
 * are the study's real settings, not a fabricated job.
 */
export function PrinterStage({ label }: { label: string }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    if (!supportsWebGL()) return;

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let studio: ReturnType<typeof createStudio>;
    try {
      studio = createStudio(canvas, { fov: 32, exposure: 1.02, maxPixelRatio: 1.6 });
    } catch {
      return;
    }
    const { renderer, scene, camera, dispose } = studio;

    const printer = createPrinter();
    printer.group.position.set(0, 0.02, 0);
    scene.add(printer.group);

    const resize = () => {
      const bounds = wrap.getBoundingClientRect();
      resizeRenderer(renderer, camera, bounds.width, bounds.height);
      camera.position.set(2.9, 1.9, 5.2);
      camera.lookAt(0, 0.85, 0);
    };
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(wrap);
    resize();

    let raf = 0;
    let elapsed = 0;
    let last = performance.now();
    let inView = true;
    const visibility = new IntersectionObserver(
      (records) => {
        inView = Boolean(records[0]?.isIntersecting);
      },
      { threshold: 0.01 },
    );
    visibility.observe(wrap);

    const renderFrame = () => {
      if (!reduceMotion) printer.update(elapsed, 0.016);
      renderer.render(scene, camera);
    };

    const animate = () => {
      raf = requestAnimationFrame(animate);
      const now = performance.now();
      const delta = Math.min((now - last) / 1000, 0.05);
      last = now;
      if (!inView) return;
      elapsed += delta;
      renderFrame();
    };

    window.requestAnimationFrame(() => setReady(true));
    if (reduceMotion) {
      renderFrame();
    } else {
      animate();
    }

    return () => {
      cancelAnimationFrame(raf);
      resizeObserver.disconnect();
      visibility.disconnect();
      scene.traverse((child) => {
        const object = child as THREE.Mesh;
        if (!object.isMesh) return;
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach((material) => material.dispose());
      });
      dispose();
    };
  }, []);

  return (
    <div ref={wrapRef} className={`custom-stage__viewer ${ready ? "is-ready" : ""}`}>
      <canvas ref={canvasRef} aria-label={label} />
    </div>
  );
}
