import { ArrowUpRight, BadgeCheck } from "lucide-react";
import Image from "next/image";
import { getTranslations } from "next-intl/server";

import { Reveal } from "@/components/motion/reveal";
import { Link } from "@/i18n/navigation";

/**
 * Materials and reviews as two proof bands with a visual half (PLAN.md §9.10 VF-5).
 *
 * The materials half carries the three materials the `/materials` page actually
 * names, each with the catalogue render that shows it. The reviews half carries
 * no quote and no rating — the band exists to say how a review earns its place,
 * and it links to the page that lists the published ones. An invented review is
 * the one thing a placeholder may not stand in for (§1.6, §9.2).
 */
export async function ProofBands() {
  const t = await getTranslations("Home.Proof");
  const tMaterials = await getTranslations("MaterialsPage");

  const materials = [
    { key: "resin", tone: "var(--lavender)", image: "/renders/aster-ring.jpg" },
    { key: "filament", tone: "var(--sage)", image: "/renders/mobius-vase.jpg" },
    { key: "nylon", tone: "var(--stone)", image: "/renders/echo-house.jpg" },
  ] as const;

  return (
    <section className="section section--tight" aria-label={t("materialsLabel")}>
      <div className="container proof-bands">
        <Reveal className="proof-band proof-band--materials">
          <div className="proof-band__copy">
            <p className="section-label">{t("materialsLabel")}</p>
            <h2 className="section-title">
              {t.rich("materialsTitle", {
                em: (chunks) => <em className="serif">{chunks}</em>,
              })}
            </h2>
            <p className="section-copy">{t("materialsCopy")}</p>
            <Link className="link-arrow" href="/materials">
              {t("materialsCta")}
              <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
            </Link>
          </div>

          <ul className="material-rail" aria-label={t("railLabel")}>
            {materials.map((material) => (
              <li className="material-rail__item" key={material.key}>
                <span className="material-rail__media" style={{ background: material.tone }}>
                  <Image src={material.image} alt="" fill sizes="(max-width: 760px) 30vw, 180px" />
                </span>
                <span className="material-rail__name">{tMaterials(`${material.key}Title`)}</span>
                <span className="material-rail__note">{tMaterials(`${material.key}Copy`)}</span>
              </li>
            ))}
          </ul>
        </Reveal>

        <Reveal className="proof-band proof-band--reviews" delay={80}>
          <div className="proof-band__copy">
            <p className="section-label">{t("reviewsLabel")}</p>
            <h2 className="section-title">
              {t.rich("reviewsTitle", {
                em: (chunks) => <em className="serif">{chunks}</em>,
              })}
            </h2>
            <p className="section-copy">{t("reviewsCopy")}</p>
            <Link className="link-arrow" href="/reviews">
              {t("reviewsCta")}
              <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
            </Link>
          </div>

          <div className="review-seal">
            <span className="review-seal__mark" aria-hidden="true">
              <BadgeCheck size={26} strokeWidth={1.4} />
            </span>
            <p className="review-seal__title">{t("reviewsSeal")}</p>
            <p className="review-seal__note">{t("reviewsNote")}</p>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
