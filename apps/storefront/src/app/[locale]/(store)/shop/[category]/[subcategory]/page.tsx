import type { Metadata } from "next";
import { notFound, unstable_rethrow } from "next/navigation";
import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { reportPageView } from "@/lib/analytics/page-view";
import { ProductCard } from "@/components/product/product-card";
import { ShopGridFallback } from "@/components/ui/fallbacks";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { PageHero } from "@/components/ui/page-hero";
import { Link } from "@/i18n/navigation";
import { isEligibleLeafCategory } from "@/lib/catalog/leaf-categories";
import { mapStoreProducts, type CatalogProduct } from "@/lib/medusa/mappers/product";
import {
  getCategoryProductCounts,
  getRomaniaRegion,
  getSubcategory,
  listProducts,
} from "@/lib/medusa/queries/catalog";

/**
 * Leaf category page: `/shop/[category]/[subcategory]`.
 *
 * A leaf only exists when it belongs to the parent in the URL, has at least
 * MIN_LEAF_PRODUCTS real products, and carries its own copy. Everything else is
 * a not-found: thin or mismatched URLs must not become indexable duplicates of
 * the parent discipline page (PLAN.md §4.2 and §9.5).
 */

type SubcategoryParams = {
  locale: string;
  category: string;
  subcategory: string;
};

async function resolveEligibleLeaf(category: string, subcategory: string) {
  const [resolved, counts] = await Promise.all([
    getSubcategory(category, subcategory),
    getCategoryProductCounts(),
  ]);

  if (!resolved) return null;
  if (!isEligibleLeafCategory(resolved.leaf, counts[resolved.leaf.id] ?? 0)) {
    return null;
  }

  return resolved;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<SubcategoryParams>;
}): Promise<Metadata> {
  const { locale, category, subcategory } = await params;

  try {
    const resolved = await resolveEligibleLeaf(category, subcategory);

    // A suppressed leaf must never be indexed: it either does not belong to the
    // parent in the URL, has too little assortment, or has no copy of its own.
    if (!resolved) {
      return { robots: { index: false, follow: false } };
    }

    return {
      title: resolved.leaf.name,
      description: resolved.leaf.description?.trim() || undefined,
      alternates: {
        canonical: `/${locale}/shop/${category}/${subcategory}`,
        languages: {
          ro: `/ro/shop/${category}/${subcategory}`,
          en: `/en/shop/${category}/${subcategory}`,
        },
      },
    };
  } catch (error) {
    unstable_rethrow(error);
    return { robots: { index: false, follow: false } };
  }
}

export default function SubcategoryPage({
  params,
}: {
  params: Promise<SubcategoryParams>;
}) {
  return (
    <Suspense fallback={<ShopGridFallback />}>
      <SubcategoryRoute params={params} />
    </Suspense>
  );
}

/**
 * The handle is not known at build time, so the params promise is awaited inside
 * the Suspense boundary and the route keeps a static shell.
 */
async function SubcategoryRoute({
  params,
}: {
  params: Promise<SubcategoryParams>;
}) {
  const { locale, category, subcategory } = await params;
  const t = await getTranslations("Shop");
  const tCategories = await getTranslations("Categories");
  const tNav = await getTranslations("Nav");
  const tCommon = await getTranslations("Common");

  const resolved = await resolveEligibleLeaf(category, subcategory);
  if (!resolved) notFound();

  const parentName = tCategories.has(resolved.parent.handle)
    ? tCategories(resolved.parent.handle)
    : resolved.parent.name;

  let products: CatalogProduct[] = [];
  let failed = false;

  try {
    const region = await getRomaniaRegion();
    if (!region) throw new Error("Romania region was not found.");

    const response = await listProducts({
      regionId: region.id,
      categoryId: resolved.leaf.id,
      limit: 48,
    });
    products = mapStoreProducts(response.products);
  } catch (cause) {
    unstable_rethrow(cause);
    console.error("[storefront] Failed to load the subcategory.", cause);
    failed = true;
  }

  if (products.length > 0) {
    await reportPageView({
      name: "view_item_list",
      data: {
        list_type: "subcategory",
        list_handle: resolved.leaf.handle,
        item_count: products.length,
      },
    });
  }

  return (
    <>
      <div className="container">
        <Breadcrumbs
          locale={locale}
          label={tCommon("breadcrumb")}
          items={[
            { name: tNav("home"), href: "/" },
            { name: tNav("shop"), href: "/shop" },
            { name: parentName, href: `/shop/${category}` },
            { name: resolved.leaf.name, href: `/shop/${category}/${subcategory}` },
          ]}
        />
      </div>

      <PageHero
        label={parentName}
        title={resolved.leaf.name}
        intro={resolved.leaf.description?.trim() || undefined}
      />

      <section className="section section--flush">
        <div className="container">
          <Link
            className="link-arrow"
            href={`/shop/${resolved.parent.handle}`}
            style={{ marginBottom: 22 }}
          >
            {t("backToCategory", { category: parentName })}
          </Link>

          {failed ? (
            <div className="empty-band">
              <p>{t("error")}</p>
            </div>
          ) : (
            <>
              <p className="shop-results" style={{ marginBottom: 18 }}>
                {t("results", { count: products.length })}
              </p>
              <div className="shop-grid">
                {products.map((product) => (
                  <ProductCard key={product.id} product={product} locale={locale} headingLevel={2} />
                ))}
              </div>
            </>
          )}
        </div>
      </section>
    </>
  );
}
