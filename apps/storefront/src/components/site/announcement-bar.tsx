import { getTranslations } from "next-intl/server";

export async function AnnouncementBar() {
  const t = await getTranslations("Announcement");

  return (
    // A labelled landmark: the bar sits above the page header, and axe's
    // `region` rule is right that loose page content outside a landmark is hard
    // to skip with a screen reader.
    <div className="announcement grain" role="region" aria-label={t("label")}>
      <div className="announcement__inner container--wide">
        <p>
          <span className="live-dot" aria-hidden="true" />
          {t("primary")}
        </p>
        <span className="announcement__aside">{t("aside")}</span>
      </div>
    </div>
  );
}
