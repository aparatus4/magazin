import { ArrowUpRight, BadgeCheck, Printer, RotateCcw, Truck } from "lucide-react";
import { getTranslations } from "next-intl/server";

const ITEMS = [
  { key: "made", icon: Printer },
  { key: "tax", icon: BadgeCheck },
  { key: "shipping", icon: Truck },
  { key: "returns", icon: RotateCcw },
] as const;

export async function TrustStrip() {
  const t = await getTranslations("Home.Trust");

  return (
    <section className="trust-strip" aria-label={t("madeTitle")}>
      <div className="container">
        <ul className="trust-strip__grid">
          {ITEMS.map(({ key, icon: Icon }) => (
            <li key={key}>
              <div className="trust-item">
                <span className="trust-item__icon">
                  <Icon size={17} strokeWidth={1.5} aria-hidden="true" />
                </span>
                <span className="trust-item__text">
                  <strong>{t(`${key}Title`)}</strong>
                  <span>{t(`${key}Copy`)}</span>
                </span>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export async function TrustStripLink() {
  const t = await getTranslations("Home.Trust");

  return (
    <a className="link-arrow" href="#picks-title">
      {t("madeTitle")}
      <ArrowUpRight size={13} strokeWidth={1.7} />
    </a>
  );
}
