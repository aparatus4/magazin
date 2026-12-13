import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo/page-metadata";
import { ArrowUpRight, Lock } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageHero } from "@/components/ui/page-hero";
import { FocusOnMount } from "@/components/ui/focus-on-mount";
import { StripePayment } from "@/components/checkout/stripe-payment";
import { Link } from "@/i18n/navigation";
import { reportPageView } from "@/lib/analytics/page-view";
import { getCheckoutView } from "@/lib/checkout/get-checkout";
import {
  CHECKOUT_FOCUS_KEY,
  CHECKOUT_QUERY_KEY,
  checkoutErrorKey,
  checkoutFocusStep,
} from "@/lib/checkout/policy";
import { getStripePublishableKey } from "@/lib/env";
import { paymentsClosedToPublic, stripeModeOf } from "@/lib/payments/stripe-mode";
import { formatIndicativeEur, formatRon } from "@/lib/currency/display";
import {
  saveCheckoutAddressAction,
  selectShippingOptionAction,
} from "../actions/checkout";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Checkout" });

  return {
    title: t("label"),
    description: t("intro"),
    ...pageMetadata({ locale, path: "/checkout" }),
    robots: { index: false, follow: false },
  };
}

export default function CheckoutPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{
    checkout?: string | string[];
    focus?: string | string[];
  }>;
}) {
  return (
    <Suspense fallback={<CheckoutFallback />}>
      <CheckoutRoute params={params} searchParams={searchParams} />
    </Suspense>
  );
}

/**
 * Checkout is request-scoped (cookie cart, live totals), so it renders inside a
 * Suspense boundary while the route shell stays prerenderable.
 */
async function CheckoutRoute({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{
    checkout?: string | string[];
    focus?: string | string[];
  }>;
}) {
  const { locale } = await params;
  const query = await searchParams;
  const t = await getTranslations("Checkout");
  // The step a Server Action just unlocked, if this render came from one.
  const focusStep = checkoutFocusStep(query.focus);

  await connection();

  const view = await getCheckoutView();
  const publishableKey = getStripePublishableKey();
  // §9.6 launch gate: a test key on a production deployment must not mount a
  // payment element for a real customer. The copy already exists (`paymentPending`),
  // so this is a condition, not a new surface.
  const paymentsClosed = paymentsClosedToPublic(
    stripeModeOf(publishableKey),
    process.env.NODE_ENV === "production",
  );
  const noticeCode = query[CHECKOUT_QUERY_KEY];

  const noticeKey =
    typeof noticeCode === "string" ? checkoutErrorKey(noticeCode) : null;
  const notice = noticeKey
    ? t.has(noticeKey)
      ? t(noticeKey)
      : t("errorGeneric")
    : null;

  const indicativeEur = view
    ? formatIndicativeEur(view.summary.totals.total, locale)
    : null;

  if (view && view.summary.itemCount > 0) {
    // The bag-to-checkout step (§9.5): a count, never a total.
    await reportPageView({ name: "begin_checkout", data: { item_count: view.summary.itemCount } });
  }

  return (
    <>
      <PageHero
        label={t("label")}
        title={t.rich("title", {
          em: (chunks) => <em className="serif">{chunks}</em>,
        })}
        intro={t("intro")}
      />

      <section className="section section--flush">
        <div className="container">
          {notice ? (
            <p className="cart-notice" role="alert">
              {notice}
            </p>
          ) : null}

          {!view || view.summary.lines.length === 0 ? (
            <div className="empty-band">
              <h2>{t("emptyTitle")}</h2>
              <p>{t("emptyCopy")}</p>
              <Link className="link-arrow" href="/shop">
                {t("emptyCta")}
                <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
              </Link>
            </div>
          ) : (
            <div className="checkout-layout">
              {/* The redirect that brought us here names the step it unlocked;
                  focusing it is what makes a keyboard user hear the change. */}
              <FocusOnMount
                targetId={focusStep ? `checkout-step-${focusStep}` : null}
                clearParam={CHECKOUT_FOCUS_KEY}
              />
              <div className="checkout-steps">
                <section
                  className="checkout-step"
                  id="checkout-step-address"
                  aria-labelledby="checkout-address-title"
                >
                  <p className="section-label">{t("stepOne")}</p>
                  <h2 id="checkout-address-title" className="checkout-step__title">
                    {t("addressTitle")}
                  </h2>
                  <p className="checkout-step__copy">{t("addressCopy")}</p>

                  <form action={saveCheckoutAddressAction} className="checkout-form">
                    <input type="hidden" name="locale" value={locale} />

                    <div className="checkout-field">
                      <label htmlFor="checkout-first-name">{t("firstName")}</label>
                      <input
                        id="checkout-first-name"
                        name="firstName"
                        autoComplete="given-name"
                        required
                        maxLength={60}
                        defaultValue={view.address?.firstName ?? ""}
                      />
                    </div>

                    <div className="checkout-field">
                      <label htmlFor="checkout-last-name">{t("lastName")}</label>
                      <input
                        id="checkout-last-name"
                        name="lastName"
                        autoComplete="family-name"
                        required
                        maxLength={60}
                        defaultValue={view.address?.lastName ?? ""}
                      />
                    </div>

                    <div className="checkout-field">
                      <label htmlFor="checkout-email">{t("email")}</label>
                      <input
                        id="checkout-email"
                        name="email"
                        type="email"
                        inputMode="email"
                        autoComplete="email"
                        required
                        maxLength={254}
                        defaultValue={view.address?.email ?? ""}
                      />
                    </div>

                    <div className="checkout-field">
                      <label htmlFor="checkout-phone">{t("phone")}</label>
                      <input
                        id="checkout-phone"
                        name="phone"
                        type="tel"
                        inputMode="tel"
                        autoComplete="tel"
                        required
                        maxLength={32}
                        placeholder="+40 7xx xxx xxx"
                        defaultValue={view.address?.phone ?? ""}
                      />
                    </div>

                    <div className="checkout-field checkout-field--wide">
                      <label htmlFor="checkout-address1">{t("address1")}</label>
                      <input
                        id="checkout-address1"
                        name="address1"
                        autoComplete="address-line1"
                        required
                        minLength={4}
                        maxLength={120}
                        defaultValue={view.address?.address1 ?? ""}
                      />
                    </div>

                    <div className="checkout-field checkout-field--wide">
                      <label htmlFor="checkout-address2">{t("address2")}</label>
                      <input
                        id="checkout-address2"
                        name="address2"
                        autoComplete="address-line2"
                        maxLength={120}
                        defaultValue={view.address?.address2 ?? ""}
                      />
                    </div>

                    <div className="checkout-field">
                      <label htmlFor="checkout-city">{t("city")}</label>
                      <input
                        id="checkout-city"
                        name="city"
                        autoComplete="address-level2"
                        required
                        maxLength={80}
                        defaultValue={view.address?.city ?? ""}
                      />
                    </div>

                    <div className="checkout-field">
                      <label htmlFor="checkout-province">{t("province")}</label>
                      <input
                        id="checkout-province"
                        name="province"
                        autoComplete="address-level1"
                        maxLength={80}
                        defaultValue={view.address?.province ?? ""}
                      />
                    </div>

                    <div className="checkout-field">
                      <label htmlFor="checkout-postal-code">{t("postalCode")}</label>
                      <input
                        id="checkout-postal-code"
                        name="postalCode"
                        inputMode="numeric"
                        autoComplete="postal-code"
                        required
                        pattern="[0-9]{6}"
                        maxLength={6}
                        defaultValue={view.address?.postalCode ?? ""}
                      />
                    </div>

                    <div className="checkout-field checkout-field--wide">
                      <p className="checkout-field__static">{t("countryFixed")}</p>
                    </div>

                    <button className="btn btn--dark btn--small" type="submit">
                      {view.address ? t("updateAddress") : t("saveAddress")}
                    </button>
                  </form>
                </section>

                <section
                  className="checkout-step"
                  id="checkout-step-shipping"
                  tabIndex={-1}
                  aria-labelledby="checkout-shipping-title"
                >
                  <p className="section-label">{t("stepTwo")}</p>
                  <h2 id="checkout-shipping-title" className="checkout-step__title">
                    {t("shippingTitle")}
                  </h2>

                  {!view.address ? (
                    <p className="checkout-step__copy">{t("shippingNeedsAddress")}</p>
                  ) : view.shippingOptions.length === 0 ? (
                    <p className="cart-notice" role="status">
                      {t("noShippingOptions")}
                    </p>
                  ) : (
                    <form action={selectShippingOptionAction}>
                      <input type="hidden" name="locale" value={locale} />
                      <fieldset className="checkout-options">
                        <legend className="visually-hidden">{t("shippingTitle")}</legend>
                        {view.shippingOptions.map((option, index) => (
                          <label key={option.id} className="checkout-option">
                            {/* A single option is preselected so the submit
                                button is never inert behind a required radio
                                the customer has no reason to hunt for. */}
                            <input
                              type="radio"
                              name="optionId"
                              value={option.id}
                              defaultChecked={
                                view.selectedShippingOptionId
                                  ? option.id === view.selectedShippingOptionId
                                  : index === 0
                              }
                              required
                            />
                            <span className="checkout-option__name">{option.name}</span>
                            <span className="checkout-option__price">
                              {formatRon(option.amount, locale)}
                            </span>
                          </label>
                        ))}
                      </fieldset>
                      <button className="btn btn--light btn--small" type="submit">
                        {t("chooseShipping")}
                      </button>
                    </form>
                  )}
                </section>

                <section
                  className="checkout-step"
                  id="checkout-step-payment"
                  tabIndex={-1}
                  aria-labelledby="checkout-payment-title"
                >
                  <p className="section-label">{t("stepThree")}</p>
                  <h2 id="checkout-payment-title" className="checkout-step__title">
                    {t("paymentTitle")}
                  </h2>

                  {view.cardProviders.length > 0 ? (
                    <div className="checkout-payment">
                      <Lock size={15} strokeWidth={1.7} aria-hidden="true" />
                      <span>{t("cardLabel")}</span>
                    </div>
                  ) : null}

                  {view.cardProviders.length > 0 &&
                  publishableKey &&
                  !paymentsClosed &&
                  view.readiness.ready ? (
                    <StripePayment
                      locale={locale}
                      providerId={view.cardProviders[0].id}
                      publishableKey={publishableKey}
                      billing={
                        view.address
                          ? {
                              name: `${view.address.firstName} ${view.address.lastName}`.trim(),
                              email: view.address.email,
                              phone: view.address.phone ?? undefined,
                              address: {
                                country: "RO",
                                postal_code: view.address.postalCode,
                                state: view.address.province ?? undefined,
                                city: view.address.city,
                                line1: view.address.address1,
                                line2: view.address.address2 ?? undefined,
                              },
                            }
                          : undefined
                      }
                      labels={{
                        start: t("startPayment"),
                        starting: t("startingPayment"),
                        pay: t("payNow"),
                        paying: t("payingNow"),
                        error: t("errorPayment"),
                        secure: t("securePayment"),
                        retry: t("paymentRetry"),
                        recovery: t("paymentRecovery"),
                        recoveryCta: t("paymentRecoveryCta"),
                      }}
                    />
                  ) : (
                    <p className="checkout-step__copy">
                      {paymentsClosed
                        ? t("paymentPending")
                        : view.cardProviders.length > 0 && view.readiness.ready
                          ? t("paymentUnavailable")
                          : view.cardProviders.length > 0
                            ? t("paymentLocked")
                            : t("paymentUnavailable")}
                    </p>
                  )}
                </section>
              </div>

              <aside className="cart-totals" aria-labelledby="checkout-summary-title">
                <h2 id="checkout-summary-title" className="spec__label">
                  {t("summary")}
                </h2>
                <dl className="cart-totals__rows">
                  <div>
                    <dt>{t("items", { count: view.summary.itemCount })}</dt>
                    <dd>{formatRon(view.summary.totals.itemTotal, locale)}</dd>
                  </div>
                  <div>
                    <dt>{t("vatIncluded")}</dt>
                    <dd>{formatRon(view.summary.totals.taxTotal, locale)}</dd>
                  </div>
                  <div>
                    <dt>{t("shipping")}</dt>
                    <dd>
                      {view.summary.totals.shippingTotal > 0
                        ? formatRon(view.summary.totals.shippingTotal, locale)
                        : t("shippingPending")}
                    </dd>
                  </div>
                  <div className="cart-totals__total">
                    <dt>{t("total")}</dt>
                    <dd>{formatRon(view.summary.totals.total, locale)}</dd>
                  </div>
                </dl>

                {indicativeEur ? (
                  <p className="cart-totals__eur">
                    {t("indicativeEur", { amount: indicativeEur })}
                  </p>
                ) : null}

                <p className="cart-totals__note">{t("ronNote")}</p>

                <Link className="link-arrow" href="/cart">
                  {t("backToBag")}
                  <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
                </Link>
              </aside>
            </div>
          )}
        </div>
      </section>
    </>
  );
}

function CheckoutFallback() {
  return (
    <section className="section" aria-busy="true">
      <div className="container">
        <div className="empty-band" aria-hidden="true">
          <h2>&nbsp;</h2>
          <p>&nbsp;</p>
        </div>
      </div>
    </section>
  );
}
