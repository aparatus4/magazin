"use client";

import { useState } from "react";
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
 * The photo picker is part of the same form submission — one action writes the
 * review and then uploads each photo to Medusa before it returns. That is not an
 * accident: an action's response re-renders the page, so a photo upload started
 * after the response would race the "already reviewed" state and never run. The
 * picker keeps its list in React state so a bad file is refused before anything
 * is sent, and the server validates the list again.
 */

const INITIAL: ReviewActionState = { status: "idle" };

/**
 * Which bought object the review is about.
 *
 * A union, not three optional props, so a form cannot be rendered naming both a
 * commission and an order line: the server's own strict union would refuse that
 * body, and the component should not be able to build it.
 */
export type ReviewFormSubject =
  | { kind: "product"; orderId: string; lineItemId: string; title: string }
  | { kind: "commission"; commissionId: string };

export function ReviewForm({
  locale,
  subject,
}: {
  locale: string;
  subject: ReviewFormSubject;
}) {
  const t = useTranslations("ReviewsPage");
  const [state, action, pending] = useActionState(submitReviewAction, INITIAL);

  const [files, setFiles] = useState<File[]>([]);
  const [rights, setRights] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);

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
    const failed = state.photos?.failed ?? 0;

    return (
      <div className="review-form__done" role="status">
        <p>{t("formThanks")}</p>
        {state.photos ? (
          <p className="review-form__note">
            {failed > 0 ? t("formPhotoPartial", { count: failed }) : t("formPhotosDone")}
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
      {subject.kind === "product" ? (
        <>
          <input type="hidden" name="order_id" value={subject.orderId} />
          <input type="hidden" name="line_item_id" value={subject.lineItemId} />
        </>
      ) : (
        <input type="hidden" name="commission_id" value={subject.commissionId} />
      )}

      <p className="section-copy">
        {subject.kind === "product"
          ? t("formIntro", { title: subject.title })
          : t("formIntroCommission")}
      </p>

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

        <label className="review-form__picker">
          <span className="btn btn--ghost">{t("formPhotoAdd")}</span>
          <input
            type="file"
            name="photos"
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
