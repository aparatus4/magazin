import { ArrowUpRight } from "lucide-react";
import Image from "next/image";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import { formatRon } from "@/lib/currency/display";
import {
  resolveImageSrc,
  resolveLeadTimeLabel,
  type CatalogProduct,
} from "@/lib/medusa/mappers/product";

export async function ProductCard({
  product,
  locale,
  headingLevel = 3,
}: {
  product: CatalogProduct;
  locale: string;
  /**
   * A card directly under the page's `<h1>` is a section, so it needs an `h2`;
   * inside a home band that already has an `h2`, `h3` is correct. Axe's
   * `heading-order` rule catches the skip, which is why the level is a prop
   * rather than a constant.
   */
  headingLevel?: 2 | 3;
}) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  const t = await getTranslations("Product");
  const tAvailability = await getTranslations("Availability");
  const tCategories = await getTranslations("Categories");

  const price = formatRon(product.priceMinor, locale);
  const imageSrc = resolveImageSrc(product.thumbnail);
  const leadTime = resolveLeadTimeLabel(product, locale);
  const categoryName =
    product.categoryHandle && tCategories.has(product.categoryHandle)
      ? tCategories(product.categoryHandle)
      : product.categoryName;
  const alt = product.imageAlt ?? t("imageAlt", { title: product.title });
  const href = `/products/${product.handle}`;

  return (
    <article className="product-card">
      <div className="product-card__media">
        <Link href={href} aria-label={t("view")}>
          {imageSrc ? (
            <Image
              src={imageSrc}
              alt={alt}
              fill
              sizes="(max-width: 560px) 100vw, (max-width: 820px) 50vw, (max-width: 1180px) 33vw, 25vw"
            />
          ) : (
            <span className="product-card__placeholder" aria-hidden="true">
              forma
            </span>
          )}
        </Link>
        <div className="product-card__topline">
          <span className={`product-card__type product-card__type--${product.availability}`}>
            {tAvailability(product.availability)}
          </span>
        </div>
      </div>

      <div className="product-card__info">
        <div className="product-card__meta">
          <span>{categoryName}</span>
          {product.isProvisional ? <span>{t("provisional")}</span> : null}
        </div>
        <Heading className="product-card__title">
          <Link href={href}>{product.title}</Link>
        </Heading>
        {product.subtitle ? (
          <p className="product-card__blurb">{product.subtitle}</p>
        ) : null}
        <div className="product-card__foot">
          <span className="product-card__availability">
            {leadTime ?? tAvailability(product.availability)}
          </span>
          <span className="product-card__price">
            {price ? (
              <>
                {product.priceVaries ? <em>{t("from")}</em> : null}
                {price}
              </>
            ) : (
              t("priceOnRequest")
            )}
          </span>
        </div>
      </div>
    </article>
  );
}

export async function ProductCardLink({ product }: { product: CatalogProduct }) {
  const t = await getTranslations("Product");

  return (
    <Link className="link-arrow" href={`/products/${product.handle}`}>
      {t("view")}
      <ArrowUpRight size={13} strokeWidth={1.7} />
    </Link>
  );
}
