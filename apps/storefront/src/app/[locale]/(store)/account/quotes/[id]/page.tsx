import type { Metadata } from "next";
import { ArrowUpRight, Lock } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { QuotePayment } from "@/components/quote/quote-payment";
import { PageHero } from "@/components/ui/page-hero";
import { Link } from "@/i18n/navigation";
import { getCustomerSession } from "@/lib/auth/session";
import { formatRon } from "@/lib/currency/display";
import { getStripePublishableKey } from "@/lib/env";
import {
  humanizeQuoteOption,
  isTerminalQuoteStatus,
  quoteAcceptanceTokens,
  quoteCustomerActions,
  quoteStateCopyKey,
  quoteStatusKey,
  quoteStatusTone,
} from "@/lib/quotes/policy";
import { getMyQuote } from "@/lib/quotes/reads";
import { acceptQuoteAction } from "@/app/[locale]/(store)/actions/quotes";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Quotes" });

  return {
    title: t("detailTitle"),
    description: t("detailIntro"),
    alternates: {
      canonical: `/${locale}/account/quotes`,
      languages: {
        ro: "/ro/account/quotes",
        en: "/en/account/quotes",
      },
    },
    robots: { index: false, follow: false },
  };
}

/**
 * One quote, for its owner.
 *
 * A missing id and another customer's id both resolve to `notFound()` — the
 * Store API answers the same coded 404 for both, and this page must not turn the
 * UI into an existence oracle either.
 *
 * The states this page is responsible for (§9.5 item 2148): a quote still being
 * analysed, one in manual review, an offer that lapsed (`expired`), an
 * acceptance the server refused because the price moved (`PRICE_DRIFT`) or the
 * offer lapsed in the last hour (`QUOTE_EXPIRED`), and a paid one that points at
 * its order.
 */
export const instant = false;

export default async function QuoteDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; id: string }>;
  searchParams: Promise<{ error?: string; accepted?: string; payment?: string }>;
}) {
  const { locale, id } = await params;
  const { error, accepted, payment } = await searchParams;
  await connection();

  const session = await getCustomerSession();
  if (!session) {
    redirect(`/${locale}/account/login?next=/${locale}/account/quotes/${id}`);
  }

  const result = await getMyQuote(id);
  if (result.status === "missing") notFound();

  const t = await getTranslations({ locale, namespace: "Quotes" });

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

  const { quote } = result;
  const actions = quoteCustomerActions(quote);
  const tokens = quoteAcceptanceTokens(quote);
  const publishableKey = getStripePublishableKey();

  const dateFormat = new Intl.DateTimeFormat(locale === "ro" ? "ro-RO" : "en-RO", {
    dateStyle: "medium",
  });

  const errorKey = typeof error === "string" && t.has(error) ? error : null;
  const price = quote.pricing ? formatRon(quote.pricing.total_minor, locale) : null;
  const unitPrice = quote.pricing ? formatRon(quote.pricing.unit_minor, locale) : null;

  return (
    <>
      <PageHero
        label={t("label")}
        title={t("detailTitle")}
        intro={t("detailIntro")}
      />

      <section className="section section--flush commission-section">
        <div className="container">
          {errorKey ? (
            <div className="cart-notice cart-notice--error" role="alert">
              {t(errorKey)}
            </div>
          ) : null}

          {accepted && quote.status !== "sent" ? (
            <div className="cart-notice" role="status">
              {t("acceptedNotice")}
            </div>
          ) : null}

          {payment === "processing" ? (
            <div className="cart-notice" role="status">
              {t("paymentProcessing")}
            </div>
          ) : null}

          <div className="quote-detail">
            <div className="quote-detail__main">
              <p className="section-label">{t("summaryLabel")}</p>
              <h2 className="quote-detail__title">
                {t("rowTitle", {
                  process: humanizeQuoteOption(quote.process_key),
                  material: humanizeQuoteOption(quote.material_key),
                })}
              </h2>

              <span className={`status-pill status-pill--${quoteStatusTone(quote.status)}`}>
                {t(quoteStatusKey(quote.status))}
              </span>

              <p className="section-copy">{t(quoteStateCopyKey(quote.status))}</p>

              <dl className="quote-detail__facts">
                <div>
                  <dt>{t("factProcess")}</dt>
                  <dd>{humanizeQuoteOption(quote.process_key)}</dd>
                </div>
                <div>
                  <dt>{t("factMaterial")}</dt>
                  <dd>{humanizeQuoteOption(quote.material_key)}</dd>
                </div>
                <div>
                  <dt>{t("factFinish")}</dt>
                  <dd>{humanizeQuoteOption(quote.finish_key)}</dd>
                </div>
                <div>
                  <dt>{t("factQuantity")}</dt>
                  <dd>{quote.quantity}</dd>
                </div>
                {quote.infill_percent !== null ? (
                  <div>
                    <dt>{t("factInfill")}</dt>
                    <dd>{`${quote.infill_percent}%`}</dd>
                  </div>
                ) : null}
                {quote.layer_height_mm !== null ? (
                  <div>
                    <dt>{t("factLayerHeight")}</dt>
                    <dd>{`${quote.layer_height_mm} mm`}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>{t("factCreated")}</dt>
                  <dd>{dateFormat.format(new Date(quote.created_at))}</dd>
                </div>
                {quote.expires_at ? (
                  <div>
                    <dt>{t("factExpires")}</dt>
                    <dd>{dateFormat.format(new Date(quote.expires_at))}</dd>
                  </div>
                ) : null}
              </dl>

              {quote.customer_notes ? (
                <div className="quote-detail__notes">
                  <p className="section-label">{t("notesLabel")}</p>
                  <p className="section-copy">{quote.customer_notes}</p>
                </div>
              ) : null}
            </div>

            <aside className="quote-detail__aside" aria-labelledby="quote-price-title">
              <h2 id="quote-price-title" className="section-label">
                {t("priceLabel")}
              </h2>

              {price ? (
                <>
                  <p className="quote-detail__price">{price}</p>
                  {unitPrice && quote.quantity > 1 ? (
                    <p className="quote-detail__note">
                      {t("pricePerUnit", { unit: unitPrice, quantity: quote.quantity })}
                    </p>
                  ) : null}
                  <p className="quote-detail__note">{t("priceNote")}</p>
                </>
              ) : (
                <p className="quote-detail__note">{t("pricePending")}</p>
              )}

              {actions.canAccept ? (
                tokens ? (
                  <form className="quote-detail__accept" action={acceptQuoteAction}>
                    <input type="hidden" name="locale" value={locale} />
                    <input type="hidden" name="quoteId" value={quote.id} />
                    <input
                      type="hidden"
                      name="aggregateVersion"
                      value={tokens.expected_aggregate_version}
                    />
                    <input
                      type="hidden"
                      name="specRevision"
                      value={tokens.accepted_spec_revision}
                    />
                    <input
                      type="hidden"
                      name="snapshotSha256"
                      value={tokens.snapshot_sha256}
                    />
                    <button className="btn btn--dark btn--small" type="submit">
                      {t("acceptCta")}
                    </button>
                    <p className="quote-detail__note">{t("acceptNote")}</p>
                  </form>
                ) : (
                  <p className="cart-notice" role="alert">
                    {t("errorStateChanged")}
                  </p>
                )
              ) : null}

              {actions.isClosed ? (
                <div className="quote-detail__closed">
                  <p className="quote-detail__note">{t("closedCopy")}</p>
                  <Link className="link-arrow" href="/custom-printing">
                    {t("closedCta")}
                    <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
                  </Link>
                </div>
              ) : null}

              {actions.isPaid ? (
                <div className="quote-detail__closed">
                  <p className="quote-detail__note">{t("paidCopy")}</p>
                  <Link className="link-arrow" href="/account/orders">
                    {t("paidCta")}
                    <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
                  </Link>
                </div>
              ) : null}
            </aside>
          </div>

          {actions.canPay ? (
            <section className="quote-detail__payment" aria-labelledby="quote-payment-title">
              <h2 id="quote-payment-title" className="section-label">
                {t("paymentLabel")}
              </h2>
              <p className="section-copy">{t("paymentCopy")}</p>

              {publishableKey ? (
                <QuotePayment
                  quoteId={quote.id}
                  locale={locale}
                  publishableKey={publishableKey}
                  defaults={{
                    firstName: session.customer.firstName ?? undefined,
                    lastName: session.customer.lastName ?? undefined,
                    email: session.customer.email,
                    phone: session.customer.phone ?? undefined,
                  }}
                  labels={{
                    formTitle: t("paymentFormTitle"),
                    formIntro: t("paymentFormIntro"),
                    firstName: t("fieldFirstName"),
                    lastName: t("fieldLastName"),
                    email: t("fieldEmail"),
                    phone: t("fieldPhone"),
                    address1: t("fieldAddress1"),
                    address2: t("fieldAddress2"),
                    city: t("fieldCity"),
                    province: t("fieldProvince"),
                    postalCode: t("fieldPostalCode"),
                    optional: t("fieldOptional"),
                    deliveryNote: t("paymentDeliveryNote"),
                    start: t("payStart"),
                    starting: t("payStarting"),
                    pay: t("paySubmit"),
                    paying: t("paySubmitting"),
                    secure: t("paySecure"),
                    retry: t("payRetry"),
                    completing: t("payCompleting"),
                    completeFailed: t("payCompleteFailed"),
                    errorAddress: t("errorAddress"),
                    errorSession: t("errorSessionExpired"),
                    errorThrottled: t("errorThrottled"),
                    errorPaymentUnavailable: t("errorPaymentUnavailable"),
                    errorGeneric: t("errorGeneric"),
                    unavailable: t("errorPaymentUnavailable"),
                  }}
                />
              ) : (
                <p className="cart-notice">{t("errorPaymentUnavailable")}</p>
              )}
            </section>
          ) : null}

          <div className="split__actions">
            <Link className="link-arrow" href="/account/quotes">
              {t("backToList")}
            </Link>
            {isTerminalQuoteStatus(quote.status) ? (
              <span className="quote-detail__note">
                <Lock size={12} strokeWidth={1.8} aria-hidden="true" /> {t("closedLabel")}
              </span>
            ) : null}
          </div>
        </div>
      </section>
    </>
  );
}
