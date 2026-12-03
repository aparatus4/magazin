"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { submitReviewAction, type ReviewActionState } from "@/app/[locale]/(store)/actions/reviews";

/**
 * The review form on a delivered order line (§9.8 item 6).
 *
 * A client component only for the interaction; the mutation is a Server Action
 * that re-reads the customer from the session and re-checks the line item against
 * the order. The star row is a radio group rather than a hover widget so it works
 * with a keyboard and a screen reader without a second component.
 */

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

  if (state.status === "submitted") {
    return (
      <p className="review-form__done" role="status">
        {t("formThanks")}
      </p>
    );
  }

  return (
    <form action={action} className="review-form">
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
