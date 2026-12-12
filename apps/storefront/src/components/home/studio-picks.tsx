import { ArrowUpRight } from "lucide-react";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { ProductCard } from "@/components/product/product-card";
import { Link } from "@/i18n/navigation";
import {
  mapStoreProducts,
  type CatalogProduct,
} from "@/lib/medusa/mappers/product";
import { getRomaniaRegion, listProducts } from "@/lib/medusa/queries/catalog";

const AVAILABILITY_ORDER: Record<CatalogProduct["availability"], number> = {
  ready: 0,
  made_to_order: 1,
  custom: 2,
};

export async function StudioPicks({ locale }: { locale: string }) {
  const t = await getTranslations("Home.Picks");

  // Catalogue reads are request-time data; without this the prerender would
  // start a fetch and abort it when the static shell is complete.
  await connection();

  let products: CatalogProduct[] = [];
  let failed = false;

  try {
    const region = await getRomaniaRegion();
    if (!region) throw new Error("Romania region was not found.");

    const response = await listProducts({ regionId: region.id, limit: 8 });
    products = mapStoreProducts(response.products).sort(
      (a, b) => AVAILABILITY_ORDER[a.availability] - AVAILABILITY_ORDER[b.availability],
    );
  } catch (cause) {
    console.error("[storefront] Failed to load the home selection.", cause);
    failed = true;
  }

  return (
    <section className="section" aria-labelledby="picks-title">
      <div className="container">
        <div className="section-intro">
          <div>
            <p className="section-label">{t("label")}</p>
            <h2 className="section-title" id="picks-title">
              {t.rich("title", {
                em: (chunks) => <em className="serif">{chunks}</em>,
              })}
            </h2>
          </div>
          <div className="section-intro__aside">
            <p className="section-copy">{t("copy")}</p>
            <Link className="link-arrow section-intro__link" href="/shop">
              {t("cta")}
              <ArrowUpRight size={13} strokeWidth={1.7} />
            </Link>
          </div>
        </div>

        {failed ? (
          <div className="empty-band">
            <p>{t("error")}</p>
          </div>
        ) : products.length ? (
          <div className="product-grid product-grid--picks">
            {products.map((product) => (
              <ProductCard key={product.id} product={product} locale={locale} />
            ))}
          </div>
        ) : (
          <div className="empty-band">
            <p>{t("empty")}</p>
          </div>
        )}
      </div>
    </section>
  );
}
