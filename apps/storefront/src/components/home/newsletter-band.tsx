"use client";

import { ArrowRight, Check, Mail } from "lucide-react";
import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { useTranslations } from "next-intl";
import {
  subscribeAction,
  type NewsletterActionState,
} from "@/app/[locale]/(store)/actions/newsletter";
import { NEWSLETTER_EMAIL_MAX_LENGTH } from "@/lib/newsletter/policy";

/**
 * The 3D Print Studio letter band (PLAN.md §4.4 row 9).
 *
 * `enabled` comes from the server: without a Resend audience the band renders
 * its copy-only state and no input, so an address is never collected into
 * nothing. A subscribed address is only reported after the provider accepts it.
 */

const INITIAL_STATE: NewsletterActionState = { status: "idle" };

export function NewsletterBand({ enabled }: { enabled: boolean }) {
  const t = useTranslations("Home.Newsletter");
  const [state, formAction] = useActionState(subscribeAction, INITIAL_STATE);

  const error =
    state.status === "error" ? (t(`errors.${state.key}`) as string) : null;

  return (
    <section className="newsletter" aria-labelledby="newsletter-title">
      <div className="container">
        <div className="newsletter__panel grain">
          <div className="newsletter__copy">
            <span className="newsletter__icon" aria-hidden="true">
              <Mail size={17} strokeWidth={1.5} />
            </span>
            <p className="section-label">{t("label")}</p>
            <h2 className="newsletter__title" id="newsletter-title">
              {t.rich("title", {
                em: (chunks) => <em className="serif">{chunks}</em>,
              })}
            </h2>
            <p className="newsletter__blurb">{t("copy")}</p>
          </div>

          <div className="newsletter__form-wrap">
            {!enabled ? (
              <p className="newsletter__closed">{t("closed")}</p>
            ) : state.status === "ok" ? (
              <div className="newsletter__done" role="status">
                <span className="newsletter__done-mark" aria-hidden="true">
                  <Check size={17} strokeWidth={1.8} />
                </span>
                <div>
                  <strong>{t("doneTitle")}</strong>
                  <p>{t("doneCopy")}</p>
                </div>
              </div>
            ) : (
              <form action={formAction} className="newsletter__form">
                <label className="newsletter__field">
                  <span className="visually-hidden">{t("emailLabel")}</span>
                  <input
                    type="email"
                    name="email"
                    required
                    maxLength={NEWSLETTER_EMAIL_MAX_LENGTH}
                    autoComplete="email"
                    inputMode="email"
                    placeholder={t("placeholder")}
                    aria-describedby="newsletter-fine"
                  />
                </label>

                <div className="newsletter__trap" aria-hidden="true">
                  <label>
                    {t("trapLabel")}
                    <input type="text" name="company" tabIndex={-1} autoComplete="off" />
                  </label>
                </div>

                <SubmitButton />
              </form>
            )}

            {error ? (
              <p className="newsletter__error" role="alert">
                {error}
              </p>
            ) : null}

            <p className="newsletter__fine" id="newsletter-fine">
              {enabled ? t("fine") : t("closedFine")}
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

function SubmitButton() {
  const t = useTranslations("Home.Newsletter");
  const { pending } = useFormStatus();

  return (
    <button
      type="submit"
      className="newsletter__submit"
      aria-label={pending ? t("submitting") : t("submit")}
      disabled={pending}
    >
      <ArrowRight size={18} strokeWidth={1.7} aria-hidden="true" />
    </button>
  );
}
