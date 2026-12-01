import type { Metadata } from "next";
import { Suspense } from "react";
import { ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import { ShopResults } from "@/components/shop/shop-results";
import {
  ShopSearchForm,
  ShopSearchFormShell,
} from "@/components/shop/shop-search-form";
import { ShopGridFallback } from "@/components/ui/fallbacks";
import { PageHero } from "@/components/ui/page-hero";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Shop" });

  return {
    title: t("label"),
    description: t("metaDescription"),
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
  searchParams: Promise<{ q?: string | string[] }>;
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

          <Suspense fallback={<ShopSearchFormShell locale={locale} />}>
            <ShopSearchForm locale={locale} />
          </Suspense>

          <Suspense fallback={<ShopGridFallback />}>
            <ShopResults locale={locale} searchParams={searchParams} />
          </Suspense>
        </div>
      </section>
    </>
  );
}
