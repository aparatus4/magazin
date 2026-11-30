import { ArrowUpRight, Check } from "lucide-react";
import Image from "next/image";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";

const POINTS = ["point1", "point2", "point3"] as const;

export async function CustomFeature() {
  const t = await getTranslations("Home.Custom");

  return (
    <section className="section" aria-labelledby="custom-title">
      <div className="container split split--reverse">
        <div className="split__media">
          <Image
            src="/renders/echo-house.jpg"
            alt={t("imageAlt")}
            fill
            sizes="(max-width: 1080px) 100vw, 50vw"
          />
        </div>
        <div className="split__copy">
          <p className="section-label">{t("label")}</p>
          <h2 className="section-title" id="custom-title">
            {t.rich("title", {
              em: (chunks) => <em className="serif">{chunks}</em>,
            })}
          </h2>
          <p className="section-copy" style={{ marginTop: 24 }}>
            {t("copy")}
          </p>
          <ul className="checklist">
            {POINTS.map((point) => (
              <li key={point}>
                <Check size={15} strokeWidth={2} aria-hidden="true" />
                {t(point)}
              </li>
            ))}
          </ul>
          <Link className="btn btn--dark split__cta" href="/custom-printing">
            {t("cta")}
            <ArrowUpRight className="btn__arrow" size={16} strokeWidth={1.8} />
          </Link>
        </div>
      </div>
    </section>
  );
}
