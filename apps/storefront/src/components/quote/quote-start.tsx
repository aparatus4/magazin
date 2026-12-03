"use client";

import { useRef, useState } from "react";

import { ModelPreviewLazy } from "./model-preview-lazy";
import type { ModelPreviewLabels } from "./model-preview";

/**
 * The quote page's file step (PLAN.md §9.7 item 2572).
 *
 * Only the preview is wired: choosing a file reads it locally, draws it, and
 * nothing else happens. The quote itself — options, upload, server analysis,
 * price — arrives with the items that own those decisions, so this component
 * deliberately has no submit button that would pretend to send something. When
 * the upload lands it hangs off `selected`, which is already the single source
 * of the chosen file.
 */

export interface QuoteStartLabels {
  choose: string;
  hint: string;
  remove: string;
  selected: string;
  empty: string;
  preview: ModelPreviewLabels;
}

export function QuoteStart({ labels }: { labels: QuoteStartLabels }) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [file, setFile] = useState<File | null>(null);

  const onSelect = (files: FileList | null) => {
    const next = files?.[0] ?? null;
    setFile(next);
    if (inputRef.current) inputRef.current.value = "";
  };

  return (
    <div className="quote-start">
      <input
        ref={inputRef}
        id="quote-model-input"
        className="visually-hidden"
        type="file"
        accept=".stl,.obj,.3mf"
        onChange={(event) => onSelect(event.target.files)}
      />

      <div className="quote-start__actions">
        <label className="btn btn--dark btn--small" htmlFor="quote-model-input">
          {labels.choose}
        </label>
        <p className="quote-start__hint">{labels.hint}</p>
      </div>

      {file ? (
        <>
          <div className="quote-start__file">
            <span className="quote-start__label">{labels.selected}</span>
            <span className="quote-start__name">{file.name}</span>
            <button className="quote-start__remove" type="button" onClick={() => setFile(null)}>
              {labels.remove}
            </button>
          </div>
          {/* Changing the file remounts the preview, which terminates the old worker. */}
          <ModelPreviewLazy key={`${file.name}:${file.size}:${file.lastModified}`} file={file} labels={labels.preview} />
        </>
      ) : (
        <p className="quote-start__empty">{labels.empty}</p>
      )}
    </div>
  );
}
