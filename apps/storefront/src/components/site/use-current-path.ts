"use client";

import { useSyncExternalStore } from "react";
import { routing } from "@/i18n/routing";

/**
 * Current in-app pathname, without Next's `usePathname()`.
 *
 * `usePathname()` is URL data under Cache Components: it forces the calling
 * component into a `<Suspense>` boundary, and in Next 16 the prerendered
 * boundary content is streamed as detached markup — the header nav rendered but
 * never hydrated, so the Shop disclosure did nothing. Reading `location` from
 * the browser keeps the header a plain static subtree that hydrates normally.
 *
 * Two sources keep it fresh: `popstate` covers back/forward, and a wrapped
 * `history.pushState`/`replaceState` covers Next router navigations, which do
 * not emit an event of their own.
 *
 * `getServerSnapshot` returns `null`, so the prerendered HTML has no active
 * item; React re-reads the real path immediately after hydration.
 */

const LOCATION_EVENT = "forma:locationchange";
let historyPatched = false;

function patchHistory() {
  if (historyPatched || typeof window === "undefined") return;
  historyPatched = true;

  for (const method of ["pushState", "replaceState"] as const) {
    const original = window.history[method];

    window.history[method] = function patched(
      this: History,
      ...args: Parameters<History["pushState"]>
    ) {
      const result = original.apply(this, args);
      // Next's router calls `pushState` from inside a layout/insertion effect.
      // Dispatching synchronously would notify the store while React is still
      // running insertion effects, which React reports as "useInsertionEffect
      // must not schedule updates" (and in production is an update React
      // cannot batch). A microtask keeps the notification in the same task,
      // before paint, after React's work.
      queueMicrotask(() => window.dispatchEvent(new Event(LOCATION_EVENT)));
      return result;
    } as History["pushState"];
  }
}

function subscribe(onChange: () => void) {
  patchHistory();
  window.addEventListener("popstate", onChange);
  window.addEventListener(LOCATION_EVENT, onChange);

  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener(LOCATION_EVENT, onChange);
  };
}

export function useCurrentPath(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => stripLocale(window.location.pathname),
    () => null,
  );
}

/** `window.location` carries the locale prefix; the app's hrefs do not. */
function stripLocale(pathname: string): string {
  for (const locale of routing.locales) {
    const prefix = `/${locale}`;
    if (pathname === prefix) return "/";
    if (pathname.startsWith(`${prefix}/`)) return pathname.slice(prefix.length);
  }
  return pathname;
}
