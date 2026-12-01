import type { MedusaContainer } from "@medusajs/framework/types"
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3"
import { getSignedUrl } from "@aws-sdk/s3-request-presigner"

import { isPlaceholderValue } from "../env"

/**
 * Short-lived reads of private objects for authorized staff (§8.7.3 A3, C).
 *
 * This is deliberately **not** part of `MediaStorage`. The storage adapter holds
 * the two write credentials (staging signer, quarantine writer) and its
 * interface has `read`/`put`/`remove` — a signing credential that can mint a GET
 * URL is a different privilege, and the plan names it as its own key
 * (`R2_DOWNLOAD_SIGNER_*`) so that compromising the upload path does not hand
 * out downloads of everybody's portraits.
 *
 * The signer fails closed: no configuration, no URL. There is no fallback to the
 * quarantine writer key, because "the bucket is the same" is exactly the
 * reasoning that turns one leaked credential into a full read grant.
 *
 * TTL is 300 s — the ceiling §8.7.3 T-02/R-2 accepts for a presigned GET. A URL
 * is never logged here and never persisted: the route that uses it answers JSON
 * with `no-store`, and the caller is the staff browser that asked for it.
 */

export const PREVIEW_URL_TTL_SECONDS = 300

export type MediaDownloadSigner = {
  signGet(input: {
    key: string
    expiresInSeconds?: number
  }): Promise<{ url: string; expiresAt: Date }>
}

export type PrivateDownloadSignerConfig = {
  endpoint: string
  region: string
  /** Previews are signed out of the quarantine bucket: that is where verified bytes live. */
  bucket: string
  accessKeyId: string
  secretAccessKey: string
}

export class MediaSignerNotConfiguredError extends Error {
  constructor(detail: string) {
    // The detail names missing *variables*, never values.
    super(`MEDIA_NOT_CONFIGURED: ${detail}`)
    this.name = "MediaSignerNotConfiguredError"
  }
}

const SIGNER_ENV_KEYS = [
  "R2_PRIVATE_ENDPOINT",
  "R2_UPLOAD_QUARANTINE_BUCKET",
  "R2_DOWNLOAD_SIGNER_ACCESS_KEY_ID",
  "R2_DOWNLOAD_SIGNER_SECRET_ACCESS_KEY",
] as const

/**
 * The signer's own environment slice, or `null` when it is not provisioned.
 *
 * `null` (rather than a throw) is what lets the preview route answer a coded
 * 503 instead of a stack trace: "no private buckets in this checkout" is a
 * deployment state, not a crash.
 */
export function readPrivateDownloadSignerConfig(
  source: NodeJS.ProcessEnv = process.env
): PrivateDownloadSignerConfig | null {
  const missing = SIGNER_ENV_KEYS.filter((key) => {
    const value = source[key]
    return !value || value.trim() === "" || isPlaceholderValue(value)
  })
  if (missing.length > 0) return null

  const read = (key: (typeof SIGNER_ENV_KEYS)[number]) => (source[key] as string).trim()

  return {
    endpoint: read("R2_PRIVATE_ENDPOINT"),
    region: (source.R2_PRIVATE_REGION ?? "auto").trim() || "auto",
    bucket: read("R2_UPLOAD_QUARANTINE_BUCKET"),
    accessKeyId: read("R2_DOWNLOAD_SIGNER_ACCESS_KEY_ID"),
    secretAccessKey: read("R2_DOWNLOAD_SIGNER_SECRET_ACCESS_KEY"),
  }
}

export function createR2DownloadSigner(
  config: PrivateDownloadSignerConfig
): MediaDownloadSigner {
  const client = new S3Client({
    region: config.region || "auto",
    endpoint: config.endpoint,
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  })

  return {
    async signGet(input) {
      const expiresInSeconds = Math.min(
        Math.max(input.expiresInSeconds ?? PREVIEW_URL_TTL_SECONDS, 30),
        PREVIEW_URL_TTL_SECONDS
      )
      const url = await getSignedUrl(
        client,
        new GetObjectCommand({ Bucket: config.bucket, Key: input.key }),
        { expiresIn: expiresInSeconds }
      )
      return {
        url,
        expiresAt: new Date(Date.now() + expiresInSeconds * 1000),
      }
    },
  }
}

/**
 * Injection seam, the same shape as `injectMediaServices`.
 *
 * It exists so an HTTP verifier can prove the authorization half of the preview
 * route (401/403/404/409 ordering, `no-store` headers, no key in the body)
 * against an in-memory signer while the real R2 credentials stay absent. The
 * honest gap — "no URL was ever minted by R2" — stays visible in the plan.
 */
export const MEDIA_DOWNLOAD_SIGNER_KEY = "formaMediaDownloadSigner"

let injectedSigner: MediaDownloadSigner | null = null

export function injectMediaDownloadSigner(signer: MediaDownloadSigner | null): void {
  injectedSigner = signer
}

export function resolveMediaDownloadSigner(
  container: MedusaContainer
): MediaDownloadSigner | null {
  if (injectedSigner) return injectedSigner

  try {
    const preexisting = container.resolve(MEDIA_DOWNLOAD_SIGNER_KEY, {
      allowUnregistered: true,
    }) as MediaDownloadSigner | undefined
    if (preexisting) return preexisting
  } catch {
    // Not registered: fall through to the environment.
  }

  const config = readPrivateDownloadSignerConfig()
  return config ? createR2DownloadSigner(config) : null
}
