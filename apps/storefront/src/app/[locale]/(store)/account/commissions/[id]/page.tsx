import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { CommissionCheckout } from "@/components/portrait/commission-checkout";
import { TrackEvent } from "@/components/analytics/track-event";
import { CommissionSummary } from "@/components/portrait/commission-summary";
import { CommissionTimeline } from "@/components/portrait/commission-timeline";
import { PhotoUploader } from "@/components/portrait/photo-uploader";
import { ProofActions } from "@/components/portrait/proof-actions";
import { ProofViewer } from "@/components/portrait/proof-viewer";
import { PageHero } from "@/components/ui/page-hero";
import { getCustomerSession } from "@/lib/auth/session";
import { getStripePublishableKey } from "@/lib/env";
import { formatRon } from "@/lib/currency/display";
import {
  commissionCustomerActions,
  commissionStatusKey,
  proofPreviewPath,
} from "@/lib/commissions/policy";
import { getMyCommission } from "@/lib/commissions/reads";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Commissions" });

  return {
    title: t("detailTitle"),
    description: t("detailIntro"),
    alternates: {
      canonical: `/${locale}/account/commissions`,
      languages: {
        ro: "/ro/account/commissions",
        en: "/en/account/commissions",
      },
    },
    robots: { index: false, follow: false },
  };
}

/**
 * One commission, for its owner.
 *
 * A missing id and another customer's id both resolve to `notFound()` — the
 * Store API answers the same 404 for both, and this page must not turn the UI
 * into an existence oracle either.
 */
export const instant = false;

export default async function CommissionDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; id: string }>;
  searchParams: Promise<{ payment?: string }>;
}) {
  const { locale, id } = await params;
  const { payment } = await searchParams;
  await connection();

  const session = await getCustomerSession();
  if (!session) {
    redirect(
      `/${locale}/account/login?next=/${locale}/account/commissions/${id}`,
    );
  }

  const result = await getMyCommission(id);
  if (result.status === "missing") notFound();

  const t = await getTranslations({ locale, namespace: "Commissions" });
  // The uploader's own copy lives with the start form: one set of strings for
  // both places a photograph can be added.
  const tc = await getTranslations({ locale, namespace: "CommissionForm" });

  if (result.status === "unavailable") {
    return (
      <>
        <PageHero
          label={t("label")}
          title={t("detailUnavailableTitle")}
          intro={t("detailUnavailableCopy")}
        />
        <section className="section section--flush commission-section">
          <div className="container">
            <div className="empty-band">
              <h3>{t("detailUnavailableBandTitle")}</h3>
              <p>{t("detailUnavailableBandCopy")}</p>
            </div>
          </div>
        </section>
      </>
    );
  }

  const { commission } = result;
  const actions = commissionCustomerActions(commission);
  const publishableKey = getStripePublishableKey();

  const errors = {
    errorGeneric: t("errorGeneric"),
    errorSessionExpired: t("errorSessionExpired"),
    errorInvalidInput: t("errorInvalidInput"),
    errorThrottled: t("errorThrottled"),
    errorRateLimited: t("errorThrottled"),
    errorStaleProof: t("errorStaleProof"),
    errorStaleState: t("errorStaleState"),
    errorNotPayable: t("errorNotPayable"),
    errorNoBalanceDue: t("errorNoBalanceDue"),
    errorCancellationUndecided: t("errorCancellationUndecided"),
    errorNotFound: t("errorNotFound"),
    errorMessageRequired: t("errorMessageRequired"),
    errorUploadUnavailable: t("errorUploadUnavailable"),
    errorUploadClosed: t("errorUploadClosed"),
    errorUploadTooLarge: t("errorUploadTooLarge"),
    errorUploadType: t("errorUploadType"),
  };

  const depositAmount = commission.pricing
    ? formatRon(commission.pricing.deposit_minor, locale)
    : null;
  const balanceAmount = commission.pricing
    ? formatRon(commission.pricing.balance_minor, locale)
    : null;

  const checkoutLabels = {
    start: t("payStart"),
    starting: t("payStarting"),
    pay: t("paySubmit"),
    paying: t("paySubmitting"),
    secure: t("paySecure"),
    error: t("payError"),
    retry: t("payRetry"),
  };

  return (
    <>
      <PageHero
        label={t("label")}
        title={t(commissionStatusKey(commission.status))}
        intro={t("detailIntro")}
      />

      <section className="section section--flush commission-section">
        <div className="container commission-page">
          {payment === "processing" ? (
            <p className="cart-notice" role="status">
              {t("paymentProcessing")}
            </p>
          ) : null}

          <CommissionSummary commission={commission} locale={locale} />

          {actions.canPayDeposit && depositAmount ? (
            <section className="commission-payment" aria-labelledby="commission-payment-title">
              <p className="section-label">{t("paymentLabel")}</p>
              <h2 id="commission-payment-title" className="commission-payment__title">
                {t("depositTitle", { amount: depositAmount })}
              </h2>
              <p className="section-copy">{t("depositCopy")}</p>
              {publishableKey ? (
                <CommissionCheckout
                  commissionId={commission.id}
                  purpose="deposit"
                  amountLabel={depositAmount}
                  locale={locale}
                  publishableKey={publishableKey}
                  labels={checkoutLabels}
                />
              ) : (
                <p className="cart-notice">{t("paymentUnavailable")}</p>
              )}
            </section>
          ) : null}

          {actions.canPayBalance && balanceAmount ? (
            <section className="commission-payment" aria-labelledby="commission-balance-title">
              <p className="section-label">{t("paymentLabel")}</p>
              <h2 id="commission-balance-title" className="commission-payment__title">
                {t("balanceTitle", { amount: balanceAmount })}
              </h2>
              <p className="section-copy">{t("balanceCopy")}</p>
              {publishableKey ? (
                <CommissionCheckout
                  commissionId={commission.id}
                  purpose="balance"
                  amountLabel={balanceAmount}
                  locale={locale}
                  publishableKey={publishableKey}
                  labels={checkoutLabels}
                />
              ) : (
                <p className="cart-notice">{t("paymentUnavailable")}</p>
              )}
            </section>
          ) : null}

          <ProofViewer
            commission={commission}
            locale={locale}
            previewUrl={proofPreviewPath(commission)}
          />

          {/* The funnel's proof step (§9.6 item 2341). A client boundary because
              the view happens in the browser; it sends the revision only, and
              only if this visitor consented. */}
          {proofPreviewPath(commission) ? (
            <TrackEvent
              name="portrait_proof_view"
              data={{ proof_revision: commission.proof_revision }}
            />
          ) : null}

          {actions.canUploadPhotos ? (
            <section
              className="commission-upload"
              aria-labelledby="commission-upload-title"
            >
              <PhotoUploader
                commissionId={commission.id}
                labels={{
                  title: tc("uploaderDetailTitle"),
                  copy: tc("uploaderDetailCopy"),
                  choose: tc("uploaderChoose"),
                  hint: tc("uploaderHint", { min: 3, max: 5 }),
                  upload: tc("uploaderUpload"),
                  uploading: tc("uploaderUploading"),
                  finalizing: tc("uploaderFinalizing"),
                  done: tc("uploaderDone"),
                  retry: tc("uploaderRetry"),
                  remove: tc("uploaderRemove"),
                  empty: tc("uploaderEmpty"),
                  minimum: tc("uploaderMinimum", { count: 3 }),
                  marketingLabel: tc("uploaderMarketingLabel"),
                  marketingCopy: tc("uploaderMarketingCopy"),
                  errors,
                  fallback: t("errorGeneric"),
                }}
              />
            </section>
          ) : null}

          {actions.canApproveProof ? (
            <ProofActions
              commissionId={commission.id}
              expectedAggregateVersion={commission.aggregate_version}
              proofRevision={commission.proof_revision}
              locale={locale}
              labels={{
                title: t("proofActionsLabel"),
                approveTitle: t("approveTitle"),
                approveCopy: t("approveCopy"),
                approve: t("approveCta"),
                approving: t("approving"),
                changesTitle: t("changesTitle"),
                changesCopy: t("changesCopy"),
                messageLabel: t("changesMessageLabel"),
                messagePlaceholder: t("changesMessagePlaceholder"),
                requestChanges: t("requestChangesCta"),
                sending: t("sendingChanges"),
                approved: t("proofApproved"),
                changesSent: t("proofChangesSent"),
                errors,
                fallback: t("errorGeneric"),
              }}
            />
          ) : null}

          <section className="commission-timeline-section" aria-labelledby="commission-timeline-title">
            <p className="section-label">{t("timelineLabel")}</p>
            <h2 id="commission-timeline-title" className="commission-summary__title">
              {t("timelineTitle")}
            </h2>
            <CommissionTimeline events={commission.events} locale={locale} />
          </section>
        </div>
      </section>
    </>
  );
}
