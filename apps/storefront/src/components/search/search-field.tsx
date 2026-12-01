"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import type {
  SearchSuggestion,
  SearchSuggestionsResponse,
} from "@/lib/search/request";

/**
 * Typeahead for the catalogue search (PLAN.md §9.5).
 *
 * The term is the only thing sent: this component calls the same-origin
 * `GET /api/search`, which is the sole holder of the Meilisearch key. Every
 * response is a minimal DTO (`lib/search/request.ts`), so nothing internal
 * reaches the browser.
 *
 * Degrades silently by design: while /search is empty, unavailable, unindexed
 * or unreachable the list simply does not open, and the plain GET form still
 * submits to `/{locale}/search`. Keyboard: ArrowUp/ArrowDown move, Enter opens
 * the highlighted suggestion, Escape closes.
 *
 * Suggestions are stored together with the term they belong to, so a result set
 * is never rendered against a newer term — no stale list while a request is in
 * flight, and no state is written synchronously from the effect.
 */

const DEBOUNCE_MS = 180;
const MIN_TERM_LENGTH = 2;
const SUGGESTION_LIMIT = 6;

interface SuggestionState {
  query: string;
  items: SearchSuggestion[];
}

function suggestionLink(suggestion: SearchSuggestion): string {
  // Kept local instead of importing `lib/search/request.ts`, so the pure
  // request module (and zod with it) stays out of the client bundle.
  return suggestion.type === "category"
    ? `/shop/${suggestion.handle}`
    : `/products/${suggestion.handle}`;
}

export function SearchField({
  defaultValue,
  placeholder,
  label,
  cta,
  inputId = "search-q",
  autoFocus = false,
}: {
  defaultValue: string;
  placeholder: string;
  label: string;
  cta: string;
  /** Unique per page: the header overlay and the /search form can coexist. */
  inputId?: string;
  autoFocus?: boolean;
}) {
  const router = useRouter();
  const t = useTranslations("Search");
  const listboxId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [term, setTerm] = useState(defaultValue);
  const [results, setResults] = useState<SuggestionState>({ query: "", items: [] });
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(-1);

  useEffect(() => {
    if (!autoFocus) return;
    // A ref is attached before effects run, so this is safe without a frame
    // callback — and rAF is throttled in background tabs, where a dialog that
    // opens without focus is a keyboard trap.
    inputRef.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    const query = term.trim();
    if (query.length < MIN_TERM_LENGTH) return;

    const controller = new AbortController();

    const timer = setTimeout(async () => {
      try {
        const response = await fetch(
          `/api/search?q=${encodeURIComponent(query)}&limit=${SUGGESTION_LIMIT}`,
          { signal: controller.signal, headers: { accept: "application/json" } },
        );

        // A rejected request (malformed limit, server error) stays silent: the
        // form still works, so there is nothing useful to say next to it.
        if (!response.ok) {
          setResults({ query, items: [] });
          return;
        }

        const body = (await response.json()) as Partial<SearchSuggestionsResponse>;
        setResults({
          query,
          items:
            body.available === true && Array.isArray(body.suggestions)
              ? body.suggestions
              : [],
        });
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError") return;
        setResults({ query, items: [] });
      }
    }, DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [term]);

  const query = term.trim();
  const suggestions =
    query.length >= MIN_TERM_LENGTH && results.query === query ? results.items : [];
  const open = suggestions.length > 0 && !dismissed;
  const activeIndex = open ? Math.min(active, suggestions.length - 1) : -1;
  const activeSuggestion = activeIndex >= 0 ? suggestions[activeIndex] : undefined;

  const close = () => {
    setDismissed(true);
    setActive(-1);
  };

  const move = (delta: number) => {
    if (suggestions.length === 0) return;
    setDismissed(false);
    setActive((current) => {
      const next = current + delta;
      if (next < 0) return suggestions.length - 1;
      if (next >= suggestions.length) return 0;
      return next;
    });
  };

  return (
    <div className="search-field">
      <label className="visually-hidden" htmlFor={inputId}>
        {label}
      </label>
      <input
        ref={inputRef}
        id={inputId}
        name="q"
        type="search"
        value={term}
        onChange={(event) => {
          setTerm(event.target.value);
          setDismissed(false);
          setActive(-1);
        }}
        onFocus={() => setDismissed(false)}
        onBlur={close}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            move(1);
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            move(-1);
          } else if (event.key === "Escape") {
            close();
          } else if (event.key === "Enter" && activeSuggestion) {
            event.preventDefault();
            router.push(suggestionLink(activeSuggestion));
            close();
          }
        }}
        placeholder={placeholder}
        maxLength={80}
        autoComplete="off"
        role="combobox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-autocomplete="list"
        aria-activedescendant={
          activeSuggestion ? `${listboxId}-${activeSuggestion.id}` : undefined
        }
      />
      <button className="shop-search__submit" type="submit">
        {cta}
      </button>

      <ul
        id={listboxId}
        className="search-field__list"
        role="listbox"
        aria-label={t("suggestionsLabel")}
        hidden={!open}
      >
        {suggestions.map((suggestion, index) => (
          <li
            key={suggestion.id}
            id={`${listboxId}-${suggestion.id}`}
            role="option"
            aria-selected={index === activeIndex}
            className={
              index === activeIndex
                ? "search-field__option search-field__option--active"
                : "search-field__option"
            }
          >
            <button
              type="button"
              // Keep focus in the input so the keyboard path stays usable.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                router.push(suggestionLink(suggestion));
                close();
              }}
            >
              <span className="search-field__title">{suggestion.title}</span>
              {suggestion.type === "category" ? (
                <span className="search-field__meta">{t("suggestionsCategory")}</span>
              ) : suggestion.categoryName ? (
                <span className="search-field__meta">{suggestion.categoryName}</span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
