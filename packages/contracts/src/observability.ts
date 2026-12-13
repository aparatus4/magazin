/**
 * Observability primitives shared by the storefront and Medusa (§8.6, §8.7.3 J,
 * §9.9): the one redaction list and the Sentry DSN rule.
 *
 * The subpath exists so both apps import the same implementation instead of
 * each keeping a copy: one sink scrubbing a presigned URL while the other prints
 * it is exactly the drift this package prevents.
 */

export * from "./redact"
export * from "./sentry"
