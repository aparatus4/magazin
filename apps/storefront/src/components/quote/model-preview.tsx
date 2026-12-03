"use client";

import { useEffect, useRef, useState } from "react";
import {
  AmbientLight,
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from "three";

import {
  QUOTE_PREVIEW_TIMEOUT_MS,
  formatCount,
  formatExtent,
  parsePreviewMessage,
  previewDecision,
  type PreviewBounds,
  type PreviewErrorCode,
} from "@/lib/quote/preview";

/**
 * The model preview (PLAN.md §9.7 item 2572).
 *
 * The file never leaves the browser to render here: it is read as an
 * ArrayBuffer, handed to a dedicated worker, and only a flat triangle soup
 * comes back. Nothing this component computes is sent anywhere — the numbers
 * under the canvas are a courtesy, not a measurement, and the server's parser
 * is the only authority on geometry.
 *
 * Failure is never fatal to the quote: the file stays selected, the upload path
 * (when it exists) is untouched, and the customer sees "preview unavailable"
 * with the reason. A preview is a nicety; losing it must not lose the model.
 */

export interface ModelPreviewLabels {
  title: string;
  pending: string;
  parsing: string;
  triangles: string;
  extent: string;
  unitsNote: string;
  canvasAlt: string;
  skippedTooLarge: string;
  skippedUnsupported: string;
  skippedEmpty: string;
  failedParse: string;
  failedTimeout: string;
  failedTooComplex: string;
  failedWebgl: string;
  retry: string;
}

type PreviewFailure = PreviewErrorCode | "timeout" | "webgl";

type Phase =
  | { kind: "parsing" }
  | { kind: "ready"; triangleCount: number; bounds: PreviewBounds }
  | { kind: "failed"; reason: PreviewFailure };

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** One worker per selection, terminated on unmount and at the wall clock. */
function workOn(
  file: File,
  extension: string,
  callbacks: {
    onGeometry: (positions: Float32Array, triangleCount: number, bounds: PreviewBounds) => void;
    onFailure: (reason: PreviewErrorCode | "timeout") => void;
  },
): () => void {
  const id = 1;
  const worker = new Worker(new URL("./model-preview.worker.ts", import.meta.url), { type: "module" });
  let settled = false;

  const finish = () => {
    settled = true;
    worker.terminate();
  };

  const timer = window.setTimeout(() => {
    if (settled) return;
    finish();
    callbacks.onFailure("timeout");
  }, QUOTE_PREVIEW_TIMEOUT_MS);

  worker.onmessage = (event: MessageEvent<unknown>) => {
    if (settled) return;
    const message = parsePreviewMessage(event.data);
    if (!message || message.id !== id) return;
    window.clearTimeout(timer);
    finish();
    if (message.type === "geometry") {
      callbacks.onGeometry(message.positions, message.triangleCount, message.bounds);
      return;
    }
    callbacks.onFailure(message.code);
  };

  worker.onerror = () => {
    if (settled) return;
    window.clearTimeout(timer);
    finish();
    callbacks.onFailure("parse_failed");
  };

  void file
    .arrayBuffer()
    .then((buffer) => {
      if (settled) return;
      worker.postMessage({ id, extension, buffer }, [buffer]);
    })
    .catch(() => {
      if (settled) return;
      window.clearTimeout(timer);
      finish();
      callbacks.onFailure("parse_failed");
    });

  return () => {
    window.clearTimeout(timer);
    if (!settled) finish();
  };
}

/** The three.js half: one canvas, fitted to the model, disposed on unmount. */
function paint(
  canvas: HTMLCanvasElement,
  container: HTMLElement,
  geometry: BufferGeometry,
  reducedMotion: boolean,
): () => void {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
  // A retina canvas four times the pixels buys nothing for a grey preview.
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));

  const scene = new Scene();
  const material = new MeshStandardMaterial({ color: new Color("#8d867b"), roughness: 0.62, metalness: 0.04 });
  const mesh = new Mesh(geometry, material);
  scene.add(mesh);
  scene.add(new AmbientLight(0xffffff, 0.9));
  const key = new DirectionalLight(0xffffff, 1.9);
  key.position.set(1, 1.6, 1.2);
  scene.add(key);
  // A dim fill from the opposite side: without it a cube reads as a flat
  // silhouette and the customer cannot tell a solid from a hole.
  const fill = new DirectionalLight(0xffffff, 0.55);
  fill.position.set(-1.1, 0.35, -0.9);
  scene.add(fill);

  const bounds = new Box3().setFromBufferAttribute(geometry.getAttribute("position") as BufferAttribute);
  const radius = Math.max(bounds.getSize(new Vector3()).length() / 2, 0.0001);
  const fov = 32;
  const camera = new PerspectiveCamera(fov, 1, radius / 100, radius * 100);
  // Fit the bounding sphere to the vertical field of view, with a margin so a
  // cube's corners are never clipped by the stage.
  const fit = (radius / Math.sin((fov * Math.PI) / 360)) * 1.08;
  camera.position.set(fit * 0.55, fit * 0.42, fit * 0.72);
  camera.lookAt(0, 0, 0);

  let frame = 0;
  let stopped = false;
  const draw = (time: number) => {
    if (stopped) return;
    if (!reducedMotion) mesh.rotation.y = (time / 1000) * 0.28;
    renderer.render(scene, camera);
    frame = window.requestAnimationFrame(draw);
  };

  const resize = () => {
    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  };

  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  frame = window.requestAnimationFrame(draw);

  return () => {
    stopped = true;
    window.cancelAnimationFrame(frame);
    observer.disconnect();
    geometry.dispose();
    material.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  };
}

export function ModelPreview({ file, labels }: { file: File; labels: ModelPreviewLabels }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  // The geometry is a buffer, not render state: keeping it out of `phase` means
  // a re-render never rebuilds it, and the worker's array is not re-copied.
  const positionsRef = useRef<Float32Array | null>(null);
  // The decision is a pure function of the file, so it is computed in render:
  // a file that cannot be previewed never starts a worker, and no effect has to
  // write state just to say "skipped".
  const decision = previewDecision({ name: file.name, size: file.size });
  const extension = decision.kind === "preview" ? decision.extension : null;

  const [phase, setPhase] = useState<Phase>({ kind: "parsing" });
  const [attempt, setAttempt] = useState(0);

  // Parse in the worker, at most once per file and attempt. State is written
  // only from the worker's callbacks (an external system reporting back).
  useEffect(() => {
    if (!extension) return;

    let cancelled = false;
    const cancel = workOn(file, extension, {
      onGeometry: (positions, triangleCount, bounds) => {
        if (cancelled) return;
        positionsRef.current = positions;
        setPhase({ kind: "ready", triangleCount, bounds });
      },
      onFailure: (reason) => {
        if (cancelled) return;
        positionsRef.current = null;
        setPhase({ kind: "failed", reason });
      },
    });

    return () => {
      cancelled = true;
      cancel();
    };
  }, [file, extension, attempt]);

  // Paint, and dispose everything when the geometry or the file changes.
  useEffect(() => {
    if (phase.kind !== "ready") return;
    const canvas = canvasRef.current;
    const container = containerRef.current;
    const positions = positionsRef.current;
    if (!canvas || !container || !positions) return;

    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    // Centred at the origin so the camera fit is symmetric.
    geometry.center();
    geometry.computeBoundingSphere();

    let dispose: (() => void) | null = null;
    try {
      dispose = paint(canvas, container, geometry, prefersReducedMotion());
    } catch {
      geometry.dispose();
      // WebGL is the external system that refused; report it after this effect
      // has finished rather than writing state synchronously inside it.
      window.requestAnimationFrame(() => setPhase({ kind: "failed", reason: "webgl" }));
      return;
    }

    return () => {
      dispose?.();
    };
  }, [phase]);

  const skipped = decision.kind === "skip" ? decision.reason : null;
  const statusText = skipped
    ? skipped === "too_large"
      ? labels.skippedTooLarge
      : skipped === "unsupported"
        ? labels.skippedUnsupported
        : labels.skippedEmpty
    : phase.kind === "parsing"
      ? labels.parsing
      : phase.kind === "failed"
        ? phase.reason === "timeout"
          ? labels.failedTimeout
          : phase.reason === "too_complex"
            ? labels.failedTooComplex
            : phase.reason === "webgl"
              ? labels.failedWebgl
              : labels.failedParse
        : null;

  return (
    <figure className="model-preview" data-preview-phase={skipped ? "skipped" : phase.kind}>
      <figcaption className="model-preview__title">{labels.title}</figcaption>

      <div className="model-preview__stage" ref={containerRef}>
        <canvas ref={canvasRef} role="img" aria-label={labels.canvasAlt} />
        {statusText ? (
          <p className="model-preview__status" aria-live="polite">
            {statusText}
          </p>
        ) : null}
        {phase.kind === "failed" && !skipped ? (
          <button
            className="btn btn--light btn--small"
            type="button"
            onClick={() => {
              setPhase({ kind: "parsing" });
              setAttempt((n) => n + 1);
            }}
          >
            {labels.retry}
          </button>
        ) : null}
      </div>

      {phase.kind === "ready" ? (
        <dl className="model-preview__facts">
          <div>
            <dt>{labels.triangles}</dt>
            <dd>{formatCount(phase.triangleCount)}</dd>
          </div>
          <div>
            <dt>{labels.extent}</dt>
            <dd>{formatExtent(phase.bounds)}</dd>
          </div>
        </dl>
      ) : null}

      <p className="model-preview__note">
        {phase.kind === "ready" ? `${labels.pending} ${labels.unitsNote}` : labels.unitsNote}
      </p>
    </figure>
  );
}
