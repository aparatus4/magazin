import { ArrowUpRight } from "lucide-react";
import Image from "next/image";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";

export async function PortraitFeature() {
  const t = await getTranslations("Home.Portrait");

  return (
    <section className="section" aria-labelledby="portrait-title">
      <div className="container split">
        <div className="split__media split__media--tall">
          <Image
            src="/renders/portrait-bust.jpg"
            alt={t("imageAlt")}
            fill
            sizes="(max-width: 1080px) 100vw, 50vw"
          />
        </div>
        <div className="split__copy">
          <p className="section-label">{t("label")}</p>
          <h2 className="section-title" id="portrait-title">
            {t.rich("title", {
              em: (chunks) => <em className="serif">{chunks}</em>,
            })}
          </h2>
          <p className="section-copy" style={{ marginTop: 24 }}>
            {t("copy")}
          </p>
          <div className="split__facts">
            <div className="fact">
              <span className="fact__label">{t("fact1Label")}</span>
              <span className="fact__value">{t("fact1")}</span>
            </div>
            <div className="fact">
              <span className="fact__label">{t("fact2Label")}</span>
              <span className="fact__value">{t("fact2")}</span>
            </div>
            <div className="fact">
              <span className="fact__label">{t("fact3Label")}</span>
              <span className="fact__value">{t("fact3")}</span>
            </div>
          </div>
          <Link className="btn btn--light split__cta" href="/portrait-studio">
            {t("cta")}
            <ArrowUpRight className="btn__arrow" size={16} strokeWidth={1.8} />
          </Link>
        </div>
      </div>
    </section>
  );
}
