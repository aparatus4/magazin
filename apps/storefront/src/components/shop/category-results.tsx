import type { HttpTypes } from "@medusajs/types";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { reportPageView } from "@/lib/analytics/page-view";
import { ProductCard } from "@/components/product/product-card";
import {
  mapStoreProducts,
  type CatalogProduct,
} from "@/lib/medusa/mappers/product";
import {
  getCategoryByHandle,
  getRomaniaRegion,
  listProducts,
} from "@/lib/medusa/queries/catalog";

export async function CategoryResults({
  locale,
  handle,
}: {
  locale: string;
  handle: string;
}) {
  const t = await getTranslations("Shop");

  await connection();

  let category: HttpTypes.StoreProductCategory | null = null;
  let products: CatalogProduct[] = [];
  let failed = false;

  try {
    const [region, foundCategory] = await Promise.all([
      getRomaniaRegion(),
      getCategoryByHandle(handle),
    ]);

    if (!region) throw new Error("Romania region was not found.");
    category = foundCategory;

    if (category) {
      const response = await listProducts({
        regionId: region.id,
        categoryId: category.id,
        limit: 48,
      });
      products = mapStoreProducts(response.products);
    }
  } catch (cause) {
    console.error("[storefront] Failed to load the category.", cause);
    failed = true;
  }

  if (failed) {
    return (
      <div className="empty-band">
        <p>{t("error")}</p>
      </div>
    );
  }

  if (!category || !products.length) {
    return (
      <div className="empty-band">
        <p>{t("empty")}</p>
      </div>
    );
  }

  if (products.length > 0) {
    await reportPageView({
      name: "view_item_list",
      data: { list_type: "category", list_handle: handle, item_count: products.length },
    });
  }

  return (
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
  );
}
