import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectVersionsCommand,
  ListObjectsV2Command,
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

/** A key/size pair from `list`; the key never leaves the server. */
export type ListedStorageObject = { key: string; byteSize: number }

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
  /**
   * A presigned PUT for the worker's normalized preview (§9.6 item 2355).
   *
   * It signs the **quarantine** bucket, not staging: the derivative is private
   * exactly like the accepted object and lives under the same owner prefix. The
   * worker never holds a static credential, so this is the only way its bytes
   * can arrive.
   */
  signQuarantinePut(input: {
    key: string
    contentType: string
    expiresInSeconds: number
  }): Promise<SignedStagingPut>
  head(bucket: MediaBucket, key: string): Promise<MediaObjectHead | null>
  /**
   * Lists object keys under a prefix, for reconciliation only (§9.6 item 2357).
   *
   * It returns at most `limit` objects; a caller that gets exactly `limit` back
   * must treat absence as unproven (`truncated`) rather than conclude a key is
   * missing. Nothing in a request path calls this.
   */
  list(bucket: MediaBucket, options?: { prefix?: string; limit?: number }): Promise<ListedStorageObject[]>
  read(bucket: MediaBucket, key: string, options: { maxBytes: number }): Promise<Buffer>
  put(
    bucket: MediaBucket,
    key: string,
    body: Buffer,
    contentType: string,
    metadata?: Record<string, string>
  ): Promise<void>
  remove(bucket: MediaBucket, key: string): Promise<void>
  /**
   * Erasure: remove the key **and every stored version of it**, then answer how
   * many versions went (§8.7.3 K). On a versioned bucket a plain `remove` only
   * writes a delete marker, so the bytes stay readable to anyone holding a
   * version id — a customer's photograph must not be recoverable that way.
   * Idempotent: a key that is already gone answers `0`.
   */
  purge(bucket: MediaBucket, key: string): Promise<number>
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

/**
 * Whether a failed `ListObjectVersions` means *this provider has no version
 * listing at all*, rather than "something went wrong".
 *
 * Cloudflare R2 does not implement `ListObjectVersions` (its S3 API table omits
 * it), so an erasure there has no history to walk and the plain delete is the
 * whole job. Anything else — a 403, a timeout, a region mistake — must be
 * rethrown, because treating it as "unversioned" would delete only the live
 * object and leave a customer's photograph recoverable by version id, silently.
 */
export function isVersionListingUnsupported(error: unknown): boolean {
  const candidate = error as {
    name?: string
    message?: string
    $metadata?: { httpStatusCode?: number }
  } | null
  if (!candidate || typeof candidate !== "object") return false
  if (candidate.name === "NotImplemented" || candidate.name === "NotImplementedException") {
    return true
  }
  if (candidate.$metadata?.httpStatusCode === 501) return true
  // Some S3 implementations answer 400 InvalidArgument with a message instead.
  return /not implemented|is not supported|does not support|unsupported/i.test(
    candidate.message ?? ""
  )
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
    /**
     * AWS SDK v3 adds a flexible-checksum header to every request by default.
     * A presigned URL cannot know the body, so the header it bakes in is
     * computed over nothing and strict S3 servers answer `400 BadDigest` on
     * every browser upload — the failure looks like a signing problem. Compute
     * checksums only when an operation explicitly asks for one.
     */
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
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
        /**
         * Without this the SDK treats `x-amz-meta-*` as hoistable: it moves the
         * header into the query string and drops it from SignedHeaders, so the
         * object lands in the bucket with no `intent` metadata and `finalize`
         * refuses it as `INTENT_TOKEN_MISMATCH`. Marking it unhoistable keeps
         * the header in the signature and in the stored object.
         */
        unhoistableHeaders: new Set(["x-amz-meta-intent"]),
      })

      return { url, headers, expiresAt }
    },

    async signQuarantinePut(input) {
      const expiresInSeconds = Math.min(
        Math.max(input.expiresInSeconds, 60),
        UPLOAD_INTENT_TTL_SECONDS
      )
      const expiresAt = new Date(Date.now() + expiresInSeconds * 1000)

      // The worker uploads exactly one WebP to exactly one key, conditionally.
      // `if-none-match: *` is signed so a key that already exists is refused by
      // the bucket rather than silently overwritten by a second worker run.
      const headers: Record<string, string> = {
        "content-type": input.contentType,
        "if-none-match": "*",
      }

      const command = new PutObjectCommand({
        Bucket: config.quarantineBucket,
        Key: input.key,
        ContentType: input.contentType,
        IfNoneMatch: "*",
      })

      const url = await getSignedUrl(clients.quarantine, command, {
        expiresIn: expiresInSeconds,
        signableHeaders: new Set(["content-type", "if-none-match"]),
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

    async list(bucket, { prefix, limit = 5000 } = {}) {
      const objects: ListedStorageObject[] = []
      let token: string | undefined
      do {
        const page = await clientForBucket(bucket).send(
          new ListObjectsV2Command({
            Bucket: bucketFor(bucket),
            Prefix: prefix,
            ContinuationToken: token,
            MaxKeys: Math.min(1000, Math.max(limit - objects.length, 1)),
          })
        )
        for (const item of page.Contents ?? []) {
          if (!item.Key) continue
          objects.push({ key: item.Key, byteSize: Number(item.Size ?? 0) })
          if (objects.length >= limit) break
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined
      } while (token && objects.length < limit)

      return objects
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

    /**
     * Delete markers and versions, not just the live object.
     *
     * `ListObjectVersions` is the only listing that sees a versioned bucket's
     * history; on an unversioned bucket it comes back empty and the plain delete
     * is the whole job. Both paths are idempotent, so a retry after a partial
     * purge finishes the rest.
     */
    async purge(bucket, key) {
      const client = clientForBucket(bucket)
      const versions: string[] = []
      let keyMarker: string | undefined
      let versionIdMarker: string | undefined

      try {
        do {
          const page = await client.send(
            new ListObjectVersionsCommand({
              Bucket: bucketFor(bucket),
              // Prefix is not exact-match, so the key is re-checked below.
              Prefix: key,
              KeyMarker: keyMarker,
              VersionIdMarker: versionIdMarker,
            })
          )
          for (const entry of [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])]) {
            if (entry.Key !== key || !entry.VersionId) continue
            versions.push(entry.VersionId)
          }
          const truncated = page.IsTruncated === true && Boolean(page.NextKeyMarker)
          keyMarker = truncated ? page.NextKeyMarker : undefined
          versionIdMarker = truncated ? page.NextVersionIdMarker : undefined
          if (!truncated) break
        } while (keyMarker)
      } catch (error) {
        // R2 has no version listing, so there is no history to erase there and the
        // plain delete is the whole job. A failure that is *not* "unsupported"
        // (403, timeout, wrong region) is rethrown: downgrading it to a plain
        // delete would leave the customer's bytes recoverable by version id.
        if (!isVersionListingUnsupported(error)) throw error
        await client.send(new DeleteObjectCommand({ Bucket: bucketFor(bucket), Key: key }))
        return 0
      }

      if (versions.length === 0) {
        await client.send(new DeleteObjectCommand({ Bucket: bucketFor(bucket), Key: key }))
        return 0
      }

      for (const versionId of versions) {
        await client.send(
          new DeleteObjectCommand({ Bucket: bucketFor(bucket), Key: key, VersionId: versionId })
        )
      }
      return versions.length
    },
  }
}

export const MEDIA_STORAGE_MAX_READ_BYTES = MAX_SOURCE_BYTE_SIZE
