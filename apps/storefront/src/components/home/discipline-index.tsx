import { ArrowUpRight } from "lucide-react";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import { listTopLevelCategories } from "@/lib/medusa/queries/catalog";

export async function DisciplineIndex() {
  const t = await getTranslations("Home.Disciplines");
  const tCategories = await getTranslations("Categories");

  await connection();

  let categories: Array<{ handle: string; name: string }> = [];
  let failed = false;

  try {
    const result = await listTopLevelCategories();
    categories = result.map((category) => ({
      handle: category.handle,
      name: tCategories.has(category.handle)
        ? tCategories(category.handle)
        : category.name,
    }));
  } catch (cause) {
    console.error("[storefront] Failed to load categories.", cause);
    failed = true;
  }

  return (
    <section className="section section--tight" aria-labelledby="disciplines-title">
      <div className="container">
        <div className="section-intro">
          <div>
            <p className="section-label">{t("label")}</p>
            <h2 className="section-title" id="disciplines-title">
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
        ) : categories.length ? (
          <div className="discipline-index">
            {categories.map((category) => (
              <Link
                key={category.handle}
                className="discipline-item"
                href={`/shop/${category.handle}`}
              >
                <span className="discipline-item__name">{category.name}</span>
                <ArrowUpRight
                  className="discipline-item__arrow"
                  size={16}
                  strokeWidth={1.6}
                  aria-hidden="true"
                />
              </Link>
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
