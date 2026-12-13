import { z } from "zod"

/**
 * Worker configuration is read once at boot and never re-read at request time.
 *
 * Rules:
 * - Only the variables this service needs are read; anything else is ignored.
 * - Error messages name the variable and the rule, never the value.
 * - A production start requires TLS to Redis (`rediss://`), because the queue
 *   carries customer asset identifiers.
 */

const nonEmpty = z.string().trim().min(1)
/**
 * `https` anywhere, or plain `http` on loopback — the same rule the upload
 * contract applies to a presigned PUT (`packages/contracts/src/commission.ts`).
 *
 * The dev S3 stand-in is `http://127.0.0.1:9100` (`apps/medusa/DEV-STORAGE.md`),
 * and a worker that cannot read it cannot be exercised locally at all. Loopback
 * is not a production exemption: `parseWorkerEnv` refuses a non-https endpoint
 * when `NODE_ENV` is production, so this widens the dev surface only.
 */
const httpOnLoopback = (what: string) =>
  z
    .string()
    .trim()
    .min(1)
    .refine((value) => {
      try {
        const url = new URL(value)
        if (url.protocol === "https:") return true
        return (
          url.protocol === "http:" &&
          ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
        )
      } catch {
        return false
      }
    }, `${what} must be https, or http on loopback`)
const redisUrl = z
  .string()
  .trim()
  .refine((value) => /^rediss?:\/\//.test(value), "must be a redis:// or rediss:// URL")
/**
 * Is this a host that cannot leave a private network?
 *
 * Loopback, an RFC1918 address, or a single-label name (a compose service such as
 * `valkey-queue` or `medusa`). A single label has no dot, so a public hostname can
 * never match it.
 */
function isInternalHost(hostname: string): boolean {
  if (["127.0.0.1", "localhost", "[::1]"].includes(hostname)) return true
  if (/^10\./.test(hostname)) return true
  if (/^192\.168\./.test(hostname)) return true
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(hostname)) return true
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(hostname)
}

/** `redis://` or `rediss://`, and the host it points at. */
function redisParts(value: string): { secure: boolean; internal: boolean } | null {
  try {
    const url = new URL(value)
    if (url.protocol !== "redis:" && url.protocol !== "rediss:") return null
    return { secure: url.protocol === "rediss:", internal: isInternalHost(url.hostname) }
  } catch {
    return null
  }
}
/**
 * `https` anywhere, or plain `http` to an **internal** host: loopback, an RFC1918
 * address, or a single-label name (a compose service such as `medusa`).
 *
 * The result sink is the case this exists for. `docker-compose.sandbox.yml`
 * always addressed it as `http://${APP_PRIVATE_IP}:9000`, and the app box uses
 * `http://medusa:9000`; both are plain http in production, inside a private
 * network, and the earlier loopback-only rule made the worker refuse to boot
 * (measured on 2026-12-12: `boot.invalid_environment`, restart loop). A public
 * http sink is still refused, which is the property that matters.
 */
const internalUrl = z
  .string()
  .trim()
  .min(1)
  .refine((value) => {
    try {
      const url = new URL(value)
      if (url.protocol === "https:") return true
      if (url.protocol !== "http:") return false
      return isInternalHost(url.hostname)
    } catch {
      return false
    }
  }, "must be https, or http to a loopback, private or single-label host")
const resultUrl = internalUrl
const bucketName = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, "must be a valid bucket name")

export const WorkerEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  REDIS_URL: redisUrl,
  QUEUE_NAME: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{2,63}$/)
    .default("forma-private-media-quarantine"),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
  R2_PRIVATE_ENDPOINT: httpOnLoopback("the storage endpoint"),
  R2_PRIVATE_REGION: nonEmpty.default("auto"),
  R2_UPLOAD_QUARANTINE_BUCKET: bucketName,
  R2_WORKER_ACCESS_KEY_ID: nonEmpty,
  R2_WORKER_SECRET_ACCESS_KEY: nonEmpty,
  // Result sink (PLAN.md §8.7.3 E9). The worker holds one rotating key; Medusa
  // keeps the keyring, so rotating is a Medusa deploy plus a worker restart.
  MEDUSA_RESULT_URL: resultUrl,
  MEDIA_RESULT_KEY_ID: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{1,32}$/, "must be 1-32 of A-Za-z0-9_-"),
  MEDIA_RESULT_SECRET: z
    .string()
    .trim()
    .min(32, "must be at least 32 characters")
    .refine((value) => !/\s/.test(value), "must not contain whitespace"),
  MEDIA_RESULT_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(30_000).default(10_000),
  CLAMAV_HOST: nonEmpty.default("127.0.0.1"),
  CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
  CLAMAV_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(30_000).default(10_000),

  /* --------------------------------------------------------------------- *
   * Mesh parser (PLAN.md §9.7 items 2567/2568).
   *
   * All of it is optional: a deployment that only scans photographs keeps
   * booting. Setting QUOTE_REDIS_URL turns the mesh consumer on, and the
   * refinement below then demands the rest — a half-configured mesh pipeline
   * would accept jobs it can never report on.
   * --------------------------------------------------------------------- */

  /**
   * The quote analysis queue. It must be an instance Medusa's producer can also
   * reach — Medusa reads the same variable name (D-53) — and a split deployment
   * sets it on both sides; unset, both use the media worker's queue instance.
   */
  QUOTE_REDIS_URL: redisUrl.optional(),
  /** `/internal/custom/quotes/analysis-results` on the app box. */
  QUOTE_RESULT_URL: resultUrl.optional(),
  /** `/internal/custom/quotes/analysis-failures`; a separate keyring. */
  QUOTE_FAILURE_URL: resultUrl.optional(),
  QUOTE_RESULT_KEY_ID: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{1,32}$/, "must be 1-32 of A-Za-z0-9_-")
    .optional(),
  QUOTE_RESULT_SECRET: z
    .string()
    .trim()
    .min(32, "must be at least 32 characters")
    .refine((value) => !/\s/.test(value), "must not contain whitespace")
    .optional(),
  /** `/internal/custom/quotes/analysis-failures`; a separate keyring. */
  QUOTE_FAILURE_KEY_ID: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{1,32}$/, "must be 1-32 of A-Za-z0-9_-")
    .optional(),
  QUOTE_FAILURE_SECRET: z
    .string()
    .trim()
    .min(32, "must be at least 32 characters")
    .refine((value) => !/\s/.test(value), "must not contain whitespace")
    .optional(),
  /**
   * `direct` spawns the interpreter with no kernel isolation and is refused in
   * production. `runsc` is the deployment mode: the parse is executed by the
   * host-level runner on the sandbox box (item 2568).
   */
  PARSER_SANDBOX_MODE: z.enum(["direct", "runsc"]).default("direct"),
  /**
   * The runner's authenticated private-network channel. Required whenever
   * `PARSER_SANDBOX_MODE=runsc`; a public http origin is still refused by
   * `internalUrl`, because the runner must not be reachable from the internet.
   */
  PARSER_RUNNER_URL: internalUrl.optional(),
  PARSER_RUNNER_SECRET: z
    .string()
    .trim()
    .min(32, "must be at least 32 characters")
    .refine((value) => !/\s/.test(value), "must not contain whitespace")
    .optional(),
  /** The parser's own wall clock, under the supervisor's kill at the same value. */
  PARSER_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(60_000),
  /** `python3` in the image, or the parser venv's interpreter in development. */
  PARSER_PYTHON: nonEmpty.default("python3"),
}).superRefine((env, context) => {
  if (!env.QUOTE_REDIS_URL) return

  const required = [
    "QUOTE_RESULT_URL",
    "QUOTE_FAILURE_URL",
    "QUOTE_RESULT_KEY_ID",
    "QUOTE_RESULT_SECRET",
    "QUOTE_FAILURE_KEY_ID",
    "QUOTE_FAILURE_SECRET",
  ] as const
  for (const key of required) {
    if (!env[key]) {
      context.addIssue({
        code: "custom",
        path: [key],
        message: "is required when QUOTE_REDIS_URL enables the mesh consumer",
      })
    }
  }

  // An unisolated parser must never accept a customer file in production
  // (§9.7 item 2568). runsc is the deployment mode; a runsc deployment must
  // name the runner it will use, or it would boot and fail every parse.
  if (env.NODE_ENV === "production" && env.PARSER_SANDBOX_MODE === "direct") {
    context.addIssue({
      code: "custom",
      path: ["PARSER_SANDBOX_MODE"],
      message: "production requires runsc isolation for the mesh parser",
    })
  }
  if (env.PARSER_SANDBOX_MODE === "runsc") {
    for (const key of ["PARSER_RUNNER_URL", "PARSER_RUNNER_SECRET"] as const) {
      if (!env[key]) {
        context.addIssue({
          code: "custom",
          path: [key],
          message: "is required when PARSER_SANDBOX_MODE=runsc",
        })
      }
    }
  }
})

export type WorkerEnv = Readonly<z.infer<typeof WorkerEnvSchema>>

export class WorkerEnvError extends Error {
  readonly issues: readonly string[]

  constructor(issues: string[]) {
    super(`Invalid private-media-worker environment: ${issues.join("; ")}`)
    this.name = "WorkerEnvError"
    this.issues = issues
  }
}

/**
 * Pure parser so the rules can be unit-tested without touching `process.env`.
 * Values are never echoed back in the error.
 */
export function parseWorkerEnv(source: Record<string, string | undefined>): WorkerEnv {
  const picked: Record<string, string> = {}
  for (const key of Object.keys(WorkerEnvSchema.shape)) {
    const value = source[key]
    if (value === undefined || value.trim() === "") continue
    picked[key] = value
  }

  const parsed = WorkerEnvSchema.safeParse(picked)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => {
      const path = issue.path.join(".") || "(root)"
      return `${path}: ${issue.message}`
    })
    throw new WorkerEnvError(issues)
  }

  if (parsed.data.NODE_ENV === "production") {
    const redis = redisParts(parsed.data.REDIS_URL)
    if (!redis?.secure && !redis?.internal) {
      throw new WorkerEnvError([
        "REDIS_URL: production requires rediss:// unless the host is internal (loopback, RFC1918 or a compose service)",
      ])
    }
  }

  // Loopback http is for the development gateway only. A production worker that
  // read private objects over plaintext would leak them one hop before the
  // scanner had a chance to reject them.
  if (
    parsed.data.NODE_ENV === "production" &&
    !parsed.data.R2_PRIVATE_ENDPOINT.startsWith("https://")
  ) {
    throw new WorkerEnvError([
      "R2_PRIVATE_ENDPOINT: production requires https (loopback http is the development gateway)",
    ])
  }

  // The parse queue carries a quarantined object key (D-52), so a plaintext
  // Redis there is the same defect in a second place — unless it is internal.
  if (parsed.data.NODE_ENV === "production" && parsed.data.QUOTE_REDIS_URL) {
    const quoteRedis = redisParts(parsed.data.QUOTE_REDIS_URL)
    if (!quoteRedis?.secure && !quoteRedis?.internal) {
      throw new WorkerEnvError([
        "QUOTE_REDIS_URL: production requires rediss:// unless the host is internal (loopback, RFC1918 or a compose service)",
      ])
    }
  }

  return Object.freeze(parsed.data)
}

/** Server-side accessor. Only call this from the entry point, never from a test. */
export function getWorkerEnv(source: Record<string, string | undefined> = process.env): WorkerEnv {
  return parseWorkerEnv(source)
}
