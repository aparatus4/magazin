import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo/page-metadata";
import Image from "next/image";
import { ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { PageHero } from "@/components/ui/page-hero";
import { Link } from "@/i18n/navigation";
import { ReviewForm } from "@/components/reviews/review-form";
import { getOrder } from "@/lib/account/orders";
import { listEligibleReviews } from "@/lib/reviews/api";
import {
  fulfillmentStatusKey,
  orderStatusKey,
  orderStatusTone,
  paymentStatusKey,
} from "@/lib/auth/policy";
import { getCustomerSession } from "@/lib/auth/session";
import { formatRon } from "@/lib/currency/display";
import { resolveImageSrc } from "@/lib/medusa/mappers/product";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Account" });

  return {
    title: t("orderDetailLabel"),
    ...pageMetadata({ locale, path: "/account" }),
    robots: { index: false, follow: false },
  };
}

/**
 * Ownership is enforced twice: Medusa scopes the Store API read to the
 * authenticated customer, and `getOrder` checks `customer_id` against the
 * session. An unknown id, a malformed id, and another customer's order all
 * render the same neutral not-found page.
 */
export const instant = false;

export default async function AccountOrderPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;

  // Request-time only: this route must be able to answer a real 307 (signed
  // out) or 404 (unknown or foreign order), neither of which a prerendered
  // shell can do.
  await connection();

  const session = await getCustomerSession();

  if (!session) {
    redirect(`/${locale}/account/login`);
  }

  const order = await getOrder(session, id);
  if (!order) {
    notFound();
  }

  // The review form appears only for a delivered line item this customer may
  // still review. A failed read renders nothing: the order page is not the place
  // to report that the review service is unwell.
  const eligible = await listEligibleReviews(session);
  const reviewable = eligible.ok
    ? eligible.data.items.filter((item) => item.order_id === order.id)
    : [];
  const tReviews = await getTranslations({ locale, namespace: "ReviewsPage" });

  const t = await getTranslations({ locale, namespace: "Account" });
  const dateFormat = new Intl.DateTimeFormat(locale === "ro" ? "ro-RO" : "en-RO", {
    dateStyle: "long",
  });

  const label = (key: string, fallback: string) => (t.has(key) ? t(key) : t(fallback));

  const address = order.shippingAddress;
  const addressLines = address
    ? [
        [address.firstName, address.lastName].filter(Boolean).join(" "),
        address.address1,
        address.address2,
        [address.postalCode, address.city].filter(Boolean).join(" "),
        address.province,
        address.countryCode?.toUpperCase() ?? null,
      ].filter((line): line is string => Boolean(line && line.trim()))
    : [];

  return (
    <>
      <PageHero
        label={t("orderRef", { number: order.displayId ?? "—" })}
        title={t("orderDetailTitle")}
        intro={t("orderPlaced", {
          date: dateFormat.format(new Date(order.createdAt)),
        })}
      />

      <section className="section section--flush">
        <div className="container">
          <div className="account-statuses">
            <span className={`status-pill status-pill--${orderStatusTone(order.status)}`}>
              {label(orderStatusKey(order.status), "statusUnknown")}
            </span>
            <span className="status-pill status-pill--neutral">
              {label(paymentStatusKey(order.paymentStatus), "paymentUnknown")}
            </span>
            <span className="status-pill status-pill--neutral">
              {label(fulfillmentStatusKey(order.fulfillmentStatus), "fulfillmentUnknown")}
            </span>
          </div>

          <div className="checkout-layout">
            <div>
              <h2 className="account-section-title">{t("orderItemsTitle")}</h2>
              <ul className="cart-lines">
                {order.items.map((item) => {
                  const imageSrc = resolveImageSrc(item.thumbnail);

                  return (
                    <li key={item.id} className="cart-line">
                      <div className="cart-line__media">
                        {imageSrc ? (
                          <Image src={imageSrc} alt="" fill sizes="(max-width: 720px) 72px, 96px" />
                        ) : (
                          <span className="product-card__placeholder" aria-hidden="true">
                            forma
                          </span>
                        )}
                      </div>

                      <div className="cart-line__body">
                        {item.handle ? (
                          <Link className="cart-line__title" href={`/products/${item.handle}`}>
                            {item.title}
                          </Link>
                        ) : (
                          <span className="cart-line__title">{item.title}</span>
                        )}
                        {item.variantTitle ? (
                          <span className="cart-line__variant">{item.variantTitle}</span>
                        ) : null}
                        <span className="cart-line__price">
                          {formatRon(item.unitPrice, locale)}
                          {` × ${item.quantity}`}
                        </span>
                      </div>

                      <span className="cart-line__total">{formatRon(item.total, locale)}</span>
                    </li>
                  );
                })}
              </ul>

              {reviewable.length > 0 ? (
                <div className="review-write">
                  <h2 className="account-section-title">{tReviews("formSectionTitle")}</h2>
                  {reviewable.map((item) => (
                    <div className="review-write__item" key={item.line_item_id}>
                      {item.reviewed ? (
                        <p className="review-form__done" role="status">
                          {tReviews("formAlready", {
                            title: item.product_title ?? "—",
                          })}
                        </p>
                      ) : (
                        <ReviewForm
                          locale={locale}
                          subject={{
                            kind: "product",
                            orderId: order.id,
                            lineItemId: item.line_item_id,
                            title: item.product_title ?? "—",
                          }}
                        />
                      )}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>

            <aside className="cart-totals" aria-labelledby="order-totals-title">
              <h2 id="order-totals-title" className="spec__label">
                {t("orderTotalsTitle")}
              </h2>
              <dl className="cart-totals__rows">
                <div>
                  <dt>{t("orderSubtotal")}</dt>
                  <dd>{formatRon(order.subtotal, locale)}</dd>
                </div>
                <div>
                  <dt>{t("orderVat")}</dt>
                  <dd>{formatRon(order.taxTotal, locale)}</dd>
                </div>
                <div>
                  <dt>{t("orderShipping")}</dt>
                  <dd>{formatRon(order.shippingTotal, locale)}</dd>
                </div>
                <div className="cart-totals__total">
                  <dt>{t("orderTotal")}</dt>
                  <dd>{formatRon(order.total, locale)}</dd>
                </div>
              </dl>

              {order.email ? (
                <p className="cart-totals__note">
                  {t("orderEmail", { email: order.email })}
                </p>
              ) : null}

              {addressLines.length > 0 ? (
                <div>
                  <p className="spec__label">{t("orderShipTo")}</p>
                  <address className="account-address">
                    {addressLines.map((line) => (
                      <span key={line}>{line}</span>
                    ))}
                  </address>
                </div>
              ) : null}
            </aside>
          </div>

          <div className="account-back">
            <Link className="link-arrow" href="/account">
              {t("orderBack")}
              <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
