import { ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";

export async function ProjectsSection() {
  const t = await getTranslations("Home.Projects");

  return (
    <section className="section section--tight" aria-labelledby="projects-title">
      <div className="container">
        <div className="section-intro">
          <div>
            <p className="section-label">{t("label")}</p>
            <h2 className="section-title" id="projects-title">
              {t.rich("title", {
                em: (chunks) => <em className="serif">{chunks}</em>,
              })}
            </h2>
          </div>
          <div className="section-intro__aside">
            <p className="section-copy">{t("copy")}</p>
          </div>
        </div>

        <div className="empty-band">
          <h3>{t("emptyTitle")}</h3>
          <p>{t("emptyCopy")}</p>
          <Link className="link-arrow" href="/projects">
            {t("cta")}
            <ArrowUpRight size={13} strokeWidth={1.7} />
          </Link>
        </div>
      </div>
    </section>
  );
}
