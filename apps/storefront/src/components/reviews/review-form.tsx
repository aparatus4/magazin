"use client";

import { useEffect, useRef, useState } from "react";
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { REVIEW_PHOTO_LIMITS } from "@forma/contracts/review";
import { submitReviewAction, type ReviewActionState } from "@/app/[locale]/(store)/actions/reviews";

/**
 * The review form on a delivered order line (§9.8 item 6).
 *
 * A client component only for the interaction; the mutation is a Server Action
 * that re-reads the customer from the session and re-checks the line item against
 * the order. The star row is a radio group rather than a hover widget so it works
 * with a keyboard and a screen reader without a second component.
 *
 * Photos are attached **after** the review is written, one request each, through
 * this site's own `/api/reviews/:id/photos` hop: the customer JWT is HttpOnly, and
 * a five-megabyte file must not travel inside a Server Action call. The file input
 * carries no `name`, so the browser never serializes it into the action's body —
 * the explicit upload is the only path. A photo that fails is named in the
 * thank-you state rather than silently dropped, and the review itself is not
 * rolled back: the words are the customer's and are worth keeping.
 */

type UploadState =
  | { phase: "idle" }
  | { phase: "uploading"; done: number; failed: number }
  | { phase: "done"; done: number; failed: number };

const INITIAL: ReviewActionState = { status: "idle" };

export function ReviewForm({
  locale,
  orderId,
  lineItemId,
  productTitle,
}: {
  locale: string;
  orderId: string;
  lineItemId: string;
  productTitle: string;
}) {
  const t = useTranslations("ReviewsPage");
  const [state, action, pending] = useActionState(submitReviewAction, INITIAL);

  const [files, setFiles] = useState<File[]>([]);
  const [rights, setRights] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [upload, setUpload] = useState<UploadState>({ phase: "idle" });
  const uploadedFor = useRef<string | null>(null);

  // Upload once per created review. A ref, not state: React StrictMode re-runs
  // the effect in development, and a second pass would try each slot twice.
  useEffect(() => {
    if (state.status !== "submitted" || !state.reviewId) return;
    if (files.length === 0 || uploadedFor.current === state.reviewId) return;
    uploadedFor.current = state.reviewId;

    const reviewId = state.reviewId;
    void (async () => {
      let done = 0;
      let failed = 0;
      setUpload({ phase: "uploading", done, failed });

      for (const [position, file] of files.entries()) {
        const form = new FormData();
        form.set("photo", file);
        form.set("position", String(position));

        try {
          const response = await fetch(`/api/reviews/${reviewId}/photos`, {
            method: "POST",
            body: form,
          });
          if (response.ok) done += 1;
          else failed += 1;
        } catch {
          failed += 1;
        }
        setUpload({ phase: "uploading", done, failed });
      }

      setUpload({ phase: "done", done, failed });
    })();
  }, [state, files]);

  function pickFiles(event: React.ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(event.target.files ?? []);
    setPickerError(null);

    if (picked.length === 0) {
      setFiles([]);
      return;
    }
    if (picked.length > REVIEW_PHOTO_LIMITS.count) {
      setPickerError("formPhotoLimit");
      setFiles(picked.slice(0, REVIEW_PHOTO_LIMITS.count));
      return;
    }
    for (const file of picked) {
      if (!(REVIEW_PHOTO_LIMITS.types as readonly string[]).includes(file.type)) {
        setPickerError("formPhotoType");
        setFiles([]);
        return;
      }
      if (file.size > REVIEW_PHOTO_LIMITS.bytes) {
        setPickerError("formPhotoTooLarge");
        setFiles([]);
        return;
      }
    }

    setFiles(picked);
  }

  function removeFile(index: number) {
    setFiles((current) => current.filter((_, position) => position !== index));
  }

  if (state.status === "submitted") {
    const uploadFailed = upload.phase === "done" ? upload.failed : 0;

    return (
      <div className="review-form__done" role="status">
        <p>{t("formThanks")}</p>
        {files.length > 0 ? (
          <p className="review-form__note">
            {upload.phase === "uploading"
              ? t("formPhotoUploading", { done: upload.done, total: files.length })
              : uploadFailed > 0
                ? t("formPhotoPartial", { count: uploadFailed })
                : t("formPhotosDone")}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <form
      action={action}
      className="review-form"
      onSubmit={(event) => {
        // Photos selected without the rights affirmation would upload nothing;
        // stopping here is clearer than a review that quietly lost its images.
        if (files.length > 0 && !rights) {
          event.preventDefault();
          setPickerError("formPhotoRightsRequired");
        }
      }}
    >
      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="order_id" value={orderId} />
      <input type="hidden" name="line_item_id" value={lineItemId} />

      <p className="section-copy">{t("formIntro", { title: productTitle })}</p>

      <fieldset className="review-form__stars">
        <legend className="section-label">{t("formRating")}</legend>
        {[5, 4, 3, 2, 1].map((value) => (
          <label key={value} className="review-form__star">
            {/* No `defaultChecked`: a pre-selected five lets a buyer submit a
                rating they never chose. `required` makes the browser ask for
                one, and the action refuses a missing or out-of-range rating. */}
            <input type="radio" name="rating" value={value} required />
            <span aria-hidden="true">{"★".repeat(value)}</span>
            {/* `.sr-only` does not exist in this stylesheet — `.visually-hidden`
                does. As written the radio's only text was the star glyph (which
                is aria-hidden), so the rating group had no accessible names and
                the raw label text was painted next to the stars. */}
            <span className="visually-hidden">{t("starsLabel", { rating: value })}</span>
          </label>
        ))}
      </fieldset>

      <label className="review-form__field">
        <span className="section-label">{t("formTitleLabel")}</span>
        <input type="text" name="title" maxLength={120} autoComplete="off" />
      </label>

      <label className="review-form__field">
        <span className="section-label">{t("formBodyLabel")}</span>
        <textarea name="body" required minLength={10} maxLength={2000} rows={4} />
      </label>

      <fieldset className="review-form__photos">
        <legend className="section-label">{t("formPhotosLabel")}</legend>
        <p className="review-form__note">{t("formPhotosHint")}</p>

        {/*
          * No `name`: a file input that is a successful control would be
          * serialized into the Server Action body, and this form's body must stay
          * small. The upload is the explicit fetch below, after the review id
          * exists.
          */}
        <label className="review-form__picker">
          <span className="btn btn--ghost">{t("formPhotoAdd")}</span>
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            onChange={pickFiles}
            className="visually-hidden"
          />
        </label>

        {files.length > 0 ? (
          <ul className="review-form__filelist">
            {files.map((file, index) => (
              <li key={`${file.name}-${index}`}>
                <span>{file.name}</span>
                <button
                  type="button"
                  className="review-form__remove"
                  onClick={() => removeFile(index)}
                >
                  {t("formPhotoRemove")}
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        {files.length > 0 ? (
          <label className="review-form__rights">
            <input
              type="checkbox"
              checked={rights}
              onChange={(event) => setRights(event.target.checked)}
            />
            <span>{t("formPhotoRights")}</span>
          </label>
        ) : null}

        {pickerError ? (
          <p className="review-form__error" role="alert">
            {t(pickerError)}
          </p>
        ) : null}
      </fieldset>

      {state.status === "error" ? (
        <p className="review-form__error" role="alert">
          {t(state.key)}
        </p>
      ) : null}

      <button className="btn btn--dark" type="submit" disabled={pending}>
        {pending ? t("formSubmitting") : t("formSubmit")}
      </button>

      <p className="review-form__note">{t("formModerationNote")}</p>
    </form>
  );
}
