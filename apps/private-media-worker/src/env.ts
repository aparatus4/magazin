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
const httpsUrl = z
  .string()
  .trim()
  .min(1)
  .refine((value) => {
    try {
      return new URL(value).protocol === "https:"
    } catch {
      return false
    }
  }, "must be an https URL")
const redisUrl = z
  .string()
  .trim()
  .refine((value) => /^rediss?:\/\//.test(value), "must be a redis:// or rediss:// URL")
/**
 * The result sink is https everywhere, or plain http on loopback for a local
 * Medusa. The same rule the upload contract applies to a presigned PUT: a
 * loopback dev server is not a production exemption, and the Medusa side refuses
 * a non-HTTPS upload URL when `NODE_ENV=production`.
 */
const resultUrl = z
  .string()
  .trim()
  .min(1)
  .refine((value) => {
    try {
      const url = new URL(value)
      if (url.protocol === "https:") return true
      return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    } catch {
      return false
    }
  }, "must be an https URL, or http on loopback")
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
  R2_PRIVATE_ENDPOINT: httpsUrl,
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

  if (parsed.data.NODE_ENV === "production" && !parsed.data.REDIS_URL.startsWith("rediss://")) {
    throw new WorkerEnvError(["REDIS_URL: production requires rediss:// (the queue carries asset identifiers)"])
  }

  return Object.freeze(parsed.data)
}

/** Server-side accessor. Only call this from the entry point, never from a test. */
export function getWorkerEnv(source: Record<string, string | undefined> = process.env): WorkerEnv {
  return parseWorkerEnv(source)
}
