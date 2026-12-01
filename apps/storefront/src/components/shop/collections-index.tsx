import { ArrowUpRight } from "lucide-react";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import { listCollections } from "@/lib/medusa/queries/catalog";

/**
 * Index of every published Medusa collection. A collection is a curated
 * grouping, never a claim about stock, so the card shows only its title.
 */
export async function CollectionsIndex() {
  const t = await getTranslations("Collections");

  await connection();

  let collections: Array<{ handle: string; title: string }> = [];
  let failed = false;

  try {
    const result = await listCollections();
    collections = result
      .filter((collection) => Boolean(collection.handle))
      .map((collection) => ({
        handle: collection.handle as string,
        title: collection.title,
      }));
  } catch (cause) {
    console.error("[storefront] Failed to load collections.", cause);
    failed = true;
  }

  if (failed) {
    return (
      <div className="empty-band">
        <p>{t("error")}</p>
      </div>
    );
  }

  if (!collections.length) {
    return (
      <div className="empty-band">
        <p>{t("empty")}</p>
      </div>
    );
  }

  return (
    <div className="discipline-index">
      {collections.map((collection) => (
        <Link
          key={collection.handle}
          className="discipline-item"
          href={`/collections/${collection.handle}`}
        >
          <span className="discipline-item__name">{collection.title}</span>
          <ArrowUpRight
            className="discipline-item__arrow"
            size={16}
            strokeWidth={1.6}
            aria-hidden="true"
          />
        </Link>
      ))}
    </div>
  );
}
