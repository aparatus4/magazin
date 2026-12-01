import type { Metadata } from "next";
import { Suspense } from "react";
import { ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import { ShopResults } from "@/components/shop/shop-results";
import { ShopBrowseFallback } from "@/components/ui/fallbacks";
import { PageHero } from "@/components/ui/page-hero";
import {
  parseShopQuery,
  shopQueryIsIndexable,
  type ShopSearchParams,
} from "@/lib/catalog/shop-query";

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<ShopSearchParams>;
}): Promise<Metadata> {
  const { locale } = await params;
  const query = parseShopQuery(await searchParams);
  const t = await getTranslations({ locale, namespace: "Shop" });

  return {
    title: query.q ? t("searchTitle", { query: query.q }) : t("label"),
    description: t("metaDescription"),
    // Search and filter URLs are thin duplicates of /shop (PLAN.md §4.6).
    // Sorting and paging keep the same canonical page.
    robots: shopQueryIsIndexable(query)
      ? undefined
      : { index: false, follow: true },
    alternates: {
      canonical: `/${locale}/shop`,
      languages: { ro: "/ro/shop", en: "/en/shop" },
    },
  };
}

export default async function ShopPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<ShopSearchParams>;
}) {
  const { locale } = await params;
  const t = await getTranslations("Shop");
  const tCollections = await getTranslations("Collections");

  return (
    <>
      <PageHero
        label={t("label")}
        title={t.rich("title", {
          em: (chunks) => <em className="serif">{chunks}</em>,
        })}
        intro={t("copy")}
      />

      <section className="section section--flush">
        <div className="container">
          <Link
            className="link-arrow"
            href="/collections"
            style={{ marginBottom: 22 }}
          >
            {tCollections("browse")}
            <ArrowUpRight size={13} strokeWidth={1.7} />
          </Link>

          <Suspense fallback={<ShopBrowseFallback />}>
            <ShopResults locale={locale} searchParams={searchParams} />
          </Suspense>
        </div>
      </section>
    </>
  );
}
