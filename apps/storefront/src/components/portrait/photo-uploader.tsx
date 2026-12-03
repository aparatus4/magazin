"use client";

import { useRef, useState } from "react";
import { trackEvent } from "@/lib/analytics/client";
import {
  ACCEPTED_UPLOAD_TYPES,
  MAX_SOURCE_PHOTOS,
  PORTRAIT_CONSENT_VERSION,
  checkUploadCandidate,
  commissionErrorKey,
  type UploadRejection,
} from "@/lib/commissions/policy";

/**
 * Source-photo upload, straight to the signed staging URL.
 *
 * Three hops per file, and the browser is trusted for none of them:
 *   1. `POST /api/commissions/:id/assets/upload-intents` (server, authenticated)
 *      reserves a row and returns one short-lived conditional PUT;
 *   2. the file itself goes to that URL with the exact headers the intent
 *      requires — never through our server;
 *   3. `POST …/finalize` hands Medusa the browser's *claim* (bytes + SHA-256);
 *      Medusa re-measures the stored object and refuses a mismatch.
 *
 * When private storage is not provisioned the first hop answers
 * `MEDIA_NOT_CONFIGURED`; that is shown as a plain "uploads are not available in
 * this environment" state instead of a spinner that never ends.
 */

export interface PhotoUploaderLabels {
  title: string;
  copy: string;
  choose: string;
  hint: string;
  upload: string;
  uploading: string;
  finalizing: string;
  done: string;
  retry: string;
  remove: string;
  empty: string;
  minimum: string;
  /** Optional, separate promotional-use permission (§11 D-35). */
  marketingLabel: string;
  marketingCopy: string;
  errors: Record<string, string>;
  fallback: string;
}

type FileStatus = "queued" | "intent" | "uploading" | "finalizing" | "done" | "error";

interface Entry {
  key: string;
  file: File;
  status: FileStatus;
  progress: number;
  errorKey?: string;
}

export interface PhotoUploaderProps {
  commissionId: string;
  labels: PhotoUploaderLabels;
  onUploaded?: (count: number) => void;
}

const REJECTION_KEYS: Record<UploadRejection, string> = {
  type: "errorUploadType",
  size: "errorUploadTooLarge",
  empty: "errorUploadEmpty",
  filename: "errorUploadFilename",
  count: "errorUploadCount",
};

/** KB below a megabyte: a 40 KB photograph is not "0.0 MB". */
function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  return crypto.subtle.digest("SHA-256", bytes).then((digest) =>
    Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join(""),
  );
}

function putWithProgress(
  url: string,
  file: File,
  headers: Record<string, string>,
  onProgress: (percent: number) => void,
): Promise<boolean> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url, true);
    // The object store wants exactly these headers; `credentials: omit` is the
    // default for XHR, so no storefront cookie travels to the bucket.
    for (const [name, value] of Object.entries(headers)) {
      xhr.setRequestHeader(name, value);
    }
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onload = () => resolve(xhr.status >= 200 && xhr.status < 300);
    xhr.onerror = () => resolve(false);
    xhr.ontimeout = () => resolve(false);
    xhr.send(file);
  });
}

export function PhotoUploader({ commissionId, labels, onUploaded }: PhotoUploaderProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [rejection, setRejection] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  // Deliberately its own control, unchecked by default: promotional use is a
  // separate permission from processing the photos to sculpt the piece.
  const [marketingConsent, setMarketingConsent] = useState(false);

  const update = (key: string, patch: Partial<Entry>) => {
    setEntries((current) =>
      current.map((entry) => (entry.key === key ? { ...entry, ...patch } : entry)),
    );
  };

  const onSelect = (files: FileList | null) => {
    if (!files || files.length === 0) return;

    const next: Entry[] = [];
    let rejected: string | null = null;

    for (const file of Array.from(files)) {
      const problem = checkUploadCandidate(
        { type: file.type, size: file.size, name: file.name },
        entries.length + next.length,
        MAX_SOURCE_PHOTOS,
      );
      if (problem) {
        rejected = labels.errors[REJECTION_KEYS[problem]] ?? labels.fallback;
        continue;
      }
      next.push({
        key: `${file.name}:${file.size}:${entries.length + next.length}`,
        file,
        status: "queued",
        progress: 0,
      });
    }

    setRejection(rejected);
    if (next.length > 0) setEntries((current) => [...current, ...next]);
    if (inputRef.current) inputRef.current.value = "";
  };

  const remove = (key: string) => {
    setEntries((current) => current.filter((entry) => entry.key !== key));
  };

  const uploadOne = async (entry: Entry): Promise<boolean> => {
    update(entry.key, { status: "intent", progress: 0, errorKey: undefined });

    const intentResponse = await fetch(
      `/api/commissions/${encodeURIComponent(commissionId)}/assets/upload-intents`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          role: "source_photo",
          content_type: entry.file.type,
          display_filename: entry.file.name.slice(0, 180),
          claimed_byte_size: entry.file.size,
          consent_version: PORTRAIT_CONSENT_VERSION,
          ...(marketingConsent ? { marketing_consent: true } : {}),
        }),
      },
    ).catch(() => null);

    if (!intentResponse || !intentResponse.ok) {
      const code = intentResponse ? ((await intentResponse.json().catch(() => null)) as { code?: string } | null)?.code : null;
      update(entry.key, { status: "error", errorKey: commissionErrorKey(code ?? null) });
      return false;
    }

    const intentBody = (await intentResponse.json()) as {
      asset: { id: string };
      upload_intent: { upload_url: string; required_headers: Record<string, string> };
    };

    update(entry.key, { status: "uploading", progress: 0 });

    const uploaded = await putWithProgress(
      intentBody.upload_intent.upload_url,
      entry.file,
      intentBody.upload_intent.required_headers,
      (progress) => update(entry.key, { progress }),
    );

    if (!uploaded) {
      update(entry.key, { status: "error", errorKey: "errorUploadFailed" });
      return false;
    }

    update(entry.key, { status: "finalizing" });

    const digest = await sha256Hex(await entry.file.arrayBuffer()).catch(() => null);

    const finalizeResponse = await fetch(
      `/api/commissions/${encodeURIComponent(commissionId)}/assets/${encodeURIComponent(intentBody.asset.id)}/finalize`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          claimed_byte_size: entry.file.size,
          ...(digest ? { client_sha256_claim: digest } : {}),
        }),
      },
    ).catch(() => null);

    if (!finalizeResponse || !finalizeResponse.ok) {
      const code = finalizeResponse ? ((await finalizeResponse.json().catch(() => null)) as { code?: string } | null)?.code : null;
      update(entry.key, { status: "error", errorKey: commissionErrorKey(code ?? null) });
      return false;
    }

    update(entry.key, { status: "done", progress: 100 });
    return true;
  };

  const start = async () => {
    setRunning(true);
    setRejection(null);

    let uploaded = 0;
    for (const entry of entries) {
      if (entry.status === "done") {
        uploaded += 1;
        continue;
      }
      if (await uploadOne(entry)) uploaded += 1;
    }

    setRunning(false);
    if (uploaded > 0) {
      // The funnel's upload step (§9.6 item 2341): a batch that landed, counted
      // as a count — never a filename, a size or an object key.
      trackEvent("portrait_photo_upload", { photo_count: uploaded });
      onUploaded?.(uploaded);
    }
  };

  const pending = entries.filter((entry) => entry.status !== "done").length;

  return (
    <section className="photo-uploader" aria-labelledby="photo-uploader-title">
      <p className="section-label">{labels.title}</p>
      <h2 id="photo-uploader-title" className="photo-uploader__title">
        {labels.copy}
      </h2>

      <input
        ref={inputRef}
        id="photo-uploader-input"
        className="photo-uploader__input"
        type="file"
        accept={ACCEPTED_UPLOAD_TYPES.join(",")}
        multiple
        onChange={(event) => onSelect(event.target.files)}
        disabled={running}
      />
      <label className="btn btn--light btn--small" htmlFor="photo-uploader-input">
        {labels.choose}
      </label>
      <p className="photo-uploader__hint">{labels.hint}</p>

      <div className="commission-form__consent">
        <label className="checkbox" htmlFor="photo-marketing-consent">
          <input
            id="photo-marketing-consent"
            name="marketing_consent"
            type="checkbox"
            checked={marketingConsent}
            onChange={(event) => setMarketingConsent(event.target.checked)}
            disabled={running}
          />
          <span>{labels.marketingLabel}</span>
        </label>
        <p className="commission-form__consent-copy">{labels.marketingCopy}</p>
      </div>

      {rejection ? (
        <p className="photo-uploader__error" role="alert">
          {rejection}
        </p>
      ) : null}

      {entries.length === 0 ? (
        <p className="photo-uploader__empty">{labels.empty}</p>
      ) : (
        <ul className="photo-uploader__list">
          {entries.map((entry) => (
            <li key={entry.key} className={`photo-uploader__item photo-uploader__item--${entry.status}`}>
              <div className="photo-uploader__row">
                <span className="photo-uploader__name">{entry.file.name}</span>
                <span className="photo-uploader__size">
                  {formatBytes(entry.file.size)}
                </span>
                <span className="photo-uploader__state">
                  {entry.status === "done"
                    ? labels.done
                    : entry.status === "finalizing"
                      ? labels.finalizing
                      : entry.status === "uploading"
                        ? `${labels.uploading} ${entry.progress}%`
                        : entry.status === "error"
                          ? labels.errors[entry.errorKey ?? ""] ?? labels.fallback
                          : labels.upload}
                </span>
                {entry.status !== "done" && !running ? (
                  <button
                    className="photo-uploader__remove"
                    type="button"
                    onClick={() => remove(entry.key)}
                  >
                    {labels.remove}
                  </button>
                ) : null}
              </div>
              {entry.status === "uploading" ? (
                <div
                  className="photo-uploader__bar"
                  role="progressbar"
                  aria-valuenow={entry.progress}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <span style={{ width: `${entry.progress}%` }} />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <div className="photo-uploader__actions">
        <button
          className="btn btn--dark btn--small"
          type="button"
          onClick={start}
          disabled={running || pending === 0}
        >
          {running ? labels.uploading : labels.upload}
        </button>
        <span className="photo-uploader__minimum">{labels.minimum}</span>
      </div>
    </section>
  );
}
