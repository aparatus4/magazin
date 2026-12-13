"use client";

import { ArrowUpRight, ChevronDown, SlidersHorizontal, Sparkles } from "lucide-react";
import Image from "next/image";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";

import { Link } from "@/i18n/navigation";

export interface CollectionItem {
  id: string;
  handle: string;
  title: string;
  subtitle: string | null;
  price: string | null;
  priceVaries: boolean;
  availability: "ready" | "made_to_order" | "custom";
  image: string | null;
  imageAlt: string | null;
  categoryHandle: string | null;
  categoryName: string;
  leadTime: string | null;
  isProvisional: boolean;
}

type Tab = "all" | "ready" | "made_to_order" | "custom";
type Sort = "studio" | "price-asc" | "price-desc";

const TAB_ORDER: Tab[] = ["all", "ready", "made_to_order", "custom"];

/**
 * The collection band, ported from `legacy/src/components/Collection.tsx` and
 * styled by that component's stylesheet (appended verbatim to `globals.css`):
 * tabs with counts, a sort control, category chips, a count row, the 4-up grid
 * and the custom-bureau tile at the end of it.
 *
 * The interaction model is the storefront's: the concept opened a client-side
 * quick view and cart; here every card is a real product page, and the tile
 * links to the quote flow. The tabs and the sort are real client filters over
 * the products the server passed in — availability and price are genuine data.
 *
 * No rating is shown: the concept's star + score per card was demo data, and
 * the reviews module publishes real ones on the product page instead.
 */
export function CollectionBand({
  items,
  categories,
}: {
  items: CollectionItem[];
  categories: { handle: string; name: string }[];
}) {
  const t = useTranslations("Home.Collection");
  const tAvailability = useTranslations("Availability");
  const [tab, setTab] = useState<Tab>("all");
  const [category, setCategory] = useState<string>("all");
  const [sort, setSort] = useState<Sort>("studio");

  const visible = useMemo(() => {
    const filtered = items.filter((item) => {
      const tabMatch = tab === "all" || item.availability === tab;
      const categoryMatch = category === "all" || item.categoryHandle === category;
      return tabMatch && categoryMatch;
    });
    if (sort === "price-asc") return filtered;
    if (sort === "price-desc") return [...filtered].reverse();
    return filtered;
  }, [items, tab, category, sort]);

  const countFor = (candidate: Tab) =>
    candidate === "all" ? items.length : items.filter((item) => item.availability === candidate).length;

  const activeCategory = categories.find((entry) => entry.handle === category);

  const tabLabel: Record<Tab, string> = {
    all: t("tabAll"),
    ready: t("tabReady"),
    made_to_order: t("tabOrder"),
    custom: t("tabCustom"),
  };

  return (
    <section className="section collection" id="collection" aria-labelledby="collection-title">
      <div className="container">
        <div className="section-intro collection__intro">
          <div>
            <p className="section-label">{t("label")}</p>
            <h2 className="section-title" id="collection-title">
              {t.rich("title", { em: (chunks) => <em className="serif">{chunks}</em> })}
            </h2>
          </div>
          <div className="section-intro__aside">
            <p className="section-copy">{t("copy")}</p>
            <span className="collection__intro-note">
              <span className="live-dot" aria-hidden="true" />
              {t("note")}
            </span>
          </div>
        </div>

        <div className="collection__toolbar">
          <div className="collection__tabs" role="group" aria-label={t("tabsLabel")}>
            {TAB_ORDER.map((candidate) => (
              <button
                key={candidate}
                type="button"
                className={`collection-tab ${tab === candidate ? "is-active" : ""}`}
                aria-pressed={tab === candidate}
                onClick={() => setTab(candidate)}
              >
                {tabLabel[candidate]}
                <span>{String(countFor(candidate)).padStart(2, "0")}</span>
              </button>
            ))}
          </div>
          <label className="collection__sort">
            <SlidersHorizontal size={14} strokeWidth={1.6} aria-hidden="true" />
            <span className="visually-hidden">{t("sortLabel")}</span>
            <select value={sort} onChange={(event) => setSort(event.target.value as Sort)}>
              <option value="studio">{t("sortStudio")}</option>
              <option value="price-asc">{t("sortAsc")}</option>
              <option value="price-desc">{t("sortDesc")}</option>
            </select>
            <ChevronDown size={13} strokeWidth={1.7} aria-hidden="true" />
          </label>
        </div>

        <div className="collection__chips" role="group" aria-label={t("chipsLabel")}>
          <button
            type="button"
            className={`collection-chip ${category === "all" ? "is-active" : ""}`}
            aria-pressed={category === "all"}
            onClick={() => setCategory("all")}
          >
            {t("allObjects")}
          </button>
          {categories.map((entry) => (
            <button
              key={entry.handle}
              type="button"
              className={`collection-chip ${category === entry.handle ? "is-active" : ""}`}
              aria-pressed={category === entry.handle}
              onClick={() => setCategory(entry.handle)}
            >
              {entry.name}
            </button>
          ))}
        </div>

        <div className="collection__count-row">
          <span>
            {activeCategory ? (
              <>
                <strong>{visible.length}</strong>{" "}
                {t("countCategory", { shown: visible.length, category: activeCategory.name })}
              </>
            ) : (
              <>
                <strong>{visible.length}</strong> {t("countAll", { total: items.length })}
              </>
            )}
          </span>
          {category !== "all" ? (
            <button type="button" className="collection__clear" onClick={() => setCategory("all")}>
              {t("clear")}
            </button>
          ) : null}
        </div>

        {visible.length ? (
          <div className="product-grid">
            {visible.map((item) => (
              <article className="product-card" key={item.id}>
                <div className="product-card__media">
                  {item.image ? (
                    <Image
                      src={item.image}
                      alt={item.imageAlt ?? item.title}
                      fill
                      sizes="(max-width: 560px) 100vw, (max-width: 900px) 50vw, 25vw"
                    />
                  ) : (
                    <span className="product-card__placeholder" aria-hidden="true">
                      forma
                    </span>
                  )}
                  <Link
                    className="product-card__open"
                    href={`/products/${item.handle}`}
                    aria-label={t("view", { title: item.title })}
                  />
                  <div className="product-card__topline">
                    <span className={`product-card__type product-card__type--${item.availability}`}>
                      {tAvailability(item.availability)}
                    </span>
                    {item.isProvisional ? (
                      <span className="product-card__badge">{t("provisional")}</span>
                    ) : null}
                  </div>
                  <div className="product-card__actions">
                    <Link
                      className="product-card__action product-card__action--wide"
                      href={`/products/${item.handle}`}
                    >
                      {t("viewAction")}
                    </Link>
                    <Link
                      className="product-card__action product-card__action--icon"
                      href={`/products/${item.handle}`}
                      aria-label={t("view", { title: item.title })}
                    >
                      <ArrowUpRight size={16} strokeWidth={1.8} aria-hidden="true" />
                    </Link>
                  </div>
                </div>

                <div className="product-card__info">
                  <div className="product-card__meta">
                    <span>{item.categoryName}</span>
                    {item.leadTime ? (
                      <span className="product-card__rating">{item.leadTime}</span>
                    ) : null}
                  </div>
                  <h3>
                    <Link href={`/products/${item.handle}`}>{item.title}</Link>
                  </h3>
                  {item.subtitle ? <p className="product-card__blurb">{item.subtitle}</p> : null}
                  <div className="product-card__foot">
                    <span className="product-card__availability">
                      {item.leadTime ?? tAvailability(item.availability)}
                    </span>
                    <span className="product-card__price">
                      {item.priceVaries ? <em>{t("from")} </em> : null}
                      {item.price ?? t("onRequest")}
                    </span>
                  </div>
                </div>
              </article>
            ))}

            <div className="collection-cta-wrap">
              <Link className="collection-cta" href="/custom-printing/quote">
                <span className="collection-cta__icon">
                  <Sparkles size={18} strokeWidth={1.5} aria-hidden="true" />
                </span>
                <span className="eyebrow">{t("ctaEyebrow")}</span>
                <span className="collection-cta__title">
                  {t.rich("ctaTitle", { em: (chunks) => <em className="serif">{chunks}</em> })}
                </span>
                <span className="collection-cta__copy">{t("ctaCopy")}</span>
                <span className="collection-cta__link">
                  {t("ctaLink")}
                  <ArrowUpRight size={15} strokeWidth={1.7} aria-hidden="true" />
                </span>
              </Link>
            </div>
          </div>
        ) : (
          <div className="collection__empty">
            <span className="collection__empty-mark">
              <Sparkles size={20} strokeWidth={1.4} aria-hidden="true" />
            </span>
            <h3>{t("emptyTitle")}</h3>
            <p>{t("emptyCopy")}</p>
            <div className="collection__empty-actions">
              <Link className="btn btn--dark" href="/custom-printing/quote">
                {t("emptyCta")}
                <ArrowUpRight size={15} strokeWidth={1.7} aria-hidden="true" />
              </Link>
              <button
                type="button"
                className="btn btn--light"
                onClick={() => {
                  setTab("all");
                  setCategory("all");
                }}
              >
                {t("emptyReset")}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
