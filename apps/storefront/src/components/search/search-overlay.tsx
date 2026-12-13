"use client";

import { Search, X } from "lucide-react";
import { useTranslations } from "next-intl";
import type { FormEvent, RefObject } from "react";
import { useRouter } from "@/i18n/navigation";
import { useOverlayDialog } from "@/components/ui/use-overlay-dialog";
import { SearchField } from "./search-field";

/**
 * Site-wide search overlay (PLAN.md §9.5).
 *
 * The same `SearchField` (and therefore the same `/api/search` DTO behind the
 * same server-only Meilisearch key) as the `/search` page — the overlay adds no
 * second search path. Submitting the plain form navigates to `/{locale}/search`,
 * so the overlay never becomes a client-fetch results page.
 */
export function SearchOverlay({
  onClose,
  returnFocusTo,
}: {
  onClose: () => void;
  /** The header's search trigger: the panel autofocuses its input on mount. */
  returnFocusTo?: RefObject<HTMLElement | null>;
}) {
  const t = useTranslations("Search");
  const tNav = useTranslations("Nav");
  const router = useRouter();
  const panelRef = useOverlayDialog<HTMLDivElement>(true, onClose, returnFocusTo);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const term = typeof data.get("q") === "string" ? String(data.get("q")).trim() : "";

    onClose();
    router.push(term ? `/search?q=${encodeURIComponent(term)}` : "/search");
  };

  return (
    <div className="search-overlay">
      <button
        type="button"
        className="search-overlay__scrim"
        aria-label={tNav("closeSearch")}
        tabIndex={-1}
        onClick={onClose}
      />

      <div
        className="search-overlay__panel"
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="site-search-title"
      >
        <div className="search-overlay__head">
          <h2 className="eyebrow" id="site-search-title">
            {t("label")}
          </h2>
          <button
            type="button"
            className="search-overlay__close"
            aria-label={tNav("closeSearch")}
            onClick={onClose}
          >
            <span aria-hidden="true">Esc</span>
            <X size={15} strokeWidth={1.7} aria-hidden="true" />
          </button>
        </div>

        <form className="shop-search search-overlay__field" role="search" onSubmit={onSubmit}>
          <Search size={18} strokeWidth={1.6} aria-hidden="true" />
          <SearchField
            inputId="site-search-q"
            autoFocus
            defaultValue=""
            placeholder={t("searchPlaceholder")}
            label={t("searchLabel")}
            cta={t("searchCta")}
          />
        </form>

        <p className="search-overlay__hint">{t("copy")}</p>
      </div>
    </div>
  );
}
