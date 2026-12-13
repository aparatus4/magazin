/**
 * Browser error reporting, first-party (§8.6, §9.9).
 *
 * The browser does not talk to Sentry. It posts a bounded JSON report to this
 * site's own `/api/errors`, which scrubs it with the shared redaction list and
 * hands it to the server SDK. Three reasons, each of them measured or forced on
 * this checkout:
 *
 * 1. **The bundle.** Sentry's browser SDK is a 143 kB gzip chunk (Turbopack,
 *    `@sentry/browser`; `@sentry/nextjs` pulls the replay/tracing kit and is
 *    larger). Against a 300 kB initial-JS budget that is not a rounding error,
 *    and its only job here is to report a handful of uncaught errors.
 * 2. **The DSN.** With no browser SDK there is no public DSN: the project's
 *    ingest credential stays server-side, like every other credential in this
 *    app, and the browser only knows a same-origin path.
 * 3. **The scrub.** A stack trace and an error message are free text, and free
 *    text is where a presigned URL or a Stripe key appears. They are scrubbed
 *    once, by the same rules the logs use, before anything leaves the process —
 *    not by a second implementation inside a third-party bundle.
 *
 * The trade is honest: this captures what `window.onerror` and
 * `unhandledrejection` see, not Sentry's breadcrumbs, session replay, or React
 * error-boundary tree. Server-rendered errors are already covered by
 * `instrumentation.ts`.
 */

export type ClientErrorKind = "error" | "unhandledrejection";

export interface ClientErrorReport {
  kind: ClientErrorKind;
  /** The error message, bounded. */
  message: string;
  /** Stack trace when the runtime provided one, bounded. */
  stack: string | null;
  /** The pathname the visitor was on — never the query string. */
  route: string;
}

export const MAX_CLIENT_REPORT_MESSAGE = 512;
export const MAX_CLIENT_REPORT_STACK = 4_096;
export const MAX_CLIENT_REPORT_ROUTE = 200;
export const MAX_CLIENT_REPORTS_PER_PAGE = 10;
export const CLIENT_ERROR_ENDPOINT = "/api/errors";

const trim = (value: unknown, limit: number): string | null => {
  if (typeof value !== "string") return null;
  // Keep newlines and tabs (a stack trace needs them) and replace every other
  // control character, so a report cannot smuggle terminal escapes or a NUL.
  const cleaned = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").trim();
  return cleaned ? cleaned.slice(0, limit) : null;
};

/**
 * Builds the report a browser sends.
 *
 * `route` is a pathname only: a commission id or a signed URL in a query string
 * must not travel, and the route is what makes a report actionable.
 */
export function buildClientErrorReport(input: {
  kind: ClientErrorKind;
  message: unknown;
  stack?: unknown;
  route: unknown;
}): ClientErrorReport | null {
  const message = trim(input.message, MAX_CLIENT_REPORT_MESSAGE);
  if (!message) return null;

  const route = trim(input.route, MAX_CLIENT_REPORT_ROUTE) ?? "/";

  return {
    kind: input.kind,
    message,
    stack: trim(input.stack, MAX_CLIENT_REPORT_STACK),
    // A pathname never carries a query string by construction; strip one anyway
    // if a caller built this by hand (a test, or a future caller).
    route: route.split("?")[0] ?? "/",
  };
}

/**
 * Strict validation for the route. Hand-rolled rather than Zod: the client
 * bundle already pays for this module, and a schema library is 12 kB it does not
 * need.
 */
export function parseClientErrorReport(value: unknown): ClientErrorReport | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 4) return null;
  if (!keys.every((key) => ["kind", "message", "stack", "route"].includes(key))) return null;

  if (record.kind !== "error" && record.kind !== "unhandledrejection") return null;
  if (typeof record.message !== "string") return null;
  if (record.stack !== null && typeof record.stack !== "string") return null;
  if (typeof record.route !== "string") return null;

  return buildClientErrorReport({
    kind: record.kind,
    message: record.message,
    stack: record.stack,
    route: record.route,
  });
}

export interface ReporterOptions {
  /** Defaults to `window`; a test passes a stub. */
  target?: Pick<Window, "addEventListener"> & {
    location?: { pathname: string };
  };
  /** Defaults to `fetch`; a test passes a recorder. */
  send?: (report: ClientErrorReport) => void;
}

function describeError(value: unknown): { message: string; stack?: string } {
  if (value instanceof Error) {
    return { message: value.message, stack: value.stack };
  }
  if (typeof value === "string") return { message: value };
  try {
    return { message: JSON.stringify(value) };
  } catch {
    return { message: String(value) };
  }
}

/**
 * Installs the two global handlers. Called once, from `instrumentation-client.ts`.
 *
 * A page that throws in a tight loop must not turn into a request storm, so at
 * most `MAX_CLIENT_REPORTS_PER_PAGE` reports leave a page, and a failure to send
 * is swallowed — reporting must never be the reason something else breaks.
 */
export function installClientErrorReporter(options: ReporterOptions = {}): void {
  const target =
    options.target ??
    (typeof window === "undefined" ? undefined : (window as unknown as ReporterOptions["target"]));
  if (!target) return;

  let sent = 0;
  const route = target.location?.pathname ?? "/";

  const report = (kind: ClientErrorKind, error: unknown) => {
    if (sent >= MAX_CLIENT_REPORTS_PER_PAGE) return;
    const described = describeError(error);
    const body = buildClientErrorReport({
      kind,
      message: described.message,
      stack: described.stack,
      route,
    });
    if (!body) return;
    sent += 1;
    if (options.send) {
      options.send(body);
      return;
    }
    // Fire-and-forget, same-origin, and keepalive so an error on unload still
    // leaves. A rejected promise is the browser being offline; nothing to do.
    try {
      void fetch(CLIENT_ERROR_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        keepalive: true,
      }).catch(() => {});
    } catch {
      // fetch can throw synchronously in exotic environments; ignore.
    }
  };

  target.addEventListener("error", (event) => {
    report("error", (event as ErrorEvent).error ?? (event as ErrorEvent).message);
  });

  target.addEventListener("unhandledrejection", (event) => {
    report("unhandledrejection", (event as PromiseRejectionEvent).reason);
  });
}
