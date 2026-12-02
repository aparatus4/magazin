import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { CommissionForm } from "@/components/portrait/commission-form";
import { PageHero } from "@/components/ui/page-hero";
import { getCustomerSession } from "@/lib/auth/session";
import { getTurnstileSiteKey } from "@/lib/env";
import {
  COMMISSION_OPTIONS,
  MAX_SOURCE_PHOTOS,
  MIN_SOURCE_PHOTOS,
} from "@/lib/commissions/policy";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "CommissionForm" });

  return {
    title: t("metaTitle"),
    description: t("metaDescription"),
    alternates: {
      canonical: `/${locale}/portrait-studio/start`,
      languages: {
        ro: "/ro/portrait-studio/start",
        en: "/en/portrait-studio/start",
      },
    },
    // A brief is private and account-bound: no crawler needs it.
    robots: { index: false, follow: true },
  };
}

/**
 * The start of a brief. Signed-in only: §9.6 requires an authenticated customer
 * before a brief or an upload, and a guest path would need a separate expiring
 * capability contract that does not exist.
 */
export const instant = false;

export default async function PortraitStartPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  await connection();

  const session = await getCustomerSession();
  if (!session) {
    redirect(`/${locale}/account/login?next=/${locale}/portrait-studio/start`);
  }

  const t = await getTranslations({ locale, namespace: "CommissionForm" });

  const options = Object.fromEntries(
    Object.entries(COMMISSION_OPTIONS).map(([group, values]) => [
      group,
      Object.fromEntries(values.map((value) => [value, t(`option_${group}_${value}`)])),
    ]),
  );

  const errors = {
    errorGeneric: t("errorGeneric"),
    errorSessionExpired: t("errorSessionExpired"),
    errorInvalidInput: t("errorInvalidInput"),
    errorThrottled: t("errorThrottled"),
    errorRateLimited: t("errorThrottled"),
    errorUploadType: t("errorUploadType"),
    errorUploadTooLarge: t("errorUploadTooLarge"),
    errorUploadEmpty: t("errorUploadEmpty"),
    errorUploadFilename: t("errorUploadFilename"),
    errorUploadCount: t("errorUploadCount"),
    errorUploadUnavailable: t("errorUploadUnavailable"),
    errorUploadClosed: t("errorUploadClosed"),
    errorUploadFailed: t("errorUploadFailed"),
    errorStaleProof: t("errorStaleProof"),
    errorStaleState: t("errorStaleState"),
    errorNotPayable: t("errorNotPayable"),
    errorNoBalanceDue: t("errorNoBalanceDue"),
    errorCancellationUndecided: t("errorCancellationUndecided"),
    errorNotFound: t("errorNotFound"),
    errorMessageRequired: t("errorMessageRequired"),
  };

  return (
    <>
      <PageHero label={t("label")} title={t("title")} intro={t("intro")} />

      <section className="section section--flush commission-section">
        <div className="container commission-page">
          <CommissionForm
            locale={locale}
            turnstileSiteKey={getTurnstileSiteKey()}
            options={options}
            labels={{
              stepOne: t("stepOne"),
              stepTwo: t("stepTwo"),
              subject: t("subject"),
              style: t("style"),
              size: t("size"),
              finish: t("finish"),
              plinth: t("plinth"),
              giftNote: t("giftNote"),
              giftNotePlaceholder: t("giftNotePlaceholder"),
              deadline: t("deadline"),
              deadlineHint: t("deadlineHint"),
              consentLabel: t("consentLabel"),
              consentCopy: t("consentCopy"),
              submit: t("submit"),
              submitting: t("submitting"),
              skipUploads: t("skipUploads"),
              continueToCommission: t("continueToCommission"),
              createdTitle: t("createdTitle"),
              createdCopy: t("createdCopy"),
              challengeNote: t("challengeNote"),
              errors,
              fallback: t("errorGeneric"),
              uploader: {
                title: t("uploaderTitle"),
                copy: t("uploaderCopy"),
                choose: t("uploaderChoose"),
                hint: t("uploaderHint", {
                  min: MIN_SOURCE_PHOTOS,
                  max: MAX_SOURCE_PHOTOS,
                }),
                upload: t("uploaderUpload"),
                uploading: t("uploaderUploading"),
                finalizing: t("uploaderFinalizing"),
                done: t("uploaderDone"),
                retry: t("uploaderRetry"),
                remove: t("uploaderRemove"),
                empty: t("uploaderEmpty"),
                minimum: t("uploaderMinimum", { count: MIN_SOURCE_PHOTOS }),
                marketingLabel: t("uploaderMarketingLabel"),
                marketingCopy: t("uploaderMarketingCopy"),
                errors,
                fallback: t("errorGeneric"),
              },
            }}
          />
        </div>
      </section>
    </>
  );
}
