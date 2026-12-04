import { ArrowUpRight } from "lucide-react";
import { Link } from "@/i18n/navigation";

export interface ExploreLink {
  href: string;
  label: string;
}

/**
 * The cross-link row that connects the catalogue's page types (§9.8 item 8):
 * product → materials, projects and custom printing; category → the same
 * editorial neighbours; project and materials pages → the shop and each other.
 *
 * It is plain markup on purpose — no client JavaScript, no analytics, no
 * "recommended" language. Each label names the destination, and the caller
 * decides which destinations exist.
 */
export function ExploreLinks({
  label,
  links,
}: {
  label: string;
  links: readonly ExploreLink[];
}) {
  if (links.length === 0) return null;

  return (
    <section className="section section--flush">
      <div className="container">
        <p className="section-label">{label}</p>
        <ul className="explore-links">
          {links.map((link) => (
            <li key={`${link.href}:${link.label}`}>
              <Link className="explore-links__link" href={link.href}>
                <span>{link.label}</span>
                <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
