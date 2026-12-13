import { JsonLd } from "@/components/seo/json-ld";
import { Link } from "@/i18n/navigation";
import { getSiteUrl } from "@/lib/env";
import { breadcrumbJsonLd } from "@/lib/seo/json-ld";

export interface BreadcrumbItem {
  name: string;
  /** Locale-less href; the i18n `Link` adds the active locale. */
  href: string;
}

/**
 * The visible trail and its `BreadcrumbList` are rendered together from the
 * same items, because Google only accepts structured breadcrumbs that match a
 * visible trail. `locale` is only used to build the absolute JSON-LD URLs.
 */
export function Breadcrumbs({
  locale,
  items,
  label,
  className,
}: {
  locale: string;
  items: BreadcrumbItem[];
  label: string;
  className?: string;
}) {
  const siteUrl = getSiteUrl();

  return (
    <>
      <nav
        className={className ? `breadcrumbs ${className}` : "breadcrumbs"}
        aria-label={label}
      >
        <ol>
          {items.map((item, index) => {
            const isLast = index === items.length - 1;
            return (
              <li key={`${item.href}-${index}`}>
                {isLast ? (
                  <span aria-current="page">{item.name}</span>
                ) : (
                  <Link href={item.href}>{item.name}</Link>
                )}
              </li>
            );
          })}
        </ol>
      </nav>
      <JsonLd
        data={breadcrumbJsonLd({
          siteUrl,
          items: items.map((item) => ({
            name: item.name,
            path: `/${locale}${item.href === "/" ? "" : item.href}`,
          })),
        })}
      />
    </>
  );
}
