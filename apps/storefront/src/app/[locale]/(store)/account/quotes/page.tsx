import type { Metadata } from "next";
import { ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { PageHero } from "@/components/ui/page-hero";
import { Link } from "@/i18n/navigation";
import { getCustomerSession } from "@/lib/auth/session";
import { formatRon } from "@/lib/currency/display";
import {
  humanizeQuoteOption,
  quoteStatusKey,
  quoteStatusTone,
} from "@/lib/quotes/policy";
import { listMyQuotes } from "@/lib/quotes/reads";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Quotes" });

  return {
    title: t("listTitle"),
    description: t("listIntro"),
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

/** Private and request-scoped: the list is one customer's own quotes. */
export const instant = false;

export default async function AccountQuotesPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  await connection();

  const session = await getCustomerSession();
  if (!session) {
    redirect(`/${locale}/account/login?next=/${locale}/account/quotes`);
  }

  const t = await getTranslations({ locale, namespace: "Quotes" });
  const list = await listMyQuotes();

  const dateFormat = new Intl.DateTimeFormat(locale === "ro" ? "ro-RO" : "en-RO", {
    dateStyle: "medium",
  });

  return (
    <>
      <PageHero label={t("label")} title={t("listTitle")} intro={t("listIntro")} />

      <section className="section section--flush commission-section">
        <div className="container">
          {list.status === "unavailable" ? (
            <div className="empty-band">
              <h3>{t("listUnavailableTitle")}</h3>
              <p>{t("listUnavailableCopy")}</p>
            </div>
          ) : list.quotes.length === 0 ? (
            <div className="empty-band">
              <h3>{t("listEmptyTitle")}</h3>
              <p>{t("listEmptyCopy")}</p>
              <Link className="link-arrow" href="/custom-printing">
                {t("listEmptyCta")}
                <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
              </Link>
            </div>
          ) : (
            <ul className="commission-list">
              {list.quotes.map((quote) => (
                <li key={quote.id}>
                  <Link className="commission-row" href={`/account/quotes/${quote.id}`}>
                    <span className="commission-row__main">
                      <span className="commission-row__title">
                        {t("rowTitle", {
                          process: humanizeQuoteOption(quote.process_key),
                          material: humanizeQuoteOption(quote.material_key),
                        })}
                      </span>
                      <span className="commission-row__meta">
                        {dateFormat.format(new Date(quote.created_at))}
                        {` · ${t("rowQuantity", { quantity: quote.quantity })}`}
                        {quote.expires_at
                          ? ` · ${t("rowExpires", { date: dateFormat.format(new Date(quote.expires_at)) })}`
                          : ""}
                      </span>
                    </span>

                    <span className={`status-pill status-pill--${quoteStatusTone(quote.status)}`}>
                      {t(quoteStatusKey(quote.status))}
                    </span>

                    <span className="commission-row__price">
                      {quote.pricing
                        ? (formatRon(quote.pricing.total_minor, locale) ?? t("rowNoPrice"))
                        : t("rowNoPrice")}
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

          <div className="split__actions">
            <Link className="btn btn--dark btn--small" href="/custom-printing">
              {t("listStartCta")}
            </Link>
            <Link className="link-arrow" href="/account">
              {t("backToAccount")}
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
