"use client";

import { useEffect } from "react";

/**
 * Moves keyboard focus to the element a Server Action just revealed.
 *
 * A Server Action that redirects back to the same route is a soft navigation:
 * React reconciles the tree in place, so the browser never announces the step
 * that changed and a keyboard user has to tab the whole page again to reach it.
 * This is the missing half of that redirect — the server names the target in a
 * query parameter, this component focuses it (which also scrolls it into view,
 * honouring the document's `scroll-padding-top`) and then removes the marker
 * from the URL so a reload does not re-focus.
 *
 * `targetId` is null on a normal page load, so focus is never stolen from a
 * reader who simply arrived here.
 */
export function FocusOnMount({
  targetId,
  clearParam,
}: {
  targetId?: string | null;
  /** Query parameter that named this target; removed once focus has landed. */
  clearParam?: string;
}) {
  useEffect(() => {
    if (!targetId) return;

    const target = document.getElementById(targetId);
    if (!target) return;

    // `tabIndex={-1}` on the target is what makes a non-interactive landmark
    // focusable; without it this call is a no-op and the step stays silent.
    target.focus();

    if (!clearParam) return;

    const url = new URL(window.location.href);
    if (!url.searchParams.has(clearParam)) return;
    url.searchParams.delete(clearParam);
    window.history.replaceState(
      window.history.state,
      "",
      `${url.pathname}${url.search}${url.hash}`,
    );
  }, [targetId, clearParam]);

  return null;
}
