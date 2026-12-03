import { getTranslations } from "next-intl/server";

export async function AnnouncementBar() {
  const t = await getTranslations("Announcement");

  return (
    <div className="announcement grain">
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
