"use client";

import { useEffect, useState, type ComponentType } from "react";

import {
  PORTRAIT_FINISHES,
  PORTRAIT_SIZE_SCALE,
  type FinishMaterial,
} from "@/lib/visual/finish-materials";

type CanvasProps = {
  color: string;
  scale: number;
  labels: { loading: string; hint: string; canvas: string };
};

export interface PortraitPreviewLabels {
  label: string;
  note: string;
  size: string;
  finish: string;
  loading: string;
  hint: string;
  canvas: string;
  finishNames: Record<string, string>;
}

/**
 * Portrait size + finish study (PLAN.md §9.10 VF-7).
 *
 * The options are the commission flow's own keys — `COMMISSION_OPTIONS.size`
 * (`18 | 24 | 32`) and `.finish` (`matte | satin`) — passed in by the server
 * page, so this can never offer a size the brief refuses. Size scales the bust;
 * finish changes the material; neither rebuilds the scene.
 *
 * The renderer is loaded on mount (dynamic import) and the panel is labelled a
 * form study: the final likeness is artist-sculpted from photographs, and the
 * page says so in `note`.
 */
export function PortraitPreview({
  sizes,
  finishes,
  labels,
}: {
  sizes: string[];
  finishes: string[];
  labels: PortraitPreviewLabels;
}) {
  const [size, setSize] = useState(sizes[1] ?? sizes[0] ?? "24");
  const [finish, setFinish] = useState(finishes[0] ?? "satin");
  const [Canvas, setCanvas] = useState<ComponentType<CanvasProps> | null>(null);

  useEffect(() => {
    let alive = true;
    void import("./portrait-preview-canvas").then((module) => {
      if (alive) setCanvas(() => module.PortraitPreviewCanvas);
    });
    return () => {
      alive = false;
    };
  }, []);

  const material: FinishMaterial =
    PORTRAIT_FINISHES[finish as keyof typeof PORTRAIT_FINISHES] ?? PORTRAIT_FINISHES.satin;
  const scale = PORTRAIT_SIZE_SCALE[size] ?? 1;

  return (
    <div className="portrait-preview">
      <div className="portrait-preview__head">
        <p className="section-label">{labels.label}</p>
        <p className="portrait-preview__note">{labels.note}</p>
      </div>

      {Canvas ? (
        <Canvas
          color={material.color}
          scale={scale}
          labels={{ loading: labels.loading, hint: labels.hint, canvas: labels.canvas }}
        />
      ) : (
        <div className="viewer viewer--portrait" aria-hidden="true">
          <span className="viewer__loading">{labels.loading}</span>
        </div>
      )}

      <div className="portrait-preview__controls">
        <div className="portrait-preview__group" role="group" aria-label={labels.size}>
          <span className="portrait-preview__legend">{labels.size}</span>
          <div className="portrait-preview__options">
            {sizes.map((value) => (
              <button
                key={value}
                type="button"
                className={`size-chip ${value === size ? "is-active" : ""}`}
                aria-pressed={value === size}
                onClick={() => setSize(value)}
              >
                {value} cm
              </button>
            ))}
          </div>
        </div>

        <div className="portrait-preview__group" role="group" aria-label={labels.finish}>
          <span className="portrait-preview__legend">{labels.finish}</span>
          <div className="portrait-preview__options">
            {finishes.map((value) => {
              const candidate =
                PORTRAIT_FINISHES[value as keyof typeof PORTRAIT_FINISHES] ??
                PORTRAIT_FINISHES.satin;
              return (
                <button
                  key={value}
                  type="button"
                  className={`finish-swatch ${value === finish ? "is-active" : ""}`}
                  aria-pressed={value === finish}
                  onClick={() => setFinish(value)}
                >
                  <span style={{ backgroundColor: candidate.swatch }} aria-hidden="true" />
                  {labels.finishNames[value] ?? value}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
