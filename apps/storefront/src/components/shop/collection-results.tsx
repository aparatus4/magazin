import { notFound, unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { reportPageView } from "@/lib/analytics/page-view";
import { ProductCard } from "@/components/product/product-card";
import { mapStoreProducts, type CatalogProduct } from "@/lib/medusa/mappers/product";
import {
  getCollectionByHandle,
  getRomaniaRegion,
  listProducts,
} from "@/lib/medusa/queries/catalog";

/**
 * Products of one collection. The collection itself is resolved by handle from
 * the Store API, so an unknown handle is a real 404 rather than an empty page
 * that search engines would index.
 */
export async function CollectionResults({
  locale,
  handle,
}: {
  locale: string;
  handle: string;
}) {
  const t = await getTranslations("Collections");

  await connection();

  let products: CatalogProduct[] = [];

  try {
    const [region, collection] = await Promise.all([
      getRomaniaRegion(),
      getCollectionByHandle(handle),
    ]);

    if (!region) throw new Error("Romania region was not found.");
    if (!collection) notFound();

    const response = await listProducts({
      regionId: region.id,
      collectionId: collection.id,
      limit: 48,
    });
    products = mapStoreProducts(response.products);
  } catch (cause) {
    unstable_rethrow(cause);
    console.error("[storefront] Failed to load the collection.", cause);

    return (
      <div className="empty-band">
        <p>{t("error")}</p>
      </div>
    );
  }

  if (!products.length) {
    return (
      <div className="empty-band">
        <p>{t("emptyProducts")}</p>
      </div>
    );
  }

  if (products.length > 0) {
    await reportPageView({
      name: "view_item_list",
      data: { list_type: "collection", list_handle: handle, item_count: products.length },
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
