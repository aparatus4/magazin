"use client";

import { ScanLine, Sparkles } from "lucide-react";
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

export interface PortraitStageLabels {
  chipTop: string;
  chipBottom: string;
  tagEyebrow: string;
  tagNote: string;
  finish: string;
  loading: string;
  hint: string;
  canvas: string;
  finishNames: Record<string, string>;
}

/**
 * The portrait band's stage, ported from `legacy/src/components/PortraitStudio.tsx`
 * and styled by the portrait block of `sections.css` (appended verbatim).
 *
 * The concept showed a porcelain/sandstone/obsidian viewer and a `$189` price
 * line; the storefront's commission flow offers matte/satin and no published
 * price, so the stage shows the two finishes it really has, the size that
 * really gets ordered, and no number.
 */
export function PortraitStage({
  sizes,
  finishes,
  labels,
}: {
  sizes: string[];
  finishes: string[];
  labels: PortraitStageLabels;
}) {
  const [size, setSize] = useState(sizes[1] ?? sizes[0] ?? "24");
  const [finish, setFinish] = useState(finishes[1] ?? finishes[0] ?? "satin");
  const [Canvas, setCanvas] = useState<ComponentType<CanvasProps> | null>(null);

  useEffect(() => {
    let alive = true;
    void import("@/components/portrait/portrait-preview-canvas").then((module) => {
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
    <>
      <div className="portrait__stage">
        <div className="portrait__stage-bg" aria-hidden="true" />
        <div className="portrait-band__viewer">
          {Canvas ? (
            <Canvas
              color={material.color}
              scale={scale}
              labels={{ loading: labels.loading, hint: labels.hint, canvas: labels.canvas }}
            />
          ) : (
            <span className="viewer__loading">{labels.loading}</span>
          )}
        </div>
        <div className="portrait__stage-chip portrait__stage-chip--top glass">
          <ScanLine size={14} strokeWidth={1.6} aria-hidden="true" />
          <span>{labels.chipTop}</span>
        </div>
        <div className="portrait__stage-chip portrait__stage-chip--bottom glass">
          <span className="portrait__stage-dot" aria-hidden="true" />
          <span>{labels.chipBottom}</span>
        </div>
        <div className="portrait__stage-tag">
          <span className="eyebrow">{labels.tagEyebrow}</span>
          <strong>
            {size} <span>cm</span>
          </strong>
          <span className="text-small">{labels.finishNames[finish] ?? labels.tagNote}</span>
        </div>
      </div>

      <div className="finish-picker" role="group" aria-label={labels.finish}>
        <span className="finish-picker__label">
          <Sparkles size={13} strokeWidth={1.6} aria-hidden="true" />
          {labels.finish}
        </span>
        <div className="finish-picker__options">
          {finishes.map((value) => {
            const option =
              PORTRAIT_FINISHES[value as keyof typeof PORTRAIT_FINISHES] ?? PORTRAIT_FINISHES.satin;
            return (
              <button
                key={value}
                type="button"
                className={`finish-pick ${value === finish ? "is-active" : ""}`}
                aria-pressed={value === finish}
                onClick={() => setFinish(value)}
              >
                <span className="finish-pick__swatch" style={{ background: option.swatch }} />
                {labels.finishNames[value] ?? value}
              </button>
            );
          })}
        </div>
        <div className="finish-picker__sizes" role="group" aria-label={labels.tagEyebrow}>
          {sizes.map((value) => (
            <button
              key={value}
              type="button"
              className={`finish-pick ${value === size ? "is-active" : ""}`}
              aria-pressed={value === size}
              onClick={() => setSize(value)}
            >
              {value} cm
            </button>
          ))}
        </div>
        <span className="finish-picker__note">{labels.tagNote}</span>
      </div>
    </>
  );
}
