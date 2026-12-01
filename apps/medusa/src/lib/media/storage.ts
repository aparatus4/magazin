import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3"
import { getSignedUrl } from "@aws-sdk/s3-request-presigner"

import { MAX_SOURCE_BYTE_SIZE, UPLOAD_INTENT_TTL_SECONDS } from "@forma/contracts/commission"

/**
 * The one place Medusa touches private object storage (§8.7.3 A).
 *
 * Two buckets, two credential sets, one interface:
 *
 * - **staging** — the browser's short-lived presigned PUT lands here. The
 *   upload signer key can only write under `v1/commissions/<owner>/…` and is
 *   never used to read anything the customer did not just upload.
 * - **quarantine** — the finalize step copies the verified bytes here with the
 *   quarantine-writer key. The worker holds a *separate* read-only key for this
 *   bucket, which is why the copy is the hand-off point and not the staging
 *   object.
 *
 * The interface is deliberately narrow and storage-shaped (not HTTP-shaped) so
 * the verification script can substitute an in-memory implementation and prove
 * the workflow's decisions without a network or a bucket.
 */

export type MediaBucket = "staging" | "quarantine"

export type MediaObjectHead = {
  byteSize: number
  contentType: string | null
  metadata: Record<string, string>
}

export type SignedStagingPut = {
  url: string
  headers: Record<string, string>
  expiresAt: Date
}

export class MediaStorageError extends Error {
  constructor(
    message:
      | "MEDIA_NOT_CONFIGURED"
      | "OBJECT_MISSING"
      | "OBJECT_TOO_LARGE"
      | "OBJECT_CONTENT_TYPE_MISMATCH"
      | "OBJECT_READ_FAILED"
  ) {
    super(message)
    this.name = "MediaStorageError"
  }
}

export interface MediaStorage {
  signStagingPut(input: {
    key: string
    contentType: string
    claimedByteSize: number
    intentToken: string
  }): Promise<SignedStagingPut>
  head(bucket: MediaBucket, key: string): Promise<MediaObjectHead | null>
  read(bucket: MediaBucket, key: string, options: { maxBytes: number }): Promise<Buffer>
  put(
    bucket: MediaBucket,
    key: string,
    body: Buffer,
    contentType: string,
    metadata?: Record<string, string>
  ): Promise<void>
  remove(bucket: MediaBucket, key: string): Promise<void>
}

export type PrivateStorageConfig = {
  endpoint: string
  region: string
  stagingBucket: string
  stagingAccessKeyId: string
  stagingSecretAccessKey: string
  quarantineBucket: string
  quarantineAccessKeyId: string
  quarantineSecretAccessKey: string
}

function clientFor(config: PrivateStorageConfig, which: "staging" | "quarantine"): S3Client {
  const accessKeyId =
    which === "staging" ? config.stagingAccessKeyId : config.quarantineAccessKeyId
  const secretAccessKey =
    which === "staging" ? config.stagingSecretAccessKey : config.quarantineSecretAccessKey

  return new S3Client({
    region: config.region || "auto",
    endpoint: config.endpoint,
    // R2 (and B2) answer on the path-style form; virtual-host style needs a
    // wildcard certificate the bucket hostnames do not have in development.
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
  })
}

export function createR2MediaStorage(config: PrivateStorageConfig): MediaStorage {
  const clients = {
    staging: clientFor(config, "staging"),
    quarantine: clientFor(config, "quarantine"),
  }
  const buckets: Record<MediaBucket, string> = {
    staging: config.stagingBucket,
    quarantine: config.quarantineBucket,
  }
  const bucketFor = (bucket: MediaBucket) => buckets[bucket]
  const clientForBucket = (bucket: MediaBucket) => clients[bucket]

  return {
    async signStagingPut(input) {
      const expiresAt = new Date(Date.now() + UPLOAD_INTENT_TTL_SECONDS * 1000)

      // What the browser must send back. Signing these three headers is the
      // whole point: `if-none-match: *` makes the PUT conditional (a key that
      // already exists is refused by the bucket, not by us), and the intent
      // token is written as object metadata so finalize can prove the object
      // came through this authorization.
      const headers: Record<string, string> = {
        "content-type": input.contentType,
        "if-none-match": "*",
        "x-amz-meta-intent": input.intentToken,
      }

      const command = new PutObjectCommand({
        Bucket: config.stagingBucket,
        Key: input.key,
        ContentType: input.contentType,
        IfNoneMatch: "*",
        Metadata: {
          intent: input.intentToken,
          "claimed-bytes": String(input.claimedByteSize),
        },
      })

      const url = await getSignedUrl(clients.staging, command, {
        expiresIn: UPLOAD_INTENT_TTL_SECONDS,
        signableHeaders: new Set(["content-type", "if-none-match", "x-amz-meta-intent"]),
      })

      return { url, headers, expiresAt }
    },

    async head(bucket, key) {
      try {
        const result = await clientForBucket(bucket).send(
          new HeadObjectCommand({ Bucket: bucketFor(bucket), Key: key })
        )
        return {
          byteSize: Number(result.ContentLength ?? 0),
          contentType: result.ContentType ?? null,
          metadata: result.Metadata ?? {},
        }
      } catch (error) {
        const name = (error as { name?: string }).name
        const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata
          ?.httpStatusCode
        if (name === "NotFound" || name === "NoSuchKey" || status === 404) return null
        throw error
      }
    },

    async read(bucket, key, { maxBytes }) {
      const response = await clientForBucket(bucket).send(
        new GetObjectCommand({ Bucket: bucketFor(bucket), Key: key })
      )
      const body = response.Body as
        | { transformToByteArray?: () => Promise<Uint8Array> }
        | undefined
      if (!body?.transformToByteArray) throw new MediaStorageError("OBJECT_READ_FAILED")

      if (Number(response.ContentLength ?? 0) > maxBytes) {
        throw new MediaStorageError("OBJECT_TOO_LARGE")
      }

      const bytes = Buffer.from(await body.transformToByteArray())
      // A lied-about Content-Length is caught here rather than at the decoder.
      if (bytes.byteLength > maxBytes) throw new MediaStorageError("OBJECT_TOO_LARGE")
      return bytes
    },

    async put(bucket, key, body, contentType, metadata) {
      await clientForBucket(bucket).send(
        new PutObjectCommand({
          Bucket: bucketFor(bucket),
          Key: key,
          Body: body,
          ContentType: contentType,
          Metadata: metadata,
        })
      )
    },

    async remove(bucket, key) {
      await clientForBucket(bucket).send(
        new DeleteObjectCommand({ Bucket: bucketFor(bucket), Key: key })
      )
    },
  }
}

export const MEDIA_STORAGE_MAX_READ_BYTES = MAX_SOURCE_BYTE_SIZE
