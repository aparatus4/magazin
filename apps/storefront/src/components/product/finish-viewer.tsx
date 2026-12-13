"use client";

import { useEffect, useState, type ComponentType } from "react";

import type { FinishMaterial } from "@/lib/visual/finish-materials";

type CanvasProps = {
  finish: FinishMaterial;
  labels: { loading: string; hint: string; canvas: string };
};

/**
 * Finish picker + study (PLAN.md §9.10 VF-8).
 *
 * The page only mounts this when at least one of the product's finish names
 * resolved to a material, so a product with unfamiliar finishes gets no empty
 * frame. The renderer arrives through a dynamic import on mount: `three` must
 * not sit in the product route's initial JavaScript, and the picker works before
 * the chunk lands.
 *
 * The study is labelled indicative — it shows the finish, not the object the
 * customer will receive.
 */
export function FinishViewer({
  finishes,
  labels,
}: {
  finishes: FinishMaterial[];
  labels: { label: string; note: string; loading: string; hint: string; canvas: string };
}) {
  const [active, setActive] = useState(finishes[0]?.key ?? "");
  const [Canvas, setCanvas] = useState<ComponentType<CanvasProps> | null>(null);

  useEffect(() => {
    let alive = true;
    void import("./finish-viewer-canvas").then((module) => {
      if (alive) setCanvas(() => module.FinishViewerCanvas);
    });
    return () => {
      alive = false;
    };
  }, []);

  const finish = finishes.find((candidate) => candidate.key === active) ?? finishes[0];
  if (!finish) return null;

  return (
    <div className="finish-study">
      <div className="finish-study__head">
        <p className="section-label">{labels.label}</p>
        <p className="finish-study__note">{labels.note}</p>
      </div>

      {Canvas ? (
        <Canvas finish={finish} labels={{ loading: labels.loading, hint: labels.hint, canvas: labels.canvas }} />
      ) : (
        <div className="viewer viewer--finish" aria-hidden="true">
          <span className="viewer__loading">{labels.loading}</span>
        </div>
      )}

      <div className="finish-study__picker" role="group" aria-label={labels.label}>
        {finishes.map((candidate) => (
          <button
            key={candidate.key}
            type="button"
            className={`finish-swatch ${candidate.key === finish.key ? "is-active" : ""}`}
            aria-pressed={candidate.key === finish.key}
            aria-label={candidate.label}
            onClick={() => setActive(candidate.key)}
          >
            <span style={{ backgroundColor: candidate.swatch }} aria-hidden="true" />
            {candidate.label}
          </button>
        ))}
      </div>
    </div>
  );
}
