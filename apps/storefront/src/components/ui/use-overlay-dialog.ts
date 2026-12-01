"use client";

import { useEffect, useRef } from "react";
import type { RefObject } from "react";

/**
 * Modal-panel mechanics for the mobile menu and the search overlay
 * (PLAN.md §8.3: focus trap and focus return for modals/drawers).
 *
 * Keeps the three things that are easy to get wrong in one place:
 * - Escape closes the panel and restores the element that opened it;
 * - Tab and Shift+Tab cycle inside the panel instead of escaping to the page;
 * - the page behind the panel does not scroll, and its scroll position survives.
 *
 * The panel must be the element that contains every focusable child.
 *
 * Pass `returnFocusTo` when the panel moves focus on mount (an autofocused
 * input is already the active element by the time this effect runs, because
 * child effects commit before the parent's). Without it the opener is lost and
 * focus falls back to `document.body`.
 */
export function useOverlayDialog<T extends HTMLElement>(
  open: boolean,
  onClose: () => void,
  returnFocusTo?: RefObject<HTMLElement | null>,
) {
  const panelRef = useRef<T>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Captured now, not in cleanup: React may have detached the node by then,
    // and the effect already re-runs when `returnFocusTo` changes.
    const opener = returnFocusTo?.current ?? null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }

      if (event.key !== "Tab") return;

      const panel = panelRef.current;
      if (!panel) return;

      const focusable = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.offsetParent !== null);

      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      }
    };

    document.addEventListener("keydown", onKey);

    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      // The opener is preferred: an autofocused child would otherwise be
      // "previously focused" and is gone by the time the panel unmounts.
      const target = opener ?? previouslyFocused;
      if (target && target.isConnected) target.focus();
    };
  }, [open, returnFocusTo]);

  return panelRef;
}
