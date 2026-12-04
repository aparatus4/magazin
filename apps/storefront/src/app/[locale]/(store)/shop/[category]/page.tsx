import type { Metadata } from "next";
import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { CategoryResults } from "@/components/shop/category-results";
import { ExploreLinks } from "@/components/site/explore-links";
import { ShopGridFallback } from "@/components/ui/fallbacks";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { PageHero } from "@/components/ui/page-hero";
import { CATEGORY_HANDLES } from "@/lib/catalog/categories";

/**
 * The ten disciplines are fixed in the seed, so every category page can ship a
 * static shell. Handles added later still render on request.
 */
export function generateStaticParams() {
  return CATEGORY_HANDLES.map((category) => ({ category }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; category: string }>;
}): Promise<Metadata> {
  const { locale, category } = await params;
  const t = await getTranslations({ locale, namespace: "Categories" });
  const known = t.has(category);
  const name = known ? t(category) : category;

  return {
    title: name,
    // An unknown handle renders an empty state rather than a hard 404 so new
    // Medusa categories stay reachable; keep those pages out of the index.
    robots: known ? undefined : { index: false, follow: true },
    alternates: {
      canonical: `/${locale}/shop/${category}`,
      languages: {
        ro: `/ro/shop/${category}`,
        en: `/en/shop/${category}`,
      },
    },
  };
}

export default async function CategoryPage({
  params,
}: {
  params: Promise<{ locale: string; category: string }>;
}) {
  const { locale, category } = await params;
  const tShop = await getTranslations("Shop");
  const tCategories = await getTranslations("Categories");
  const tNav = await getTranslations("Nav");
  const tCommon = await getTranslations("Common");
  const tExplore = await getTranslations("Explore");
  const name = tCategories.has(category) ? tCategories(category) : category;

  return (
    <>
      <div className="container">
        <Breadcrumbs
          locale={locale}
          label={tCommon("breadcrumb")}
          items={[
            { name: tNav("home"), href: "/" },
            { name: tNav("shop"), href: "/shop" },
            { name, href: `/shop/${category}` },
          ]}
        />
      </div>

      <PageHero label={tShop("label")} title={name} intro={tShop("copy")} />

      <section className="section section--flush">
        <div className="container">
          <Suspense key={category} fallback={<ShopGridFallback />}>
            <CategoryResults locale={locale} handle={category} />
          </Suspense>
        </div>
      </section>

      <ExploreLinks
        label={tExplore("linksLabel")}
        links={[
          { href: "/projects", label: tExplore("projects") },
          { href: "/materials", label: tExplore("materials") },
          { href: "/custom-printing/quote", label: tExplore("customPrinting") },
        ]}
      />
    </>
  );
}
