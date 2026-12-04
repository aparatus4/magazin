import type { Metadata } from "next";
import { ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { PageHero } from "@/components/ui/page-hero";
import { Link } from "@/i18n/navigation";
import { listOrders } from "@/lib/account/orders";
import { getCustomerSession } from "@/lib/auth/session";
import { orderStatusKey, orderStatusTone } from "@/lib/auth/policy";
import { formatRon } from "@/lib/currency/display";
import { signOutAction } from "../actions/account";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Account" });

  return {
    title: t("label"),
    description: t("intro"),
    alternates: {
      canonical: `/${locale}/account`,
      languages: { ro: "/ro/account", en: "/en/account" },
    },
    robots: { index: false, follow: false },
  };
}

/**
 * Private, request-scoped page: it reads the session cookie and the customer's
 * own orders from the Store API. There is no static shell worth prerendering,
 * so the segment opts out of instant-navigation validation (D-22).
 */
export const instant = false;

export default async function AccountPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;

  // Prerendering stops here: the session read must not be baked into a static
  // shell, or a signed-out visitor would receive that shell instead of a
  // redirect, and a mismatched cart/session could see another render's output.
  await connection();

  const session = await getCustomerSession();

  if (!session) {
    redirect(`/${locale}/account/login`);
  }

  const t = await getTranslations({ locale, namespace: "Account" });
  const { customer } = session;
  const orders = await listOrders(session);

  const name =
    [customer.firstName, customer.lastName].filter(Boolean).join(" ") || customer.email;
  const dateFormat = new Intl.DateTimeFormat(locale === "ro" ? "ro-RO" : "en-RO", {
    dateStyle: "medium",
  });

  const statusLabel = (status: string | null) => {
    const key = orderStatusKey(status);
    return t.has(key) ? t(key) : t("statusUnknown");
  };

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
          <div className="account-layout">
            <aside className="account-card" aria-labelledby="account-profile-title">
              <p className="section-label">{t("profileLabel")}</p>
              <h2 id="account-profile-title" className="account-card__name">
                {name}
              </h2>

              <dl className="account-card__rows">
                <div>
                  <dt>{t("email")}</dt>
                  <dd>{customer.email}</dd>
                </div>
                {customer.phone ? (
                  <div>
                    <dt>{t("phone")}</dt>
                    <dd>{customer.phone}</dd>
                  </div>
                ) : null}
              </dl>

              <form action={signOutAction}>
                <input type="hidden" name="locale" value={locale} />
                <button className="btn btn--light btn--small" type="submit">
                  {t("signOut")}
                </button>
              </form>

              <Link className="link-arrow account-card__commissions" href="/account/commissions">
                {t("commissionsLink")}
                <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
              </Link>

              <Link className="link-arrow account-card__commissions" href="/account/quotes">
                {t("quotesLink")}
                <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
              </Link>
            </aside>

            <div className="account-orders" aria-labelledby="account-orders-title">
              <h2 id="account-orders-title" className="account-section-title">
                {t("ordersTitle")}
              </h2>

              {orders.length === 0 ? (
                <div className="empty-band">
                  <h3>{t("ordersEmptyTitle")}</h3>
                  <p>{t("ordersEmptyCopy")}</p>
                  <Link className="link-arrow" href="/shop">
                    {t("ordersCta")}
                    <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
                  </Link>
                </div>
              ) : (
                <ul className="order-list">
                  {orders.map((order) => (
                    <li key={order.id}>
                      <Link className="order-row" href={`/account/orders/${order.id}`}>
                        <span className="order-row__ref">
                          {t("orderRef", { number: order.displayId ?? "—" })}
                        </span>
                        <span className="order-row__date">
                          {dateFormat.format(new Date(order.createdAt))}
                        </span>
                        <span
                          className={`status-pill status-pill--${orderStatusTone(order.status)}`}
                        >
                          {statusLabel(order.status)}
                        </span>
                        <span className="order-row__total">
                          {formatRon(order.total, locale)}
                        </span>
                        <ArrowUpRight
                          className="order-row__arrow"
                          size={15}
                          strokeWidth={1.7}
                          aria-hidden="true"
                        />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
