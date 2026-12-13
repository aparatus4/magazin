import { ArrowUpRight } from "lucide-react";
import Image from "next/image";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { AddToCartForm } from "@/components/cart/add-to-cart-form";
import { RelatedProducts } from "@/components/product/related-products";
import { FinishViewer } from "@/components/product/finish-viewer";
import { ExploreLinks } from "@/components/site/explore-links";
import { reportPageView } from "@/lib/analytics/page-view";
import { materialAnchor } from "@/lib/catalog/related";
import { buildVariantOptions } from "@/lib/catalog/variant-options";
import { JsonLd } from "@/components/seo/json-ld";
import { RatingStars } from "@/components/reviews/rating-stars";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { Link } from "@/i18n/navigation";
import { getSiteUrl } from "@/lib/env";
import { productJsonLd } from "@/lib/seo/json-ld";
import {
  formatDimensions,
  formatIndicativeEur,
  formatRon,
  formatWeight,
} from "@/lib/currency/display";
import {
  mapStoreProduct,
  resolveImageSrc,
  resolveLeadTimeLabel,
  type CatalogProduct,
} from "@/lib/medusa/mappers/product";
import { getPurchaseChatLinks } from "@/lib/purchase-chat";
import {
  getProductByHandle,
  getRomaniaRegion,
} from "@/lib/medusa/queries/catalog";
import { getRatingSummaryForProduct } from "@/lib/medusa/queries/reviews";
import { resolveFinishMaterials } from "@/lib/visual/finish-materials";

export async function ProductDetail({
  locale,
  handle,
}: {
  locale: string;
  handle: string;
}) {
  const t = await getTranslations("ProductPage");
  const tProduct = await getTranslations("Product");
  const tCart = await getTranslations("Cart");
  const tAvailability = await getTranslations("Availability");
  const tCommon = await getTranslations("Common");
  const tCategories = await getTranslations("Categories");
  const tNav = await getTranslations("Nav");
  const tExplore = await getTranslations("Explore");

  await connection();

  let product: CatalogProduct | null = null;
  let failed = false;

  try {
    const region = await getRomaniaRegion();
    if (!region) throw new Error("Romania region was not found.");

    const storeProduct = await getProductByHandle(handle, region.id);
    product = storeProduct ? mapStoreProduct(storeProduct) : null;
  } catch (cause) {
    console.error("[storefront] Failed to load the product.", cause);
    failed = true;
  }

  if (failed) {
    return (
      <section className="section">
        <div className="container page-hero__inner">
          <h1 className="page-hero__title">{tCommon("error")}</h1>
          <Link className="btn btn--light" href="/shop" style={{ marginTop: 28 }}>
            {t("back")}
          </Link>
        </div>
      </section>
    );
  }

  if (!product) {
    return (
      <section className="section">
        <div className="container page-hero__inner">
          <p className="section-label">404</p>
          <h1 className="page-hero__title">{t("notFoundTitle")}</h1>
          <p className="page-hero__intro">{t("notFoundCopy")}</p>
          <Link className="btn btn--light" href="/shop" style={{ marginTop: 28 }}>
            {t("back")}
          </Link>
        </div>
      </section>
    );
  }

  const price = formatRon(product.priceMinor, locale);
  const indicativeEur = formatIndicativeEur(product.priceMinor, locale);
  const imageSrc = resolveImageSrc(product.thumbnail);
  const leadTime = resolveLeadTimeLabel(product, locale);
  const alt = product.imageAlt ?? tProduct("imageAlt", { title: product.title });
  const categoryName =
    product.categoryHandle && tCategories.has(product.categoryHandle)
      ? tCategories(product.categoryHandle)
      : product.categoryName;
  const purchaseChatLinks = getPurchaseChatLinks({
    locale,
    handle: product.handle,
    title: product.title,
  });

  // Every variant is offered; the ones Medusa did not price in this region are
  // disabled and say so (§9.5 item 2148's unavailable variant state).
  const variantOptions = buildVariantOptions(product.variants, {
    formatPrice: (minor) => formatRon(minor, locale),
    unavailableLabel: t("variantUnavailable"),
  });

  const purchasableVariants = variantOptions.filter((variant) => variant.available);

  const pricedMinor = product.variants
    .map((variant) => variant.priceMinor)
    .filter((price): price is number => typeof price === "number" && price > 0);
  const sku = product.variants.find((variant) => variant.sku)?.sku ?? null;
  const image = resolveImageSrc(product.thumbnail);

  // Published reviews only; a product with none renders no band and no markup.
  const rating = await getRatingSummaryForProduct(product.id);

  const crumbs = [
    { name: tNav("home"), href: "/" },
    { name: tNav("shop"), href: "/shop" },
    ...(product.categoryHandle
      ? [
          {
            name: categoryName ?? product.categoryHandle,
            href: `/shop/${product.categoryHandle}`,
          },
        ]
      : []),
    { name: product.title, href: `/products/${product.handle}` },
  ];

  // The funnel's product step (§9.5): the public slug only — no price, no
  // variant id, no URL.
  await reportPageView({ name: "view_item", data: { product_handle: product.handle } });

  // Only finishes the material table actually knows become a study; a product
  // whose finish names are all unfamiliar renders no viewer rather than a black
  // vase (§9.10 VF-8).
  const finishMaterials = resolveFinishMaterials(product.finishes);

  return (
    <>
      <section className="section">
        <JsonLd
          data={productJsonLd({
            siteUrl: getSiteUrl(),
            locale,
            handle: product.handle,
            title: product.title,
            description: product.description ?? product.subtitle,
            sku,
            images: image ? [image] : [],
            priceMinor: pricedMinor.length ? Math.min(...pricedMinor) : null,
            priceHighMinor: pricedMinor.length ? Math.max(...pricedMinor) : null,
            pricedVariantCount: pricedMinor.length,
            availability: product.availability,
            isProvisional: product.isProvisional,
            rating:
              rating.count > 0 && rating.average !== null
                ? { average: rating.average, count: rating.count }
                : null,
          })}
        />
        <div className="container product-detail">
          <Breadcrumbs
            locale={locale}
            items={crumbs}
            label={tCommon("breadcrumb")}
            className="breadcrumbs--grid"
          />
          <div>
            <div className="product-detail__media">
              {imageSrc ? (
                <Image
                  src={imageSrc}
                  alt={alt}
                  fill
                  priority
                  sizes="(max-width: 1080px) 100vw, 50vw"
                />
              ) : (
                <span className="product-card__placeholder" aria-hidden="true">
                  forma
                </span>
              )}
            </div>
          </div>

          <div className="product-detail__info">
            <Link className="link-arrow product-detail__back" href="/shop">
              {t("back")}
            </Link>

            {categoryName ? <p className="section-label">{categoryName}</p> : null}

            <h1 className="product-detail__title">{product.title}</h1>
            {product.subtitle ? (
              <p className="product-detail__subtitle">{product.subtitle}</p>
            ) : null}

            {rating.count > 0 ? (
              <p className="product-detail__rating">
                <RatingStars
                  rating={rating.average}
                  count={rating.count}
                  label={t("reviewsStars", { rating: rating.average ?? 0 })}
                />
                <Link className="link-arrow" href="/reviews">
                  {t("reviewsLink", { count: rating.count })}
                </Link>
              </p>
            ) : null}

            <div className="product-detail__price">
              {price ? (
                <>
                  {product.priceVaries ? <em>{tProduct("from")}</em> : null}
                  {price}
                </>
              ) : (
                tProduct("priceOnRequest")
              )}
              {indicativeEur ? (
                <em>{t("indicativeEur", { amount: indicativeEur })}</em>
              ) : null}
            </div>

            <p className="product-detail__note">
              {tAvailability(product.availability)}
              {leadTime ? ` · ${leadTime}` : ""}
            </p>

            {purchasableVariants.length > 0 ? (
              <AddToCartForm
                locale={locale}
                productHandle={product.handle}
                variants={variantOptions}
                labels={{
                  add: t("addToBag"),
                  adding: t("adding"),
                  variant: t("variantLabel"),
                  errors: {
                    errorUnavailable: tCart("errorUnavailable"),
                    errorQuantity: tCart("errorQuantity"),
                    errorLimit: tCart("errorLimit"),
                    errorStale: tCart("errorStale"),
                    errorGeneric: tCart("errorGeneric"),
                  },
                }}
              />
            ) : (
              <>
                {product.variants.length ? (
                  <ul className="variant-list" aria-label={t("variants")}>
                    {product.variants.map((variant, index) => (
                      <li
                        key={variant.id}
                        className="variant"
                        data-selected={index === 0 ? "true" : "false"}
                      >
                        {variant.title ?? variant.sku ?? "—"}
                        {variant.priceMinor === null ? (
                          <span className="variant__note">{t("variantUnavailable")}</span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}

                <p className="purchase-note">{t("purchaseNote")}</p>
              </>
            )}

            {purchaseChatLinks.length ? (
              <aside className="purchase-chat" aria-labelledby="purchase-chat-title">
                <h2 id="purchase-chat-title" className="purchase-chat__title">
                  {t("chatHeading")}
                </h2>
                <p className="purchase-chat__copy">{t("chatCopy")}</p>
                <div className="purchase-chat__actions">
                  {purchaseChatLinks.map((link) => (
                    <a
                      key={link.channel}
                      className="btn btn--light btn--small"
                      href={link.href}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <span>
                        {link.channel === "whatsapp"
                          ? t("chatWhatsApp")
                          : t("chatMessenger")}
                      </span>
                      <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
                    </a>
                  ))}
                </div>
              </aside>
            ) : null}

            <div className="spec-grid">
              {leadTime ? (
                <div className="spec">
                  <span className="spec__label">{t("leadTime")}</span>
                  <span className="spec__value">{leadTime}</span>
                </div>
              ) : null}
              <div className="spec">
                <span className="spec__label">{t("materials")}</span>
                <span className="spec__value">
                  {product.materials.map((material, index) => {
                    const anchor = materialAnchor(material);

                    return (
                      <span key={material}>
                        {index > 0 ? ", " : null}
                        {anchor ? (
                          <Link href={`/materials#${anchor}`}>{material}</Link>
                        ) : (
                          material
                        )}
                      </span>
                    );
                  })}
                </span>
              </div>
              <div className="spec">
                <span className="spec__label">{t("finishes")}</span>
                <span className="spec__value">{product.finishes.join(", ")}</span>
              </div>
              <div className="spec">
                <span className="spec__label">{t("dimensions")}</span>
                <span className="spec__value">
                  {formatDimensions(product.dimensions, locale)}
                </span>
              </div>
              <div className="spec">
                <span className="spec__label">{t("weight")}</span>
                <span className="spec__value">
                  {formatWeight(product.weightGrams, locale)} g
                </span>
              </div>
              {product.edition ? (
                <div className="spec">
                  <span className="spec__label">{t("edition")}</span>
                  <span className="spec__value">{product.edition}</span>
                </div>
              ) : null}
            </div>

            {finishMaterials.length ? (
              <FinishViewer
                finishes={finishMaterials}
                labels={{
                  label: t("finishViewerLabel"),
                  note: t("finishViewerNote"),
                  loading: t("finishViewerLoading"),
                  hint: t("finishViewerHint"),
                  canvas: t("finishViewerCanvas"),
                }}
              />
            ) : null}

            {product.description ? (
              <div className="prose-block">
                <h2>{t("detailsLabel")}</h2>
                <p>{product.description}</p>
              </div>
            ) : null}

            {product.designerNote ? (
              <div className="prose-block">
                <h2>{t("designerNote")}</h2>
                <p>{product.designerNote}</p>
              </div>
            ) : null}

            {product.care ? (
              <div className="prose-block">
                <h2>{t("care")}</h2>
                <p>{product.care}</p>
              </div>
            ) : null}

            {product.isProvisional ? (
              <p className="product-detail__note">{t("provisionalNote")}</p>
            ) : null}

            <Link className="link-arrow" href="/shop" style={{ marginTop: 28 }}>
              {t("back")}
              <ArrowUpRight size={13} strokeWidth={1.7} />
            </Link>
          </div>
        </div>
      </section>

      <RelatedProducts product={product} locale={locale} />

      <ExploreLinks
        label={tExplore("linksLabel")}
        links={[
          { href: "/materials", label: tExplore("materials") },
          { href: "/projects", label: tExplore("projects") },
          { href: "/custom-printing/quote", label: tExplore("customPrinting") },
        ]}
      />
    </>
  );
}
