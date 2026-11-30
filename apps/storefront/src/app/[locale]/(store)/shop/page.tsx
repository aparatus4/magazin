import type { Metadata } from "next";
import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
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
