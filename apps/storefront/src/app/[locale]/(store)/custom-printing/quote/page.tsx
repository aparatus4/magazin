import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { QuoteStart } from "@/components/quote/quote-start";
import { PageHero } from "@/components/ui/page-hero";
import { Link } from "@/i18n/navigation";
import { getQuoteCapabilitiesForCustomer } from "@/lib/quotes/reads";

/**
 * `/custom-printing/quote` (PLAN.md §9.7's quote-surface box).
 *
 * The page starts a quote: the studio's own menu of processes, materials and
 * finishes, the model file, and the three server calls that create it. The
 * preview is still local — nothing is uploaded until the customer submits — and
 * the copy says which parts are measured on the server and which are reviewed by
 * a person, because there is no price book configured yet (a valid file lands in
 * `review_required`, and no instant estimate is invented).
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "QuotePage" });

  return {
    title: t("label"),
    description: t("metaDescription"),
    alternates: {
      canonical: `/${locale}/custom-printing/quote`,
      languages: { ro: "/ro/custom-printing/quote", en: "/en/custom-printing/quote" },
    },
  };
}

/** Request-scoped: the menu exists only for the signed-in customer. */
export const instant = false;

export default async function QuotePage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations("QuotePage");
  const capabilities = await getQuoteCapabilitiesForCustomer();

  return (
    <>
      <PageHero
        label={t("label")}
        title={t.rich("title", {
          em: (chunks) => <em className="serif">{chunks}</em>,
        })}
        intro={t("intro")}
      />

      <section className="section section--tight">
        <div className="container">
          <div className="quote-layout">
            <div>
              {capabilities.status === "ok" ? (
                <QuoteStart
                  capabilities={capabilities.capabilities}
                  signedIn
                  locale={locale}
                  labels={{
                    optionsTitle: t("optionsTitle"),
                    process: t("process"),
                    material: t("material"),
                    finish: t("finish"),
                    quantity: t("quantity"),
                    notes: t("notes"),
                    notesPlaceholder: t("notesPlaceholder"),
                    fileTitle: t("fileTitle"),
                    intakeHint: t("intakeHint"),
                    choose: t("choose"),
                    remove: t("remove"),
                    selected: t("selected"),
                    empty: t("empty"),
                    submit: t("submit"),
                    creating: t("creating"),
                    uploading: t("uploading"),
                    finalizing: t("finalizing"),
                    signInTitle: t("signInTitle"),
                    signInBody: t("signInBody"),
                    signIn: t("signIn"),
                    errorAuth: t("errorAuth"),
                    errorRate: t("errorRate"),
                    errorUpload: t("errorUpload"),
                    errorGeneric: t("errorGeneric"),
                    errorFile: {
                      empty: t("errorFileEmpty"),
                      unsupported: t("errorFileUnsupported"),
                      not_offered: t("errorFileNotOffered"),
                      too_large: t("errorFileTooLarge"),
                    },
                    preview: {
                      title: t("previewTitle"),
                      pending: t("previewPending"),
                      parsing: t("previewParsing"),
                      triangles: t("previewTriangles"),
                      extent: t("previewExtent"),
                      unitsNote: t("previewUnits"),
                      canvasAlt: t("previewAlt"),
                      skippedTooLarge: t("previewTooLarge"),
                      skippedUnsupported: t("previewUnsupported"),
                      skippedEmpty: t("previewEmpty"),
                      failedParse: t("previewFailed"),
                      failedTimeout: t("previewTimeout"),
                      failedTooComplex: t("previewTooComplex"),
                      failedWebgl: t("previewWebgl"),
                      retry: t("retry"),
                    },
                  }}
                />
              ) : capabilities.status === "signed_out" ? (
                <div className="quote-start">
                  <p className="section-label">{t("signInTitle")}</p>
                  <p>{t("signInBody")}</p>
                  <Link
                    className="btn btn--dark btn--small"
                    href={`/account/login?next=${encodeURIComponent(`/${locale}/custom-printing/quote`)}`}
                  >
                    {t("signIn")}
                  </Link>
                </div>
              ) : (
                <p className="quote-start__empty">{t("capabilitiesUnavailable")}</p>
              )}
            </div>

            <aside className="quote-next">
              <p className="section-label">{t("nextTitle")}</p>
              <ol className="quote-next__list">
                <li>{t("next1")}</li>
                <li>{t("next2")}</li>
                <li>{t("next3")}</li>
              </ol>
              <Link className="quote-next__back" href="/custom-printing">
                {t("back")}
              </Link>
            </aside>
          </div>
        </div>
      </section>
    </>
  );
}
