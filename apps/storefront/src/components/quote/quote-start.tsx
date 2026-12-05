"use client";

import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import type { QuoteCapabilities } from "@forma/contracts/quote";

import {
  canCreateQuote,
  quoteFileContentType,
  quoteFileExtension,
  quoteFileProblem,
  resolveSelection,
  type QuoteFileProblem,
} from "@/lib/quotes/start";

import { ModelPreviewLazy } from "./model-preview-lazy";
import type { ModelPreviewLabels } from "./model-preview";

/**
 * The quote's front half (§9.7's quote-surface box).
 *
 * Three server calls in order — create, upload intent, finalize — and the
 * browser's only jobs are choosing among the options the studio configured and
 * PUTting the bytes to the signed URL it was given. Every key, the ceiling and
 * the state belong to Medusa; this component never computes a price and never
 * claims the file was analysed. After finalize it lands on the quote's own page,
 * which tells the truth about `processing` / `review_required`.
 */

export interface QuoteStartLabels {
  optionsTitle: string;
  process: string;
  material: string;
  finish: string;
  quantity: string;
  notes: string;
  notesPlaceholder: string;
  fileTitle: string;
  intakeHint: string;
  choose: string;
  remove: string;
  selected: string;
  empty: string;
  submit: string;
  creating: string;
  uploading: string;
  finalizing: string;
  signInTitle: string;
  signInBody: string;
  signIn: string;
  errorAuth: string;
  errorRate: string;
  errorFile: Record<QuoteFileProblem, string>;
  errorUpload: string;
  errorGeneric: string;
  preview: ModelPreviewLabels;
}

export function QuoteStart({
  capabilities,
  signedIn,
  locale,
  labels,
}: {
  capabilities: QuoteCapabilities;
  signedIn: boolean;
  locale: string;
  labels: QuoteStartLabels;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [selection, setSelection] = useState(() => {
    const first = resolveSelection(capabilities, { process: "", material: "", finish: "" });
    return { process: first.process.key, material: first.material, finish: first.finish };
  });
  const [quantity, setQuantity] = useState(1);
  const [notes, setNotes] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<"idle" | "creating" | "uploading" | "finalizing">("idle");
  const [error, setError] = useState<string | null>(null);

  const resolved = useMemo(
    () => resolveSelection(capabilities, selection),
    [capabilities, selection],
  );
  const process = resolved.process;
  const material = process.materials.find((candidate) => candidate.key === resolved.material)!;

  const fileProblem: QuoteFileProblem | null = file
    ? quoteFileProblem({ name: file.name, size: file.size, extensions: process.extensions })
    : "empty";

  const busy = phase !== "idle";
  const ready =
    signedIn &&
    canCreateQuote({
      process: resolved.process.key,
      material: resolved.material,
      finish: resolved.finish,
      quantity,
      fileProblem,
    });

  const onSelect = (files: FileList | null) => {
    const next = files?.[0] ?? null;
    setFile(next);
    setError(null);
    if (inputRef.current) inputRef.current.value = "";
  };

  /** One coded error for the customer; the provider's text is never forwarded. */
  const errorLine = (code: string | null | undefined): string => {
    if (code === "AUTHENTICATION_REQUIRED") return labels.errorAuth;
    if (code === "RATE_LIMITED") return labels.errorRate;
    return labels.errorGeneric;
  };

  const submit = async () => {
    if (!file || !ready) return;
    setError(null);
    const extension = quoteFileExtension(file.name);
    if (!extension) {
      setError(labels.errorFile.unsupported);
      return;
    }

    try {
      setPhase("creating");
      const created = await fetch("/api/quotes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          process_key: process.key,
          material_key: resolved.material,
          finish_key: resolved.finish,
          quantity,
          ...(notes.trim() ? { customer_notes: notes.trim() } : {}),
        }),
      });
      const createdBody = (await created.json().catch(() => ({}))) as {
        quote?: { id?: string };
        code?: string;
      };
      if (!created.ok || !createdBody.quote?.id) {
        setPhase("idle");
        setError(errorLine(createdBody.code));
        return;
      }
      const quoteId = createdBody.quote.id;

      setPhase("uploading");
      const intentResponse = await fetch(`/api/quotes/${quoteId}/assets/upload-intents`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          extension,
          byte_size: file.size,
          declared_content_type: quoteFileContentType(extension),
        }),
      });
      const intentBody = (await intentResponse.json().catch(() => ({}))) as {
        asset?: { id?: string };
        upload_intent?: { upload_url: string; required_headers: Record<string, string> };
        code?: string;
      };
      if (!intentResponse.ok || !intentBody.upload_intent || !intentBody.asset?.id) {
        setPhase("idle");
        setError(errorLine(intentBody.code));
        return;
      }

      // Exactly the headers the signature covers: an extra one would invalidate it.
      const upload = await fetch(intentBody.upload_intent.upload_url, {
        method: "PUT",
        headers: intentBody.upload_intent.required_headers,
        body: file,
      });
      if (!upload.ok) {
        setPhase("idle");
        setError(labels.errorUpload);
        return;
      }

      setPhase("finalizing");
      const finalized = await fetch(
        `/api/quotes/${quoteId}/assets/${intentBody.asset.id}/finalize`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ claimed_byte_size: file.size }),
        },
      );
      const finalizedBody = (await finalized.json().catch(() => ({}))) as { code?: string };
      if (!finalized.ok) {
        setPhase("idle");
        setError(errorLine(finalizedBody.code));
        return;
      }

      router.push(`/${locale}/account/quotes/${quoteId}`);
    } catch {
      setPhase("idle");
      setError(labels.errorGeneric);
    }
  };

  if (!signedIn) {
    return (
      <div className="quote-start">
        <p className="section-label">{labels.signInTitle}</p>
        <p>{labels.signInBody}</p>
        <a className="btn btn--dark btn--small" href={`/${locale}/account/sign-in?next=/${locale}/custom-printing/quote`}>
          {labels.signIn}
        </a>
      </div>
    );
  }

  return (
    <div className="quote-start">
      <fieldset className="quote-start__options" disabled={busy}>
        <legend className="section-label">{labels.optionsTitle}</legend>

        <label className="quote-start__field">
          <span>{labels.process}</span>
          <select
            value={resolved.process.key}
            onChange={(event) =>
              setSelection({ process: event.target.value, material: "", finish: "" })
            }
          >
            {capabilities.processes.map((candidate) => (
              <option key={candidate.key} value={candidate.key}>
                {candidate.label}
              </option>
            ))}
          </select>
        </label>

        <label className="quote-start__field">
          <span>{labels.material}</span>
          <select
            value={resolved.material}
            onChange={(event) =>
              setSelection({
                process: resolved.process.key,
                material: event.target.value,
                finish: "",
              })
            }
          >
            {process.materials.map((candidate) => (
              <option key={candidate.key} value={candidate.key}>
                {candidate.label}
              </option>
            ))}
          </select>
        </label>

        <label className="quote-start__field">
          <span>{labels.finish}</span>
          <select
            value={resolved.finish}
            onChange={(event) =>
              setSelection({
                process: resolved.process.key,
                material: resolved.material,
                finish: event.target.value,
              })
            }
          >
            {material.finishes.map((candidate) => (
              <option key={candidate.key} value={candidate.key}>
                {candidate.label}
              </option>
            ))}
          </select>
        </label>

        <label className="quote-start__field">
          <span>{labels.quantity}</span>
          <input
            type="number"
            min={1}
            max={100}
            step={1}
            value={quantity}
            onChange={(event) => setQuantity(Number(event.target.value))}
          />
        </label>

        <label className="quote-start__field quote-start__field--wide">
          <span>{labels.notes}</span>
          <textarea
            rows={3}
            maxLength={2000}
            value={notes}
            placeholder={labels.notesPlaceholder}
            onChange={(event) => setNotes(event.target.value)}
          />
        </label>
      </fieldset>

      <p className="section-label">{labels.fileTitle}</p>
      <div className="quote-start__actions">
        <input
          ref={inputRef}
          id="quote-model-input"
          className="visually-hidden"
          type="file"
          accept={process.extensions.map((extension) => `.${extension}`).join(",")}
          onChange={(event) => onSelect(event.target.files)}
        />
        <label className="btn btn--dark btn--small" htmlFor="quote-model-input">
          {labels.choose}
        </label>
        <p className="quote-start__hint">{labels.intakeHint}</p>
      </div>

      {file ? (
        <>
          <div className="quote-start__file">
            <span className="quote-start__label">{labels.selected}</span>
            <span className="quote-start__name">{file.name}</span>
            <button
              className="quote-start__remove"
              type="button"
              disabled={busy}
              onClick={() => setFile(null)}
            >
              {labels.remove}
            </button>
          </div>
          {/* Changing the file remounts the preview, which terminates the old worker. */}
          <ModelPreviewLazy
            key={`${file.name}:${file.size}:${file.lastModified}`}
            file={file}
            labels={labels.preview}
          />
        </>
      ) : (
        <p className="quote-start__empty">{labels.empty}</p>
      )}

      {fileProblem && file ? (
        <p className="quote-start__error" role="alert">
          {labels.errorFile[fileProblem]}
        </p>
      ) : null}
      {error ? (
        <p className="quote-start__error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="quote-start__submit">
        <button className="btn btn--dark" type="button" disabled={!ready || busy} onClick={submit}>
          {phase === "creating"
            ? labels.creating
            : phase === "uploading"
              ? labels.uploading
              : phase === "finalizing"
                ? labels.finalizing
                : labels.submit}
        </button>
      </div>
    </div>
  );
}
