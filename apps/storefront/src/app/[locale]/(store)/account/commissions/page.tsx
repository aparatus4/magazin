import type { Metadata } from "next";
import { ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { PageHero } from "@/components/ui/page-hero";
import { getCustomerSession } from "@/lib/auth/session";
import { formatRon } from "@/lib/currency/display";
import {
  commissionStatusKey,
  commissionStatusTone,
} from "@/lib/commissions/policy";
import { listMyCommissions } from "@/lib/commissions/reads";
import { Link } from "@/i18n/navigation";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Commissions" });

  return {
    title: t("listTitle"),
    description: t("listIntro"),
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

/** Private and request-scoped: the list is one customer's own commissions. */
export const instant = false;

export default async function AccountCommissionsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  await connection();

  const session = await getCustomerSession();
  if (!session) {
    redirect(`/${locale}/account/login?next=/${locale}/account/commissions`);
  }

  const t = await getTranslations({ locale, namespace: "Commissions" });
  const list = await listMyCommissions();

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
          ) : list.commissions.length === 0 ? (
            <div className="empty-band">
              <h3>{t("listEmptyTitle")}</h3>
              <p>{t("listEmptyCopy")}</p>
              <Link className="link-arrow" href="/portrait-studio/start">
                {t("listEmptyCta")}
                <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
              </Link>
            </div>
          ) : (
            <ul className="commission-list">
              {list.commissions.map((commission) => (
                <li key={commission.id}>
                  <Link
                    className="commission-row"
                    href={`/account/commissions/${commission.id}`}
                  >
                    <span className="commission-row__main">
                      <span className="commission-row__title">
                        {t("rowTitle", { size: commission.size_key })}
                      </span>
                      <span className="commission-row__meta">
                        {dateFormat.format(new Date(commission.created_at))}
                        {commission.proof_revision > 0
                          ? ` · ${t("rowRevision", { revision: commission.proof_revision })}`
                          : ""}
                      </span>
                    </span>

                    <span
                      className={`status-pill status-pill--${commissionStatusTone(commission.status)}`}
                    >
                      {t(commissionStatusKey(commission.status))}
                    </span>

                    <span className="commission-row__price">
                      {commission.pricing
                        ? formatRon(commission.pricing.total_minor, locale)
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
            <Link className="btn btn--dark btn--small" href="/portrait-studio/start">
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
