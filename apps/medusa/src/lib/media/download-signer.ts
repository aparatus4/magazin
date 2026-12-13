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
    // A default flexible-checksum header makes a strict S3 server reject the
    // request; nothing here needs one.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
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

/* ------------------------------------------------------------------------- *
 * Byte reads for the authorized proxy
 * ------------------------------------------------------------------------- */

/**
 * The customer-facing half of D-1 (hybrid: proxy proofs and models, sign only
 * thumbnails).
 *
 * A proxy cannot hand the browser a URL, so it needs the bytes in this process.
 * The read uses the **same** `R2_DOWNLOAD_SIGNER_*` credential as the staff
 * preview: that key is already the one allowed to read the quarantine bucket,
 * and giving the proxy a third credential would be one more secret to rotate
 * for the same privilege. It is still not the upload path's key — a compromise
 * of the staging signer must not become a read grant.
 *
 * The read is bounded by the byte count the finalize step measured, so an
 * object that grew after verification cannot be streamed to a browser: the
 * reader refuses rather than truncating.
 */

export type MediaObjectBytes = {
  body: Uint8Array
  contentType: string | null
  byteSize: number
}

export interface MediaObjectReader {
  read(input: { key: string; maxBytes: number }): Promise<MediaObjectBytes>
}

export class MediaObjectReadError extends Error {
  constructor(message: "OBJECT_TOO_LARGE" | "OBJECT_READ_FAILED") {
    super(message)
    this.name = "MediaObjectReadError"
  }
}

export function createR2ObjectReader(config: PrivateDownloadSignerConfig): MediaObjectReader {
  const client = new S3Client({
    region: config.region || "auto",
    endpoint: config.endpoint,
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  })

  return {
    async read({ key, maxBytes }) {
      let response
      try {
        response = await client.send(
          new GetObjectCommand({ Bucket: config.bucket, Key: key })
        )
      } catch {
        // The S3 error text can name the bucket and the key: never surface it.
        throw new MediaObjectReadError("OBJECT_READ_FAILED")
      }

      const stream = response.Body as AsyncIterable<Uint8Array> | undefined
      if (!stream) throw new MediaObjectReadError("OBJECT_READ_FAILED")

      const chunks: Uint8Array[] = []
      let byteSize = 0
      try {
        for await (const chunk of stream) {
          byteSize += chunk.byteLength
          if (byteSize > maxBytes) {
            // Stop reading rather than buffering an object we will refuse: the
            // whole point of the cap is not to hold the bytes.
            throw new MediaObjectReadError("OBJECT_TOO_LARGE")
          }
          chunks.push(chunk)
        }
      } catch (error) {
        if (error instanceof MediaObjectReadError) throw error
        throw new MediaObjectReadError("OBJECT_READ_FAILED")
      }

      return {
        body: Buffer.concat(chunks),
        contentType: response.ContentType ?? null,
        byteSize,
      }
    },
  }
}

export const MEDIA_OBJECT_READER_KEY = "formaMediaObjectReader"

let injectedReader: MediaObjectReader | null = null

export function injectMediaObjectReader(reader: MediaObjectReader | null): void {
  injectedReader = reader
}

/**
 * `null` when no private storage is provisioned — the route answers a coded 503
 * instead of a stack trace, exactly like the preview route.
 */
export function resolveMediaObjectReader(container: MedusaContainer): MediaObjectReader | null {
  if (injectedReader) return injectedReader

  try {
    const preexisting = container.resolve(MEDIA_OBJECT_READER_KEY, {
      allowUnregistered: true,
    }) as MediaObjectReader | undefined
    if (preexisting) return preexisting
  } catch {
    // Not registered: fall through to the environment.
  }

  const config = readPrivateDownloadSignerConfig()
  return config ? createR2ObjectReader(config) : null
}
