import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { ProductCard } from "@/components/product/product-card";
import {
  mapStoreProducts,
  type CatalogProduct,
} from "@/lib/medusa/mappers/product";
import { getRomaniaRegion, listProducts } from "@/lib/medusa/queries/catalog";

function firstValue(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return (raw ?? "").trim().slice(0, 80);
}

export async function ShopResults({
  locale,
  searchParams,
}: {
  locale: string;
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const t = await getTranslations("Shop");

  await connection();

  const { q } = await searchParams;
  const query = firstValue(q);

  let products: CatalogProduct[] = [];
  let failed = false;

  try {
    const region = await getRomaniaRegion();
    if (!region) throw new Error("Romania region was not found.");

    const response = await listProducts({
      regionId: region.id,
      query: query || undefined,
      limit: 48,
    });
    products = mapStoreProducts(response.products);
  } catch (cause) {
    console.error("[storefront] Failed to load the shop.", cause);
    failed = true;
  }

  if (failed) {
    return (
      <div className="empty-band">
        <p>{t("error")}</p>
      </div>
    );
  }

  if (!products.length) {
    return (
      <div className="empty-band">
        <p>{t("empty")}</p>
      </div>
    );
  }

  return (
    <>
      <p className="shop-results" style={{ marginBottom: 18 }}>
        {t("results", { count: products.length })}
      </p>
      <div className="shop-grid">
        {products.map((product) => (
          <ProductCard key={product.id} product={product} locale={locale} />
        ))}
      </div>
    </>
  );
}
