"use client";

import { useEffect, useState, type ComponentType } from "react";

import type { ModelPreviewLabels } from "./model-preview";

/**
 * Loads the 3D preview only when a file has actually been chosen.
 *
 * `model-preview.tsx` imports `three` and three loaders at module scope, so a
 * static import put ~148 kB of renderer into the route's initial JavaScript
 * (measured: 418 kB on `/custom-printing/quote` against 270 kB elsewhere) for a
 * page where most visitors never pick a file — the budget in PLAN.md §8.2 is
 * "initial JS excluding lazy 3D < 300 kB" and "3D loaded only on pages that use
 * it", and this page uses it only after a selection. The import below is a real
 * dynamic import, so the bundler emits a separate chunk and the module (with
 * `three`) is fetched on first use.
 *
 * While the chunk loads the component renders the localized "reading the model"
 * line instead of a blank panel, so the panel never jumps in height.
 */
export function ModelPreviewLazy({
  file,
  labels,
}: {
  file: File;
  labels: ModelPreviewLabels;
}) {
  const [Preview, setPreview] = useState<ComponentType<{
    file: File;
    labels: ModelPreviewLabels;
  }> | null>(null);

  useEffect(() => {
    let alive = true;
    void import("./model-preview").then((module) => {
      if (alive) setPreview(() => module.ModelPreview);
    });
    return () => {
      alive = false;
    };
  }, []);

  if (!Preview) {
    return <p className="quote-start__empty">{labels.parsing}</p>;
  }

  return <Preview file={file} labels={labels} />;
}
