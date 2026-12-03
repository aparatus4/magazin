export type CmsEnv = {
  DATABASE_URL: string
  PAYLOAD_SECRET: string
  CMS_PUBLIC_URL: string
  /** Storefront origin that accepts the signed content-revalidation webhook. */
  STOREFRONT_REVALIDATE_URL?: string
  /** Shared HMAC secret for `POST /api/revalidate`; at least 32 characters. */
  REVALIDATE_SECRET?: string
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
 * CMS_ALLOW_INSECURE_ENV=1 is an escape hatch for CI builds only. It permits
 * placeholder/dummy values and loopback HTTP in a production build, but missing
 * values, malformed URLs, and missing/too-short secrets still fail. Never set it
 * in a deployed environment.
 */
export const parseCmsEnv = (raw: NodeJS.ProcessEnv): CmsEnv => {
  const nodeEnv = raw.NODE_ENV ?? "development"
  const isProduction = nodeEnv === "production"
  const allowInsecure = raw.CMS_ALLOW_INSECURE_ENV === "1"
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
      else if (!isProduction) warnings.push(issue)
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
      else if (!isProduction) warnings.push(issue)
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
      else if (!isProduction) warnings.push(issue)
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
    console.warn(`Warning: ${variable} ${reason}. This is allowed only outside production.`)
  }

  return {
    DATABASE_URL: databaseUrl as string,
    PAYLOAD_SECRET: payloadSecret as string,
    CMS_PUBLIC_URL: parsePublicUrl(publicUrl as string, isProduction, allowInsecure).value as string,
    STOREFRONT_REVALIDATE_URL: revalidateOrigin,
    REVALIDATE_SECRET: revalidateSecret,
  }
}

export const cmsEnv = () => parseCmsEnv(process.env)
