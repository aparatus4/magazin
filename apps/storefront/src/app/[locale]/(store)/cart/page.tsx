import type { Metadata } from "next";
import Image from "next/image";
import { ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageHero } from "@/components/ui/page-hero";
import { Link } from "@/i18n/navigation";
import { getCart } from "@/lib/cart/get-cart";
import { MAX_LINE_QUANTITY, cartErrorKey } from "@/lib/cart/policy";
import { formatIndicativeEur, formatRon } from "@/lib/currency/display";
import { resolveImageSrc } from "@/lib/medusa/mappers/product";
import { updateCartLineAction } from "../actions/cart";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Cart" });

  return {
    title: t("label"),
    description: t("intro"),
    alternates: {
      canonical: `/${locale}/cart`,
      languages: { ro: "/ro/cart", en: "/en/cart" },
    },
    robots: { index: false, follow: true },
  };
}

export default function CartPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ cart?: string | string[] }>;
}) {
  return (
    <Suspense fallback={<CartFallback />}>
      <CartRoute params={params} searchParams={searchParams} />
    </Suspense>
  );
}

/**
 * The cart is request-scoped (cookie + Medusa totals), so it renders inside a
 * Suspense boundary and the route shell stays prerenderable.
 */
async function CartRoute({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ cart?: string | string[] }>;
}) {
  const { locale } = await params;
  const { cart: errorCode } = await searchParams;
  const t = await getTranslations("Cart");

  await connection();

  const cart = await getCart();
  const indicativeEur = cart
    ? formatIndicativeEur(cart.summary.totals.total, locale)
    : null;
  const noticeCode = typeof errorCode === "string" ? errorCode : null;
  const noticeKey = noticeCode ? cartErrorKey(noticeCode) : null;
  const notice = noticeKey
    ? t.has(noticeKey)
      ? t(noticeKey)
      : t("errorGeneric")
    : null;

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

          {!cart || cart.summary.lines.length === 0 ? (
            <div className="empty-band">
              <h2>{t("emptyTitle")}</h2>
              <p>{t("emptyCopy")}</p>
              <Link className="link-arrow" href="/shop">
                {t("cta")}
                <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
              </Link>
            </div>
          ) : (
            <div className="cart-layout">
              <div>
                <p className="section-label">
                  {t("itemCount", { count: cart.summary.itemCount })}
                </p>
                <ul className="cart-lines">
                  {cart.summary.lines.map((line) => {
                    const imageSrc = resolveImageSrc(line.thumbnail);

                    return (
                      <li key={line.id} className="cart-line">
                        <div className="cart-line__media">
                          {imageSrc ? (
                            <Image
                              src={imageSrc}
                              alt=""
                              fill
                              sizes="(max-width: 720px) 72px, 96px"
                            />
                          ) : (
                            <span
                              className="product-card__placeholder"
                              aria-hidden="true"
                            >
                              forma
                            </span>
                          )}
                        </div>

                        <div className="cart-line__body">
                          {line.handle ? (
                            <Link
                              className="cart-line__title"
                              href={`/products/${line.handle}`}
                            >
                              {line.title}
                            </Link>
                          ) : (
                            <span className="cart-line__title">{line.title}</span>
                          )}
                          {line.variantTitle ? (
                            <span className="cart-line__variant">
                              {line.variantTitle}
                            </span>
                          ) : null}
                          <span className="cart-line__price">
                            {formatRon(line.unitPrice, locale)}
                            {` / ${t("each")}`}
                          </span>

                          <div className="cart-line__actions">
                            <form
                              action={updateCartLineAction}
                              className="qty-control"
                            >
                              <input type="hidden" name="locale" value={locale} />
                              <input type="hidden" name="lineItemId" value={line.id} />
                              <button
                                className="qty-control__button"
                                type="submit"
                                name="intent"
                                value="decrease"
                                aria-label={t("decrease")}
                              >
                                −
                              </button>
                              <span
                                className="qty-control__value"
                                aria-live="polite"
                              >
                                {line.quantity}
                              </span>
                              <button
                                className="qty-control__button"
                                type="submit"
                                name="intent"
                                value="increase"
                                aria-label={t("increase")}
                                disabled={line.quantity >= MAX_LINE_QUANTITY}
                              >
                                +
                              </button>
                            </form>

                            <form action={updateCartLineAction}>
                              <input type="hidden" name="locale" value={locale} />
                              <input type="hidden" name="lineItemId" value={line.id} />
                              <button
                                className="cart-line__remove"
                                type="submit"
                                name="intent"
                                value="remove"
                              >
                                {t("remove")}
                              </button>
                            </form>
                          </div>
                        </div>

                        <span className="cart-line__total">
                          {formatRon(line.lineTotal, locale)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>

              <aside className="cart-totals" aria-labelledby="cart-totals-title">
                <h2 id="cart-totals-title" className="spec__label">
                  {t("summary")}
                </h2>
                <dl className="cart-totals__rows">
                  <div>
                    <dt>{t("subtotal")}</dt>
                    <dd>{formatRon(cart.summary.totals.itemTotal, locale)}</dd>
                  </div>
                  <div>
                    <dt>{t("vatIncluded")}</dt>
                    <dd>{formatRon(cart.summary.totals.taxTotal, locale)}</dd>
                  </div>
                  <div>
                    <dt>{t("shipping")}</dt>
                    <dd>{t("shippingNote")}</dd>
                  </div>
                  <div className="cart-totals__total">
                    <dt>{t("total")}</dt>
                    <dd>{formatRon(cart.summary.totals.total, locale)}</dd>
                  </div>
                </dl>

                {indicativeEur ? (
                  <p className="cart-totals__eur">
                    {t("indicativeEur", { amount: indicativeEur })}
                  </p>
                ) : null}

                <p className="cart-totals__note">{t("checkoutNote")}</p>

                <Link className="btn btn--dark btn--small" href="/checkout">
                  {t("checkout")}
                </Link>

                <Link className="link-arrow" href="/shop">
                  {t("cta")}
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

function CartFallback() {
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
