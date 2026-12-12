import { ArrowRight, ArrowUpRight } from "lucide-react";
import Image from "next/image";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import type { CSSProperties } from "react";

import { Reveal } from "@/components/motion/reveal";
import { Link } from "@/i18n/navigation";
import { getNavCategories } from "@/lib/medusa/queries/nav";
import { disciplineVisual, isFeaturedDiscipline } from "@/lib/visual/discipline-visuals";

/**
 * The ten disciplines, ported from `legacy/src/components/CategoryGrid.tsx`:
 * same mark-up, same `category-card` class names, same stylesheet (the
 * categories block of `legacy/src/styles/sections.css`, appended verbatim to
 * `globals.css`).
 *
 * The only differences are the data and the link model. The concept's cards
 * were buttons that opened a client-side collection; these are real routes, so
 * the card carries a stretched link and the subcategory pills sit above it as
 * genuine links — but they render as the concept's spans, and the count is the
 * live catalogue count rather than "24+ pieces".
 */
export async function DisciplineIndex() {
  const t = await getTranslations("Home.Disciplines");
  const tCategories = await getTranslations("Categories");
  const tNav = await getTranslations("Nav");

  await connection();

  let categories: Awaited<ReturnType<typeof getNavCategories>> = [];
  let failed = false;

  try {
    categories = await getNavCategories();
  } catch (cause) {
    console.error("[storefront] Failed to load the discipline index.", cause);
    failed = true;
  }

  const label = (handle: string, fallback: string) =>
    tCategories.has(handle) ? tCategories(handle) : fallback;

  return (
    <section className="section categories" id="categories" aria-labelledby="disciplines-title">
      <div className="container">
        <div className="section-intro">
          <Reveal>
            <p className="section-label">{t("label")}</p>
            <h2 className="section-title" id="disciplines-title">
              {t.rich("title", {
                em: (chunks) => <em className="serif">{chunks}</em>,
              })}
            </h2>
          </Reveal>
          <Reveal className="section-intro__aside" delay={100}>
            <p className="section-copy">{t("copy")}</p>
            <Link className="link-arrow categories__all" href="/shop">
              {t("cta")}
              <ArrowUpRight size={15} strokeWidth={1.7} aria-hidden="true" />
            </Link>
          </Reveal>
        </div>

        {failed ? (
          <div className="empty-band">
            <p>{t("error")}</p>
          </div>
        ) : categories.length ? (
          <div className="category-grid">
            {categories.map((category, index) => {
              const visual = disciplineVisual(category.handle);
              const Icon = visual.icon;
              const featured = isFeaturedDiscipline(category.handle);
              const name = label(category.handle, category.name);
              const extra = category.children.length - 3;

              return (
                <Reveal
                  key={category.handle}
                  delay={(index % 4) * 60}
                  className={`category-cell ${featured ? "category-cell--featured" : ""}`}
                >
                  <article
                    className="category-card"
                    style={{ "--category-tint": visual.tint } as CSSProperties}
                  >
                    <Link className="category-card__target" href={`/shop/${category.handle}`}>
                      <span className="visually-hidden">{name}</span>
                    </Link>

                    {featured && visual.featuredImage ? (
                      <span className="category-card__image" aria-hidden="true">
                        <Image
                          src={visual.featuredImage}
                          alt=""
                          fill
                          sizes="(max-width: 760px) 60vw, 30vw"
                        />
                      </span>
                    ) : null}

                    <span className="category-card__top">
                      <span className="category-card__icon">
                        <Icon size={featured ? 24 : 19} strokeWidth={1.6} aria-hidden="true" />
                      </span>
                      <span className="category-card__count">
                        {t("count", { count: category.count })}
                      </span>
                    </span>

                    <span className="category-card__body">
                      <span className="category-card__name">{name}</span>
                      <span className="category-card__tagline">
                        {t(`taglines.${category.handle}`)}
                      </span>
                      {category.children.length ? (
                        <span className="category-card__subs">
                          {category.children.slice(0, 3).map((child) => (
                            <span key={child.handle}>
                              <Link href={child.href}>{label(child.handle, child.name)}</Link>
                            </span>
                          ))}
                          {extra > 0 ? (
                            <span className="category-card__more">{t("more", { count: extra })}</span>
                          ) : null}
                        </span>
                      ) : category.displayChildren.length ? (
                        <span className="category-card__subs">
                          {category.displayChildren.slice(0, 3).map((child) => (
                            <span key={child.handle}>{label(child.handle, child.name)}</span>
                          ))}
                        </span>
                      ) : null}
                    </span>

                    <span className="category-card__foot">
                      <span className="category-card__cta">
                        {tNav("explore", { name })}
                        <ArrowRight size={13} strokeWidth={1.7} aria-hidden="true" />
                      </span>
                      <span className="category-card__arrow">
                        <ArrowUpRight size={16} strokeWidth={1.6} aria-hidden="true" />
                      </span>
                    </span>
                  </article>
                </Reveal>
              );
            })}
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
