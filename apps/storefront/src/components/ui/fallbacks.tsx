import { getTranslations } from "next-intl/server";

export async function PicksFallback() {
  const t = await getTranslations("Common");

  return (
    <section className="section" aria-busy="true">
      <div className="container">
        <div className="section-intro">
          <div style={{ width: "100%" }}>
            <div className="skeleton" style={{ width: 150, height: 12 }} />
            <div
              className="skeleton"
              style={{ width: "min(100%, 520px)", height: 62, marginTop: 18 }}
            />
          </div>
        </div>
        <div className="skeleton-grid">
          {Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="skeleton skeleton--card" />
          ))}
        </div>
        <span className="visually-hidden">{t("loading")}</span>
      </div>
    </section>
  );
}

export async function DisciplinesFallback() {
  const t = await getTranslations("Common");

  return (
    <section className="section section--tight" aria-busy="true">
      <div className="container">
        <div className="section-intro">
          <div style={{ width: "100%" }}>
            <div className="skeleton" style={{ width: 120, height: 12 }} />
            <div
              className="skeleton"
              style={{ width: "min(100%, 460px)", height: 62, marginTop: 18 }}
            />
          </div>
        </div>
        <div className="discipline-index">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="discipline-item">
              <div className="skeleton" style={{ width: "45%", height: 22 }} />
            </div>
          ))}
        </div>
        <span className="visually-hidden">{t("loading")}</span>
      </div>
    </section>
  );
}

export async function ShopGridFallback() {
  const t = await getTranslations("Common");

  return (
    <div aria-busy="true">
      <div className="skeleton-grid">
        {Array.from({ length: 8 }).map((_, index) => (
          <div key={index} className="skeleton skeleton--card" />
        ))}
      </div>
      <span className="visually-hidden">{t("loading")}</span>
    </div>
  );
}

export async function ShopBrowseFallback() {
  const t = await getTranslations("Common");

  return (
    <div aria-busy="true">
      <div className="shop-toolbar">
        <div
          className="skeleton"
          style={{ width: "min(100%, 460px)", height: 46, borderRadius: 999 }}
        />
      </div>
      <div className="shop-filters">
        <div
          className="skeleton"
          style={{ width: "min(100%, 720px)", height: 32, borderRadius: 999 }}
        />
      </div>
      <div className="skeleton-grid">
        {Array.from({ length: 8 }).map((_, index) => (
          <div key={index} className="skeleton skeleton--card" />
        ))}
      </div>
      <span className="visually-hidden">{t("loading")}</span>
    </div>
  );
}

export async function ProductDetailFallback() {
  const t = await getTranslations("Common");

  return (
    <section className="section" aria-busy="true">
      <div className="container product-detail">
        <div className="skeleton" style={{ aspectRatio: "4 / 5", borderRadius: 32 }} />
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div className="skeleton" style={{ width: 100, height: 12 }} />
          <div className="skeleton" style={{ width: "80%", height: 54 }} />
          <div className="skeleton" style={{ width: "60%", height: 22 }} />
          <div className="skeleton" style={{ width: "45%", height: 30, marginTop: 12 }} />
          <div className="skeleton" style={{ width: "100%", height: 120, marginTop: 20 }} />
        </div>
      </div>
      <span className="visually-hidden">{t("loading")}</span>
    </section>
  );
}
