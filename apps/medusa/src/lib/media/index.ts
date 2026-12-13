import type { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"

import { createBullMediaQueue, DEFAULT_MEDIA_QUEUE_NAME, type MediaQueue } from "./queue"
import { parseResultKeyring, type ResultKeyring } from "./result-auth"
import { createR2MediaStorage, type MediaStorage } from "./storage"
import { isPlaceholderValue } from "../env"

/**
 * Lazily built, container-scoped media services.
 *
 * Two rules encoded here:
 *
 * 1. **Fail closed.** A half-configured private-storage setup (an endpoint but
 *    no quarantine key, say) throws instead of falling back to the staging
 *    bucket or to a no-op. There is no in-process allow path: an upload that
 *    cannot be stored privately must not be accepted.
 * 2. **Replaceable.** Both services are resolved through the container, so the
 *    verification script registers in-memory implementations and exercises the
 *    workflows' real decisions without a bucket or a Redis.
 */

export const MEDIA_STORAGE_KEY = "formaMediaStorage"
export const MEDIA_QUEUE_KEY = "formaMediaQueue"

const built = new WeakMap<object, { storage?: MediaStorage; queue?: MediaQueue }>()
const cacheFor = (container: MedusaContainer) => {
  const key = container as unknown as object
  let entry = built.get(key)
  if (!entry) {
    entry = {}
    built.set(key, entry)
  }
  return entry
}

/**
 * Injection seam for the verification script (and, later, HTTP tests).
 *
 * It is a plain module-level assignment rather than container registration
 * because the Medusa container does not expose awilix's `asValue` through its
 * public utils. Nothing in a request path may call this: it exists so the
 * pipeline can be proven against an in-memory bucket and queue instead of a
 * live R2 account and a live Redis.
 */
type MediaOverrides = {
  storage?: MediaStorage
  queue?: MediaQueue
  intentSecret?: string
}

let injected: MediaOverrides = {}

export function injectMediaServices(overrides: MediaOverrides): void {
  injected = overrides
}

export function clearInjectedMediaServices(): void {
  injected = {}
}

function preexisting<T>(container: MedusaContainer, key: string): T | undefined {
  try {
    return container.resolve(key, { allowUnregistered: true }) as T
  } catch {
    return undefined
  }
}

function notConfigured(detail: string): never {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, `MEDIA_NOT_CONFIGURED: ${detail}`)
}

const PRIVATE_ENV_KEYS = [
  "R2_PRIVATE_ENDPOINT",
  "R2_UPLOAD_STAGING_BUCKET",
  "R2_UPLOAD_STAGING_ACCESS_KEY_ID",
  "R2_UPLOAD_STAGING_SECRET_ACCESS_KEY",
  "R2_UPLOAD_QUARANTINE_BUCKET",
  "R2_UPLOAD_QUARANTINE_ACCESS_KEY_ID",
  "R2_UPLOAD_QUARANTINE_SECRET_ACCESS_KEY",
  "UPLOAD_INTENT_SECRET",
] as const

export type PrivateMediaConfig = {
  storage: {
    endpoint: string
    region: string
    stagingBucket: string
    stagingAccessKeyId: string
    stagingSecretAccessKey: string
    quarantineBucket: string
    quarantineAccessKeyId: string
    quarantineSecretAccessKey: string
  }
  intentSecret: string
  redisUrl: string
  queueName: string
}

/**
 * The queue's Redis, which is a different instance from the workflow one.
 *
 * `MEDIA_REDIS_URL` names it (`valkey-queue` on the app box), so a worker bug
 * cannot touch workflow state — the reason the compose file runs two Valkeys.
 * `REDIS_URL` is the fallback for a single-Redis deployment and for the dev
 * stack, where both share one instance. On 2026-12-12 the producer read
 * `REDIS_URL` only and therefore enqueued into `valkey` while the worker
 * consumed from `valkey-queue`: the deploy was green and nothing processed.
 */
export function readPrivateMediaConfig(
  source: NodeJS.ProcessEnv = process.env
): PrivateMediaConfig {
  const missing = PRIVATE_ENV_KEYS.filter((key) => {
    const value = source[key]
    return !value || value.trim() === "" || isPlaceholderValue(value)
  })
  if (missing.length > 0) notConfigured(`missing or placeholder ${missing.join(", ")}`)

  const redisUrl = (source.MEDIA_REDIS_URL ?? "").trim() || source.REDIS_URL
  if (!redisUrl) notConfigured("missing MEDIA_REDIS_URL and REDIS_URL")

  const value = (key: (typeof PRIVATE_ENV_KEYS)[number]) => (source[key] as string).trim()

  return {
    storage: {
      endpoint: value("R2_PRIVATE_ENDPOINT"),
      region: (source.R2_PRIVATE_REGION ?? "auto").trim() || "auto",
      stagingBucket: value("R2_UPLOAD_STAGING_BUCKET"),
      stagingAccessKeyId: value("R2_UPLOAD_STAGING_ACCESS_KEY_ID"),
      stagingSecretAccessKey: value("R2_UPLOAD_STAGING_SECRET_ACCESS_KEY"),
      quarantineBucket: value("R2_UPLOAD_QUARANTINE_BUCKET"),
      quarantineAccessKeyId: value("R2_UPLOAD_QUARANTINE_ACCESS_KEY_ID"),
      quarantineSecretAccessKey: value("R2_UPLOAD_QUARANTINE_SECRET_ACCESS_KEY"),
    },
    intentSecret: value("UPLOAD_INTENT_SECRET"),
    redisUrl,
    queueName: (source.QUEUE_NAME ?? DEFAULT_MEDIA_QUEUE_NAME).trim() || DEFAULT_MEDIA_QUEUE_NAME,
  }
}

export function resolveMediaStorage(container: MedusaContainer): MediaStorage {
  const override = injected.storage ?? preexisting<MediaStorage>(container, MEDIA_STORAGE_KEY)
  if (override) return override

  const cache = cacheFor(container)
  if (!cache.storage) cache.storage = createR2MediaStorage(readPrivateMediaConfig().storage)
  return cache.storage
}

export function resolveMediaQueue(container: MedusaContainer): MediaQueue {
  const override = injected.queue ?? preexisting<MediaQueue>(container, MEDIA_QUEUE_KEY)
  if (override) return override

  const cache = cacheFor(container)
  if (!cache.queue) {
    const config = readPrivateMediaConfig()
    cache.queue = createBullMediaQueue({ redisUrl: config.redisUrl, queueName: config.queueName })
  }
  return cache.queue
}

/**
 * The worker's result-keyring (`kid=secret[,kid=secret]`).
 *
 * Fail closed and never echo a value: a missing or malformed keyring throws
 * `MEDIA_NOT_CONFIGURED`, which the route answers as a 503 — the sink must not
 * accept an unsigned result just because the deployment forgot the secret, and
 * the worker's own retry is what recovers once the secret is in place.
 */
export function resolveMediaResultKeyring(): ResultKeyring {
  const raw = process.env.MEDIA_RESULT_KEYS?.trim()
  if (!raw || isPlaceholderValue(raw)) notConfigured("missing MEDIA_RESULT_KEYS")
  const { keyring, issues } = parseResultKeyring(raw)
  if (issues.length > 0) notConfigured(`invalid MEDIA_RESULT_KEYS (${issues.join("; ")})`)
  if (keyring.size === 0) notConfigured("missing MEDIA_RESULT_KEYS")
  return keyring
}

export function resolveIntentSecret(container: MedusaContainer): string {
  if (injected.intentSecret) return injected.intentSecret
  // The container key exists for the same reason as the storage one.
  const override = preexisting<{ secret: string }>(container, "formaIntentSecret")
  if (override?.secret) return override.secret
  return readPrivateMediaConfig().intentSecret
}
