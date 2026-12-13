import * as Sentry from "@sentry/nextjs";

import { redactLogText } from "@forma/contracts/observability";

import type { ClientErrorReport } from "./client-error";

/**
 * The server half of browser error reporting (§9.9).
 *
 * Imported only by `POST /api/errors` and by the server instrumentation. The
 * browser never sees the DSN: this module holds the SDK, and the route is the
 * boundary where a report is validated, scrubbed and handed on.
 *
 * `redactLogText` is applied here as well as in `beforeSend` on purpose. The
 * route is also the place a report would be logged or forwarded if the SDK is
 * off, and the rule is that nothing leaves the process un-scrubbed — one list,
 * applied at the boundary, not remembered per call site.
 */
export function captureClientError(report: ClientErrorReport): "sent" | "dropped" {
  if (!Sentry.getClient()) return "dropped";

  const message = redactLogText(report.message);
  const stack = report.stack ? redactLogText(report.stack) : null;

  try {
    // A real `Error` gives Sentry a message and, when present, the stack the
    // browser sent; the route and kind are tags so a board can be filtered.
    const error = new Error(message);
    error.name = "BrowserError";
    if (stack) error.stack = stack;

    Sentry.captureException(error, {
      tags: { service: "storefront", source: "browser", kind: report.kind },
      // The pathname, never a query string; the report builder already strips it.
      extra: { route: report.route },
    });
    return "sent";
  } catch {
    return "dropped";
  }
}
