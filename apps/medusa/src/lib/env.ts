import { z } from "zod"

const PLACEHOLDER_PATTERN =
  /(replace[_-]?me|replace[_-]?with|changeme|supersecret|example\.(com|org|net))/i

export function isPlaceholderValue(value: string | undefined): boolean {
  return typeof value === "string" && PLACEHOLDER_PATTERN.test(value)
}

/**
 * Whether the Resend notification provider will be registered at boot.
 *
 * The one rule, used by `medusa-config.ts` (registration) and by the commission
 * notification subscriber (which must skip, not enqueue a doomed send, while the
 * transport is absent). A live key beside a placeholder sender is *not*
 * configured — the provider is never registered, so an `email` notification
 * would answer "could not find a notification provider" instead of sending.
 */
export type EmailTransportEnv = {
  RESEND_API_KEY?: string | undefined
  RESEND_FROM?: string | undefined
}

export function isEmailTransportConfigured(env: EmailTransportEnv): boolean {
  const key = env.RESEND_API_KEY?.trim()
  const from = env.RESEND_FROM?.trim()

  return Boolean(key && from && !isPlaceholderValue(key) && !isPlaceholderValue(from))
}


const isOrigin = (value: string) => {
  if (!value || value === "*" || value === "null") return false

  try {
    const url = new URL(value)
    if (url.protocol !== "http:" && url.protocol !== "https:") return false
    if (url.pathname !== "/" || url.search || url.hash) return false
    return url.origin === value.replace(/\/$/, "")
  } catch {
    return false
  }
}

const emptyToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value

const optionalString = z.preprocess(emptyToUndefined, z.string().trim().min(1).optional())
const optionalUrl = z.preprocess(emptyToUndefined, z.string().trim().url().optional())
const secret = z.preprocess(emptyToUndefined, z.string().trim().min(32).optional())

const corsList = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .trim()
    .min(1)
    .refine(
      (value) => value.split(",").every((origin) => isOrigin(origin.trim())),
      "must be a comma-separated list of exact http(s) origins (no wildcards, paths, or null)",
    )
    .optional(),
)

export const RuntimeEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),

    DATABASE_URL: optionalString,
    REDIS_URL: optionalString,

    JWT_SECRET: secret,
    COOKIE_SECRET: secret,

    STORE_CORS: corsList,
    ADMIN_CORS: corsList,
    AUTH_CORS: corsList,

    ADMIN_PATH: z.string().trim().startsWith("/").optional(),
    ADMIN_BACKEND_URL: optionalUrl,
    ADMIN_DISABLED: z.preprocess(
      emptyToUndefined,
      z.enum(["true", "false"]).optional(),
    ),

    // Public origin for catalogue renders used by the seed script.
    PUBLIC_ASSET_BASE_URL: optionalUrl,

    STRIPE_API_KEY: optionalString,
    STRIPE_WEBHOOK_SECRET: optionalString,

    R2_PUBLIC_ENDPOINT: optionalUrl,
    R2_PUBLIC_REGION: optionalString,
    R2_PUBLIC_FORCE_PATH_STYLE: z.preprocess(
      emptyToUndefined,
      z.enum(["true", "false"]).optional(),
    ),
    R2_PUBLIC_BUCKET: optionalString,
    R2_PUBLIC_ACCESS_KEY_ID: optionalString,
    R2_PUBLIC_SECRET_ACCESS_KEY: optionalString,
    R2_PUBLIC_URL: optionalUrl,

    R2_PRIVATE_ENDPOINT: optionalUrl,
    R2_PRIVATE_REGION: optionalString,
    R2_UPLOAD_STAGING_BUCKET: optionalString,
    R2_UPLOAD_STAGING_ACCESS_KEY_ID: optionalString,
    R2_UPLOAD_STAGING_SECRET_ACCESS_KEY: optionalString,
    R2_UPLOAD_QUARANTINE_BUCKET: optionalString,
    R2_UPLOAD_QUARANTINE_ACCESS_KEY_ID: optionalString,
    R2_UPLOAD_QUARANTINE_SECRET_ACCESS_KEY: optionalString,
    R2_WORKER_ACCESS_KEY_ID: optionalString,
    R2_WORKER_SECRET_ACCESS_KEY: optionalString,
    R2_DOWNLOAD_SIGNER_ACCESS_KEY_ID: optionalString,
    R2_DOWNLOAD_SIGNER_SECRET_ACCESS_KEY: optionalString,
    UPLOAD_INTENT_SECRET: secret,

    /**
     * The private-media worker's result keyring: `kid=secret[,kid=secret]`.
     * Two entries are a rotation without an outage. Validated structurally by
     * `lib/media/result-auth.ts`, which refuses a short secret or a bad key id.
     */
    MEDIA_RESULT_KEYS: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),

    /**
     * The analysis supervisor's failure-report keyring:
     * `kid=secret[,kid=secret]`. Deliberately a different credential from
     * `MEDIA_RESULT_KEYS`: a key that can settle a media result must not be able
     * to report a parser failure, and vice versa.
     */
    QUOTE_ANALYSIS_FAILURE_KEYS: z.preprocess(
      emptyToUndefined,
      z.string().trim().min(1).optional(),
    ),

    /**
     * The studio's approved option document (§9.7 item 2555, D-46). Optional at
     * boot; a quote create without it is refused `QUOTE_CAPABILITIES_NOT_CONFIGURED`
     * rather than priced against an invented menu. The first real document
     * belongs to the pricing rules (item 2573).
     */
    QUOTE_CAPABILITIES_JSON: z.preprocess(
      emptyToUndefined,
      z.string().trim().min(1).optional(),
    ),

    /**
     * Cloudflare Turnstile secret (§8.7.3 I). Required in production: without it
     * a brand-new account can post briefs unchallenged, and the guard logs that
     * once instead of pretending the check exists.
     */
    TURNSTILE_SECRET_KEY: optionalString,

    RESEND_API_KEY: optionalString,
    RESEND_FROM: optionalString,
    // What the shop calls itself in an email's header, footer and subject. Absent
    // means the brand default in medusa-config.ts; set it only to tell two
    // deployments apart.
    STORE_NAME: optionalString,

    /**
     * Portrait funnel analytics (§9.6 item 2341, D-42). Optional: with any value
     * missing nothing is sent, so a box without analytics behaves exactly like
     * one before this existed. `UMAMI_URL` is the collector on the private
     * network; the website id is created in Umami's own UI.
     */
    UMAMI_URL: optionalString,
    UMAMI_WEBSITE_ID: optionalString,
    UMAMI_HOSTNAME: optionalString,

    /**
     * Error reporting (§9.9). Optional and env-gated: with no DSN the Sentry SDK
     * is never initialised and nothing is sent, so the wiring ships before the
     * owner creates the project. Shape and placeholder rules live in
     * `sentryDsnProblem` (`@forma/contracts/observability`), shared with the
     * storefront so one rule judges both halves.
     */
    SENTRY_DSN: optionalString,
    SENTRY_ENVIRONMENT: optionalString,
  })
  .passthrough()

export type RuntimeEnv = z.infer<typeof RuntimeEnvSchema>

export class EnvValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "EnvValidationError"
  }
}

export function readRuntimeEnv(source: NodeJS.ProcessEnv = process.env): RuntimeEnv {
  const parsed = RuntimeEnvSchema.safeParse(source)

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("\n")

    throw new EnvValidationError(`Invalid Medusa environment:\n${details}`)
  }

  return parsed.data
}

const CORE_REQUIRED = [
  "DATABASE_URL",
  "REDIS_URL",
  "JWT_SECRET",
  "COOKIE_SECRET",
  "STORE_CORS",
  "ADMIN_CORS",
  "AUTH_CORS",
] as const

const PRODUCTION_REQUIRED = [
  "STRIPE_API_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "R2_PUBLIC_ENDPOINT",
  "R2_PUBLIC_BUCKET",
  "R2_PUBLIC_ACCESS_KEY_ID",
  "R2_PUBLIC_SECRET_ACCESS_KEY",
  "R2_PUBLIC_URL",
  "RESEND_API_KEY",
  "RESEND_FROM",
  "MEDIA_RESULT_KEYS",
  "QUOTE_ANALYSIS_FAILURE_KEYS",
  "TURNSTILE_SECRET_KEY",
] as const

/**
 * Validates the variables Medusa needs to boot. Called from medusa-config.ts
 * for every command except `medusa build`, which must work without runtime
 * secrets (CI builds with dummy values).
 */
export function assertRuntimeEnv(env: RuntimeEnv, isProduction = env.NODE_ENV === "production") {
  const missing: string[] = []

  for (const key of CORE_REQUIRED) {
    if (!env[key]) missing.push(key)
  }

  if (isProduction) {
    for (const key of PRODUCTION_REQUIRED) {
      if (!env[key]) missing.push(key)
    }
  }

  if (missing.length > 0) {
    throw new EnvValidationError(
      `Missing required Medusa environment variables: ${[...new Set(missing)].join(", ")}`,
    )
  }

  if (isProduction) {
    const placeholders = Object.entries(env)
      .filter(([, value]) => typeof value === "string" && PLACEHOLDER_PATTERN.test(value))
      .map(([key]) => key)

    if (placeholders.length > 0) {
      throw new EnvValidationError(
        `Placeholder values are not allowed in production: ${[...new Set(placeholders)].join(", ")}`,
      )
    }

    for (const key of ["STORE_CORS", "ADMIN_CORS", "AUTH_CORS"] as const) {
      const value = env[key]
      if (!value) continue

      for (const origin of value.split(",")) {
        if (!origin.trim().startsWith("https://")) {
          throw new EnvValidationError(`${key} must contain HTTPS origins in production`)
        }
      }
    }
  }
}

export function isMedusaBuildCommand(argv: string[] = process.argv): boolean {
  return argv.includes("build")
}
