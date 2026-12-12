"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";

import { createPortraitBust } from "@/lib/three/portrait";
import { createStudio, resizeRenderer } from "@/lib/three/studio";
import { supportsWebGL } from "@/lib/three/support";

/**
 * The portrait form study (PLAN.md §9.10 VF-7), ported from
 * `legacy/src/components/PortraitViewer.tsx`.
 *
 * Loaded through `portrait-preview.tsx`'s dynamic import so `three` stays out of
 * the portrait-studio route's initial JavaScript. Size scales the study; finish
 * only changes the material, so switching either never rebuilds the scene.
 */
export function PortraitPreviewCanvas({
  color,
  scale,
  labels,
}: {
  color: string;
  scale: number;
  labels: { loading: string; hint: string; canvas: string };
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const materialRef = useRef<THREE.MeshPhysicalMaterial | null>(null);
  const groupRef = useRef<THREE.Group | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    if (!supportsWebGL()) return;

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let studio: ReturnType<typeof createStudio>;
    try {
      studio = createStudio(canvas, { fov: 30, exposure: 1, maxPixelRatio: 1.6 });
    } catch {
      return;
    }
    const { renderer, scene, camera, dispose } = studio;

    const lookAt = new THREE.Vector3(0, 1.02, 0);
    const resize = () => {
      const bounds = wrap.getBoundingClientRect();
      resizeRenderer(renderer, camera, bounds.width, bounds.height);
      // Far enough that the head, the neck and the base's full flare fit in a
      // 4:5 panel with margin on every side (the legacy camera cropped the base
      // once the panel changed shape).
      camera.position.set(0.9, 1.62, 6.05);
      camera.lookAt(lookAt);
    };
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(wrap);
    resize();

    let disposed = false;
    let raf = 0;
    let elapsed = 0;
    let last = performance.now();
    const pointer = { dragging: false, lastX: 0, offset: 0, tilt: 0 };

    createPortraitBust(color)
      .then((bust) => {
        if (disposed) return;
        groupRef.current = bust.group;
        materialRef.current = bust.material;
        bust.group.position.y = -0.06;
        scene.add(bust.group);
        setReady(true);
      })
      .catch(() => setReady(false));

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

    let inView = true;
    const visibility = new IntersectionObserver(
      (records) => {
        inView = Boolean(records[0]?.isIntersecting);
      },
      { threshold: 0.01 },
    );
    visibility.observe(wrap);

    const renderFrame = (delta: number) => {
      elapsed += delta;
      const group = groupRef.current;
      if (group) {
        const spin = reduceMotion ? 0 : elapsed * 0.14;
        group.rotation.y = -0.28 + spin + pointer.offset;
        group.rotation.x = THREE.MathUtils.clamp(
          Math.sin(elapsed * 0.4) * 0.012 + pointer.tilt,
          -0.1,
          0.1,
        );
        pointer.offset *= 0.985;
      }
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
      disposed = true;
      cancelAnimationFrame(raf);
      resizeObserver.disconnect();
      visibility.disconnect();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      // The head geometry is cached module-wide; only materials are per-instance.
      scene.traverse((child) => {
        const object = child as THREE.Mesh;
        if (!object.isMesh) return;
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach((material) => material.dispose());
      });
      dispose();
    };
  }, [color]);

  useEffect(() => {
    const group = groupRef.current;
    if (group) group.scale.setScalar(scale);
  }, [scale, ready]);

  return (
    <div ref={wrapRef} className={`viewer viewer--portrait ${ready ? "is-ready" : ""}`}>
      <canvas ref={canvasRef} className="viewer__canvas" aria-label={labels.canvas} />
      {!ready ? <span className="viewer__loading">{labels.loading}</span> : null}
      <span className="viewer__hint" aria-hidden="true">
        <span className="viewer__hint-ring" />
        {labels.hint}
      </span>
    </div>
  );
}
