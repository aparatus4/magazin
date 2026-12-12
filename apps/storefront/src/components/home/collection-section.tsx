import { connection } from "next/server";
import { getTranslations } from "next-intl/server";

import { formatRon } from "@/lib/currency/display";
import {
  mapStoreProducts,
  resolveImageSrc,
  resolveLeadTimeLabel,
  type CatalogProduct,
} from "@/lib/medusa/mappers/product";
import { getRomaniaRegion, listProducts } from "@/lib/medusa/queries/catalog";

import { CollectionBand, type CollectionItem } from "./collection-band";

const AVAILABILITY_ORDER: Record<CatalogProduct["availability"], number> = {
  ready: 0,
  made_to_order: 1,
  custom: 2,
};

/** A full edit of the studio's objects, in the concept's collection band. */
export async function CollectionSection({ locale }: { locale: string }) {
  const tCategories = await getTranslations("Categories");

  await connection();

  let products: CatalogProduct[] = [];
  let failed = false;

  try {
    const region = await getRomaniaRegion();
    if (!region) throw new Error("Romania region was not found.");
    const response = await listProducts({ regionId: region.id, limit: 14 });
    products = mapStoreProducts(response.products).sort(
      (a, b) => AVAILABILITY_ORDER[a.availability] - AVAILABILITY_ORDER[b.availability],
    );
  } catch (cause) {
    console.error("[storefront] Failed to load the collection band.", cause);
    failed = true;
  }

  const categoryLabel = (handle: string | null, fallback: string | null) => {
    if (handle && tCategories.has(handle)) return tCategories(handle);
    return fallback ?? "";
  };

  const items: CollectionItem[] = products.map((product) => ({
    id: product.id,
    handle: product.handle,
    title: product.title,
    subtitle: product.subtitle,
    price: product.priceMinor === null ? null : formatRon(product.priceMinor, locale),
    priceVaries: product.priceVaries,
    availability: product.availability,
    image: resolveImageSrc(product.thumbnail),
    imageAlt: product.imageAlt,
    categoryHandle: product.categoryHandle,
    categoryName: categoryLabel(product.categoryHandle, product.categoryName),
    leadTime: resolveLeadTimeLabel(product, locale),
    isProvisional: product.isProvisional,
  }));

  // Chips in the order the disciplines appear in the catalogue read.
  const categories: { handle: string; name: string }[] = [];
  for (const item of items) {
    if (!item.categoryHandle) continue;
    if (categories.some((entry) => entry.handle === item.categoryHandle)) continue;
    categories.push({ handle: item.categoryHandle, name: item.categoryName });
  }

  if (failed || !items.length) {
    const t = await getTranslations("Home.Collection");
    return (
      <section className="section collection" id="collection">
        <div className="container">
          <div className="empty-band">
            <p>{t(failed ? "error" : "empty")}</p>
          </div>
        </div>
      </section>
    );
  }

  return <CollectionBand items={items} categories={categories} />;
}
