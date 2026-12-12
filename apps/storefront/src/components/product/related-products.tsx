import { ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { ProductCard } from "@/components/product/product-card";
import { Link } from "@/i18n/navigation";
import type { CatalogProduct } from "@/lib/medusa/mappers/product";
import { listRelatedProducts } from "@/lib/medusa/queries/related";

/**
 * "More objects from the shop" — the related band on a product page (§9.8
 * item 8). It renders only when at least two peers exist: one lonely card in a
 * four-column grid reads as a layout bug, and an empty band reads as a promise
 * the catalogue cannot keep.
 *
 * A failed read is silent by design — the product page must still render if
 * Medusa's related read fails — but the error is logged so the failure is not
 * invisible to the operator.
 */
export async function RelatedProducts({
  product,
  locale,
}: {
  product: CatalogProduct;
  locale: string;
}) {
  const t = await getTranslations("Explore");

  let related: CatalogProduct[] = [];

  try {
    related = await listRelatedProducts({ handle: product.handle });
  } catch (cause) {
    console.error("[storefront] Failed to load related products.", cause);
    return null;
  }

  if (related.length < 2) return null;

  return (
    <section className="section" aria-labelledby="related-products-title">
      <div className="container">
        <div className="section-intro">
          <div>
            <p className="section-label">{t("relatedLabel")}</p>
            <h2 className="section-title" id="related-products-title">
              {t("relatedTitle")}
            </h2>
          </div>
          <div className="section-intro__aside">
            <Link className="link-arrow section-intro__link" href="/shop">
              {t("shop")}
              <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
            </Link>
          </div>
        </div>

        <div className="product-grid">
          {related.map((candidate) => (
            <ProductCard
              key={candidate.id}
              product={candidate}
              locale={locale}
            />
          ))}
        </div>
      </div>
    </section>
  );
}
