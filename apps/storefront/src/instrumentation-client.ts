/**
 * Browser error reporting (§8.6, §9.9).
 *
 * Installed before hydration, and deliberately tiny: two global listeners that
 * post a bounded JSON body to this site's own `/api/errors`. There is no
 * third-party SDK in the browser and no public Sentry DSN — the server side
 * validates, scrubs and forwards, and the whole client cost is a few kilobytes
 * of first-party code instead of a 143 kB gzip chunk.
 *
 * Nothing is decided here: the route answers `202` when no Sentry project is
 * configured, so a checkout without a DSN behaves exactly as before while still
 * keeping the code path identical to production.
 */
import { installClientErrorReporter } from "@/lib/observability/client-error";

installClientErrorReporter();
