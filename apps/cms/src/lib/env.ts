export type CmsEnv = {
  DATABASE_URL: string
  PAYLOAD_SECRET: string
  CMS_PUBLIC_URL: string
  /** Storefront origin that accepts the signed content-revalidation webhook. */
  STOREFRONT_REVALIDATE_URL?: string
  /** Shared HMAC secret for `POST /api/revalidate`; at least 32 characters. */
  REVALIDATE_SECRET?: string
}

/**
 * Where the environment is read from. `next build` runs with
 * NODE_ENV=production but holds no deployment configuration, so a build must
 * not be validated as a deployment: nothing it reads is baked into the output
 * (every CMS route is dynamic, and `PAYLOAD_SECRET`/`DATABASE_URL` are read
 * again by `next start`), while requiring them at build time makes a clean
 * checkout or a laptop unable to build at all.
 *
 * This is the same signal `apps/storefront/src/lib/env/index.ts` reads
 * (`isBuildPhase()`), with stricter rules: the storefront maps the phase to its
 * development mode wholesale, while a CMS build keeps every structural check
 * and relaxes only the deployment values. `runtime` is the default, so any
 * caller that does not say otherwise — and every production server, which has
 * no NEXT_PHASE — keeps the strict deployment rules and fails closed.
 */
export type CmsEnvMode = "build" | "runtime"

/**
 * Options for `parseCmsEnv`. `mode` says where the environment is being read
 * (`build` for `next build`, `runtime` otherwise) and `assumeProduction` says
 * "validate this as a production deployment whatever this shell believes" —
 * the deployment gate's switch, because a bare `node` process has no
 * NODE_ENV and would otherwise be validated as a development environment.
 * `next start` needs neither: it sets NODE_ENV=production itself.
 */
export type ParseCmsEnvOptions = {
  mode?: CmsEnvMode
  assumeProduction?: boolean
}

type EnvIssue = {
  variable: string
  reason: string
}

const PLACEHOLDER_MARKERS = [
  "changeme",
  "change-me",
  "placeholder",
  "example",
  "your-",
  "dummy",
  "ci-only",
  "test-secret",
  "secret-here",
  "replace_",
  "replace-",
] as const

const isPlaceholderValue = (value: string) => {
  const normalized = value.toLowerCase()
  return PLACEHOLDER_MARKERS.some((marker) => normalized.includes(marker))
}

const isRepeatedSingleCharacter = (value: string) => /^(.)\1+$/.test(value)

const isLoopbackHttpUrl = (url: URL) =>
  url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")

const parsePublicUrl = (value: string, isProduction: boolean, allowInsecure: boolean) => {
  let url: URL

  try {
    url = new URL(value)
  } catch {
    return { error: "must be an absolute http(s) URL" }
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { error: "must use http or https" }
  }

  if (!url.hostname || url.username || url.password || /[?#]/.test(value)) {
    return { error: "must be an origin without credentials, query, or hash" }
  }

  if (url.pathname !== "/") {
    return { error: "must not include a path" }
  }

  if (url.protocol === "http:") {
    if (isProduction && !allowInsecure) {
      return { error: "must use https in production" }
    }

    if (!isLoopbackHttpUrl(url)) {
      return { error: "http is only allowed for localhost or 127.0.0.1" }
    }
  }

  return { value: url.origin }
}

export class CmsEnvValidationError extends Error {
  readonly issues: EnvIssue[]

  constructor(issues: EnvIssue[]) {
    const details = issues.map(({ variable, reason }) => `- ${variable}: ${reason}`).join("\n")
    super(`Invalid CMS environment:\n${details}`)
    this.name = "CmsEnvValidationError"
    this.issues = issues
  }
}

export const isPlaceholderEnvValue = isPlaceholderValue

/**
 * Side-effect-free CMS environment validation. Nothing is read from process.env
 * until parseCmsEnv or cmsEnv is called.
 *
 * `mode` decides whether the deployment transport and placeholder rules apply.
 * A `build` relaxes exactly what CMS_ALLOW_INSECURE_ENV=1 relaxes — placeholder
 * values and a loopback HTTP origin, both reported as warnings — while every
 * structural check stays: missing values, malformed URLs and a short secret
 * still fail a build. `runtime` (the default) is strict.
 *
 * CMS_ALLOW_INSECURE_ENV=1 remains the explicit escape hatch for a
 * non-deployment start. It permits placeholder/dummy values and loopback HTTP
 * in a production build, but missing values, malformed URLs, and
 * missing/too-short secrets still fail. Never set it in a deployed
 * environment.
 */
export const parseCmsEnv = (raw: NodeJS.ProcessEnv, options: ParseCmsEnvOptions = {}): CmsEnv => {
  const nodeEnv = raw.NODE_ENV ?? "development"
  const isBuild = options.mode === "build"
  const isProduction = (options.assumeProduction ?? nodeEnv === "production") && !isBuild
  const allowInsecure = raw.CMS_ALLOW_INSECURE_ENV === "1" || isBuild
  const issues: EnvIssue[] = []
  const warnings: EnvIssue[] = []

  const databaseUrl = raw.DATABASE_URL
  if (!databaseUrl) {
    issues.push({ variable: "DATABASE_URL", reason: "is required" })
  } else {
    try {
      const url = new URL(databaseUrl)
      if (!url.hostname) {
        issues.push({ variable: "DATABASE_URL", reason: "must be a valid PostgreSQL URL" })
      } else if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
        issues.push({
          variable: "DATABASE_URL",
          reason: "must use the postgres:// or postgresql:// protocol",
        })
      }
    } catch {
      issues.push({ variable: "DATABASE_URL", reason: "must be a valid PostgreSQL URL" })
    }

    if (isPlaceholderValue(databaseUrl)) {
      const issue = { variable: "DATABASE_URL", reason: "contains a placeholder value" }
      if (isProduction && !allowInsecure) issues.push(issue)
      else warnings.push(issue)
    }
  }

  const payloadSecret = raw.PAYLOAD_SECRET
  if (!payloadSecret) {
    issues.push({ variable: "PAYLOAD_SECRET", reason: "is required" })
  } else {
    if (payloadSecret.length < 32) {
      issues.push({ variable: "PAYLOAD_SECRET", reason: "must be at least 32 characters" })
    }

    if (isPlaceholderValue(payloadSecret) || isRepeatedSingleCharacter(payloadSecret)) {
      const issue = { variable: "PAYLOAD_SECRET", reason: "contains a placeholder or repeated character" }
      if (isProduction && !allowInsecure) issues.push(issue)
      else warnings.push(issue)
    }
  }

  const publicUrl = raw.CMS_PUBLIC_URL
  if (!publicUrl) {
    issues.push({ variable: "CMS_PUBLIC_URL", reason: "is required" })
  } else {
    const result = parsePublicUrl(publicUrl, isProduction, allowInsecure)
    if (result.error) {
      issues.push({ variable: "CMS_PUBLIC_URL", reason: result.error })
    }

    if (isPlaceholderValue(publicUrl)) {
      const issue = { variable: "CMS_PUBLIC_URL", reason: "contains a placeholder value" }
      if (isProduction && !allowInsecure) issues.push(issue)
      else warnings.push(issue)
    }
  }

  let revalidateOrigin: string | undefined
  const revalidateUrl = raw.STOREFRONT_REVALIDATE_URL
  if (revalidateUrl) {
    const result = parsePublicUrl(revalidateUrl, isProduction, allowInsecure)
    if (result.error) {
      issues.push({ variable: "STOREFRONT_REVALIDATE_URL", reason: result.error })
    } else {
      revalidateOrigin = result.value
    }
  }

  const revalidateSecret = raw.REVALIDATE_SECRET
  if (revalidateSecret && revalidateSecret.length < 32) {
    issues.push({
      variable: "REVALIDATE_SECRET",
      reason: "must be at least 32 characters",
    })
  }

  if (issues.length > 0) {
    throw new CmsEnvValidationError(issues)
  }

  for (const { variable, reason } of warnings) {
    console.warn(
      `Warning: ${variable} ${reason}. Accepted for a build, a non-production start, or because CMS_ALLOW_INSECURE_ENV=1 is set; a production server refuses it.`
    )
  }

  return {
    DATABASE_URL: databaseUrl as string,
    PAYLOAD_SECRET: payloadSecret as string,
    CMS_PUBLIC_URL: parsePublicUrl(publicUrl as string, isProduction, allowInsecure).value as string,
    STOREFRONT_REVALIDATE_URL: revalidateOrigin,
    REVALIDATE_SECRET: revalidateSecret,
  }
}

/**
 * `next build` sets NEXT_PHASE=phase-production-build; `next start` and
 * `next dev` do not. Reading the phase is the only thing this module takes
 * from process.env besides the values themselves, and it stays private so
 * callers take a mode instead of branching on the phase.
 */
const isBuildPhase = () => process.env.NEXT_PHASE === "phase-production-build"

export const cmsEnv = () => parseCmsEnv(process.env, { mode: isBuildPhase() ? "build" : "runtime" })
