"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";

import { createVase } from "@/lib/three/objects";
import { createStudio, resizeRenderer } from "@/lib/three/studio";
import { supportsWebGL } from "@/lib/three/support";
import type { FinishMaterial } from "@/lib/visual/finish-materials";

/**
 * The finish study itself (PLAN.md §9.10 VF-8), ported from
 * `legacy/src/components/FinishViewer.tsx`.
 *
 * Always loaded through `finish-viewer.tsx`'s dynamic import so `three` stays
 * out of the product route's initial JavaScript. The material is swapped on the
 * existing mesh rather than rebuilding the scene, so choosing a finish never
 * flashes.
 */
export function FinishViewerCanvas({
  finish,
  labels,
}: {
  finish: FinishMaterial;
  labels: { loading: string; hint: string; canvas: string };
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const materialRef = useRef<THREE.MeshPhysicalMaterial | null>(null);
  const finishRef = useRef(finish);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    if (!supportsWebGL()) return;

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let studio: ReturnType<typeof createStudio>;
    try {
      studio = createStudio(canvas, { fov: 30, exposure: 1.01, maxPixelRatio: 1.6 });
    } catch {
      return;
    }
    const { renderer, scene, camera, dispose } = studio;

    const active = finishRef.current;
    const group = createVase({
      color: active.color,
      roughness: active.roughness,
      metalness: active.metalness,
      clearcoat: active.clearcoat,
      transmission: active.transmission,
    });
    const vase = group.getObjectByName("vase-body") as THREE.Mesh | undefined;
    if (vase) materialRef.current = vase.material as THREE.MeshPhysicalMaterial;
    scene.add(group);
    window.requestAnimationFrame(() => setReady(true));

    const resize = () => {
      const bounds = wrap.getBoundingClientRect();
      resizeRenderer(renderer, camera, bounds.width, bounds.height);
      camera.position.set(0.9, 1.6, 4.8);
      camera.lookAt(0, 0.82, 0);
    };
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(wrap);
    resize();

    let raf = 0;
    let elapsed = 0;
    let inView = true;
    let last = performance.now();
    const pointer = { dragging: false, lastX: 0, offset: 0 };

    const visibility = new IntersectionObserver(
      (records) => {
        inView = Boolean(records[0]?.isIntersecting);
      },
      { threshold: 0.01 },
    );
    visibility.observe(wrap);

    const onPointerDown = (event: PointerEvent) => {
      pointer.dragging = true;
      pointer.lastX = event.clientX;
      canvas.setPointerCapture(event.pointerId);
      canvas.classList.add("is-dragging");
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!pointer.dragging) return;
      pointer.offset += (event.clientX - pointer.lastX) * 0.007;
      pointer.lastX = event.clientX;
    };
    const onPointerUp = (event: PointerEvent) => {
      pointer.dragging = false;
      canvas.classList.remove("is-dragging");
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    };
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);

    const renderFrame = (delta: number) => {
      elapsed += delta;
      if (!pointer.dragging) pointer.offset *= 0.985;
      group.rotation.y = pointer.offset + (reduceMotion ? 0 : elapsed * 0.12);
      group.position.y = reduceMotion ? 0 : Math.sin(elapsed * 0.5) * 0.008;
      renderer.render(scene, camera);
    };

    const animate = () => {
      raf = requestAnimationFrame(animate);
      const now = performance.now();
      const delta = Math.min((now - last) / 1000, 0.05);
      last = now;
      if (!inView) return;
      renderFrame(delta);
    };

    last = performance.now();
    if (reduceMotion) {
      renderFrame(0.016);
    } else {
      animate();
    }

    return () => {
      cancelAnimationFrame(raf);
      resizeObserver.disconnect();
      visibility.disconnect();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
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

  useEffect(() => {
    const material = materialRef.current;
    if (!material) return;
    material.color.set(finish.color);
    material.roughness = finish.roughness;
    material.metalness = finish.metalness;
    material.clearcoat = finish.clearcoat;
    material.transmission = finish.transmission;
    material.thickness = finish.transmission > 0 ? 0.32 : 0;
    material.transparent = finish.transmission > 0;
    material.opacity = finish.transmission > 0 ? 0.94 : 1;
    material.needsUpdate = true;
  }, [finish]);

  return (
    <div ref={wrapRef} className={`viewer viewer--finish ${ready ? "is-ready" : ""}`}>
      <canvas ref={canvasRef} className="viewer__canvas" aria-label={labels.canvas} />
      {!ready ? <span className="viewer__loading">{labels.loading}</span> : null}
      <span className="viewer__hint" aria-hidden="true">
        <span className="viewer__hint-ring" />
        {labels.hint}
      </span>
    </div>
  );
}
