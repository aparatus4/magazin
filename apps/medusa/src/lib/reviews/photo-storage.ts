import { randomBytes } from "node:crypto"

import { DeleteObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3"

/**
 * Public object storage for review photos.
 *
 * The private commission pipeline lives in `lib/media/storage.ts` and is a
 * different animal on purpose: versioned buckets, presigned reads, purge
 * semantics. A review photo is public the moment its review is published, so it
 * needs none of that — one PUT under a random key and one DELETE when staff
 * reject the review.
 *
 * A missing configuration throws `MEDIA_NOT_CONFIGURED: …`, the prefix the shared
 * error boundary already maps to a coded `503`. That is deliberate: an operator
 * who has not set the public bucket should see "photos are unavailable", not a
 * 500 that reads like a bug, and the storefront has one code to translate.
 */

const REQUIRED = [
  "R2_PUBLIC_ENDPOINT",
  "R2_PUBLIC_BUCKET",
  "R2_PUBLIC_ACCESS_KEY_ID",
  "R2_PUBLIC_SECRET_ACCESS_KEY",
  "PUBLIC_ASSET_BASE_URL",
] as const

type PublicConfig = {
  bucket: string
  endpoint: string
  region: string
  forcePathStyle: boolean
  accessKeyId: string
  secretAccessKey: string
  baseUrl: string
}

let cachedClient: S3Client | null = null
let cachedConfig: PublicConfig | null = null

function readConfig(): PublicConfig {
  const missing = REQUIRED.filter((name) => !process.env[name]?.trim())
  if (missing.length > 0) {
    throw new Error(`MEDIA_NOT_CONFIGURED: missing ${missing.join(", ")}`)
  }

  return {
    bucket: process.env.R2_PUBLIC_BUCKET!.trim(),
    endpoint: process.env.R2_PUBLIC_ENDPOINT!.trim(),
    region: process.env.R2_PUBLIC_REGION?.trim() || "auto",
    forcePathStyle: process.env.R2_PUBLIC_FORCE_PATH_STYLE?.trim() !== "false",
    accessKeyId: process.env.R2_PUBLIC_ACCESS_KEY_ID!.trim(),
    secretAccessKey: process.env.R2_PUBLIC_SECRET_ACCESS_KEY!.trim(),
    baseUrl: process.env.PUBLIC_ASSET_BASE_URL!.trim().replace(/\/+$/, ""),
  }
}

function client(): { s3: S3Client; config: PublicConfig } {
  if (!cachedClient || !cachedConfig) {
    const config = readConfig()
    cachedConfig = config
    cachedClient = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      forcePathStyle: config.forcePathStyle,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    })
  }
  return { s3: cachedClient, config: cachedConfig }
}

/**
 * `reviews/<review>/<random>.jpg`.
 *
 * The random segment is what keeps an unlisted object unguessable while its
 * review is still pending — the bucket is public, so the URL is the only access
 * control there is until staff publish.
 */
export function reviewPhotoKey(reviewId: string): string {
  return `reviews/${reviewId}/${randomBytes(12).toString("base64url")}.jpg`
}

/** Store the derivative and answer the absolute URL the page will render. */
export async function putReviewPhoto(key: string, data: Buffer): Promise<string> {
  const { s3, config } = client()

  await s3.send(
    new PutObjectCommand({
      Bucket: config.bucket,
      Key: key,
      Body: data,
      ContentType: "image/jpeg",
      CacheControl: "public, max-age=31536000, immutable",
    }),
  )

  return `${config.baseUrl}/${key}`
}

/**
 * Erase one object. A missing key is success: the caller is deleting a row, and
 * an object that is already gone is the desired end state. Any other failure is
 * thrown so the caller can decide whether the row survives.
 */
export async function removeReviewPhoto(key: string): Promise<void> {
  const { s3, config } = client()

  try {
    await s3.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }))
  } catch (error) {
    const name = (error as { name?: string })?.name
    if (name === "NoSuchKey" || name === "NotFound") return
    throw error
  }
}
