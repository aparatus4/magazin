import { readRuntimeEnv } from "./src/lib/env"
import { initSentry } from "./src/lib/observability/sentry"

/**
 * Medusa's instrumentation hook (§8.6, §9.9).
 *
 * `medusa start` imports this file and calls `register()` once, before the API
 * accepts a request. The deploy runs `medusa start`, so production gets it; the
 * command runner (`medusa exec`, which every verifier uses) does not call it,
 * which is why the verifiers stay silent and the unit tests initialise what they
 * need themselves.
 *
 * Error monitoring is env-gated: no `SENTRY_DSN` means `initSentry` returns
 * false, the SDK is never initialised and nothing is sent. `register` must not
 * throw — a monitoring misconfiguration may not stop a shop from booting.
 */
export function register(): void {
  try {
    initSentry(readRuntimeEnv())
  } catch {
    // A missing or invalid environment fails earlier in `medusa-config.ts`;
    // this hook never becomes the thing that takes the backend down.
  }
}
