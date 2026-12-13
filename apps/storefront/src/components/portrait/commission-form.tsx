"use client";

import { useEffect, useState } from "react";
import { useActionState } from "react";
import { useRouter } from "next/navigation";
import {
  createBriefAction,
  type BriefActionState,
} from "@/app/[locale]/(store)/actions/commissions";
import { trackEvent } from "@/lib/analytics/client";
import { COMMISSION_OPTIONS, MIN_SOURCE_PHOTOS } from "@/lib/commissions/policy";
import { PhotoUploader, type PhotoUploaderLabels } from "./photo-uploader";
import { TurnstileField } from "./turnstile-field";

/**
 * The brief: one screen of choices, then the photographs.
 *
 * Two steps because the second one needs something the first one creates — an
 * upload intent needs a commission to belong to, and a commission cannot exist
 * without the accepted consent block. Keeping them in one component means the
 * customer never loses the id in a redirect, and a failed upload leaves them on
 * the same commission instead of minting a second brief.
 */

export interface CommissionFormLabels {
  stepOne: string;
  stepTwo: string;
  subject: string;
  style: string;
  size: string;
  finish: string;
  plinth: string;
  giftNote: string;
  giftNotePlaceholder: string;
  deadline: string;
  deadlineHint: string;
  consentLabel: string;
  consentCopy: string;
  submit: string;
  submitting: string;
  errors: Record<string, string>;
  fallback: string;
  skipUploads: string;
  continueToCommission: string;
  createdTitle: string;
  createdCopy: string;
  uploader: PhotoUploaderLabels;
  /** Shown under the challenge widget when it fails to load. */
  challengeNote: string;
}

export interface CommissionFormProps {
  locale: string;
  labels: CommissionFormLabels;
  options: Record<string, Record<string, string>>;
  /** Null when the challenge is not configured: no widget, no token submitted. */
  turnstileSiteKey?: string | null;
}

const IDLE: BriefActionState = { status: "idle" };

export function CommissionForm({
  locale,
  labels,
  options,
  turnstileSiteKey = null,
}: CommissionFormProps) {
  const router = useRouter();
  const [state, submit, pending] = useActionState(createBriefAction, IDLE);
  const [uploaded, setUploaded] = useState(0);

  // The first step of the portrait funnel (§9.6 item 2341): the brief was
  // accepted. It fires from the browser, so it only happens when the visitor
  // consented; the option keys are the public vocabulary, never the gift note.
  useEffect(() => {
    if (state.status !== "created") return;
    trackEvent("portrait_start", {
      subject_type: state.brief.subject_type,
      style_key: state.brief.style_key,
      size_key: state.brief.size_key,
      finish_key: state.brief.finish_key,
      ...(state.brief.plinth_key ? { plinth_key: state.brief.plinth_key } : {}),
    });
  }, [state]);

  // Derived, not mirrored into state: the created brief's id *is* the action's
  // result, and an effect that copied it would render the form once more before
  // the upload step appeared.
  const commissionId = state.status === "created" ? state.id : null;

  const errorMessage =
    state.status === "error" ? (labels.errors[state.key] ?? labels.fallback) : null;

  const optionLabel = (group: string, value: string) =>
    options[group]?.[value] ?? value;

  if (commissionId) {
    const destination = `/${locale}/account/commissions/${commissionId}`;

    return (
      <div className="commission-form commission-form--step-two">
        <div className="commission-form__step">
          <span className="commission-form__step-index">02</span>
          <span>{labels.stepTwo}</span>
        </div>

        <h2 className="commission-form__title">{labels.createdTitle}</h2>
        <p className="commission-form__copy">{labels.createdCopy}</p>

        <PhotoUploader
          commissionId={commissionId}
          labels={labels.uploader}
          onUploaded={setUploaded}
        />

        <div className="commission-form__actions">
          <button
            className="btn btn--dark btn--small"
            type="button"
            onClick={() => router.push(destination)}
          >
            {labels.continueToCommission}
          </button>
          <button
            className="link-arrow"
            type="button"
            onClick={() => router.push(destination)}
          >
            {labels.skipUploads}
          </button>
        </div>

        <p className="commission-form__note">
          {uploaded > 0
            ? labels.uploader.minimum.replace("{count}", String(uploaded))
            : labels.uploader.minimum.replace("{count}", String(MIN_SOURCE_PHOTOS))}
        </p>
      </div>
    );
  }

  return (
    <form className="commission-form" action={submit}>
      <input type="hidden" name="locale" value={locale} />

      <div className="commission-form__step">
        <span className="commission-form__step-index">01</span>
        <span>{labels.stepOne}</span>
      </div>

      <div className="commission-form__grid">
        <label className="field" htmlFor="brief-subject">
          <span>{labels.subject}</span>
          <select id="brief-subject" name="subject" defaultValue={COMMISSION_OPTIONS.subject[0]}>
            {COMMISSION_OPTIONS.subject.map((value) => (
              <option key={value} value={value}>
                {optionLabel("subject", value)}
              </option>
            ))}
          </select>
        </label>

        <label className="field" htmlFor="brief-style">
          <span>{labels.style}</span>
          <select id="brief-style" name="style" defaultValue={COMMISSION_OPTIONS.style[0]}>
            {COMMISSION_OPTIONS.style.map((value) => (
              <option key={value} value={value}>
                {optionLabel("style", value)}
              </option>
            ))}
          </select>
        </label>

        <label className="field" htmlFor="brief-size">
          <span>{labels.size}</span>
          <select id="brief-size" name="size" defaultValue={COMMISSION_OPTIONS.size[1]}>
            {COMMISSION_OPTIONS.size.map((value) => (
              <option key={value} value={value}>
                {optionLabel("size", value)}
              </option>
            ))}
          </select>
        </label>

        <label className="field" htmlFor="brief-finish">
          <span>{labels.finish}</span>
          <select id="brief-finish" name="finish" defaultValue={COMMISSION_OPTIONS.finish[0]}>
            {COMMISSION_OPTIONS.finish.map((value) => (
              <option key={value} value={value}>
                {optionLabel("finish", value)}
              </option>
            ))}
          </select>
        </label>

        <label className="field" htmlFor="brief-plinth">
          <span>{labels.plinth}</span>
          <select id="brief-plinth" name="plinth" defaultValue={COMMISSION_OPTIONS.plinth[0]}>
            {COMMISSION_OPTIONS.plinth.map((value) => (
              <option key={value} value={value}>
                {optionLabel("plinth", value)}
              </option>
            ))}
          </select>
        </label>

        <label className="field" htmlFor="brief-deadline">
          <span>{labels.deadline}</span>
          <input id="brief-deadline" name="deadline" type="date" />
          <small>{labels.deadlineHint}</small>
        </label>
      </div>

      <label className="field" htmlFor="brief-gift-note">
        <span>{labels.giftNote}</span>
        <textarea
          id="brief-gift-note"
          name="giftNote"
          rows={3}
          maxLength={500}
          placeholder={labels.giftNotePlaceholder}
        />
      </label>

      <div className="commission-form__consent">
        <label className="checkbox" htmlFor="brief-consent">
          <input id="brief-consent" name="consent" type="checkbox" required />
          <span>{labels.consentLabel}</span>
        </label>
        <p className="commission-form__consent-copy">{labels.consentCopy}</p>
      </div>

      <TurnstileField siteKey={turnstileSiteKey ?? ""} label={labels.challengeNote} />

      {errorMessage ? (
        <p className="commission-form__error" role="alert">
          {errorMessage}
        </p>
      ) : null}

      <button className="btn btn--dark" type="submit" disabled={pending}>
        {pending ? labels.submitting : labels.submit}
      </button>
    </form>
  );
}
