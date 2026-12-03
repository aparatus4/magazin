import { ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";

export async function ProofBands() {
  const t = await getTranslations("Home.Proof");

  return (
    <section className="section section--tight" aria-label={t("materialsLabel")}>
      <div className="container proof-bands">
        <article className="proof-band proof-band--materials">
          <p className="section-label">{t("materialsLabel")}</p>
          <h2 className="section-title">
            {t.rich("materialsTitle", {
              em: (chunks) => <em className="serif">{chunks}</em>,
            })}
          </h2>
          <p className="section-copy">{t("materialsCopy")}</p>
          <Link className="link-arrow" href="/materials">
            {t("materialsCta")}
            <ArrowUpRight size={13} strokeWidth={1.7} />
          </Link>
        </article>

        <article className="proof-band proof-band--reviews">
          <p className="section-label">{t("reviewsLabel")}</p>
          <h2 className="section-title">
            {t.rich("reviewsTitle", {
              em: (chunks) => <em className="serif">{chunks}</em>,
            })}
          </h2>
          <p className="section-copy">{t("reviewsCopy")}</p>
          <Link className="link-arrow" href="/reviews">
            {t("reviewsCta")}
            <ArrowUpRight size={13} strokeWidth={1.7} />
          </Link>
        </article>
      </div>
    </section>
  );
}
