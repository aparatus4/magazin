import { createHash } from "node:crypto"
import type { Readable } from "node:stream"

import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3"

import { IMAGE_SOURCE_MAX_BYTES } from "./image-limits.ts"
import type { RejectionReason } from "./result.ts"

/**
 * Read-only view of the private quarantine bucket.
 *
 * The worker credential is scoped to this one bucket with GET/HEAD only
 * (PLAN.md §8.7.3 A4). The store never lists, never writes, never presigns, and
 * never returns a URL — a read is bytes plus a digest and nothing else.
 *
 * The cap is enforced *while streaming*, not from `Content-Length`, because a
 * declared length is a claim. If the stream crosses the cap the socket is
 * destroyed and the job is rejected.
 */

export type QuarantineReadOptions = {
  maxBytes?: number
  expectedSha256?: string
}

export type QuarantineReadResult = {
  bytes: Buffer
  sha256: string
  byteLength: number
}

export interface QuarantineStore {
  read(key: string, options?: QuarantineReadOptions): Promise<QuarantineReadResult>
}

export type QuarantineStoreConfig = {
  endpoint: string
  region: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  forcePathStyle?: boolean
}

export class QuarantineStoreError extends Error {
  readonly code: RejectionReason

  constructor(code: "E_STORE" | "E_SIZE" | "E_CHECKSUM") {
    super(code)
    this.name = "QuarantineStoreError"
    this.code = code
  }
}

function normalizeStoreError(error: unknown): QuarantineStoreError {
  const name = error instanceof Error ? error.name : ""
  const status = (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode
  if (name === "NoSuchKey" || name === "NotFound" || status === 404 || status === 403) {
    // A foreign or missing key is indistinguishable from an unreachable object.
    return new QuarantineStoreError("E_STORE")
  }
  return new QuarantineStoreError("E_STORE")
}

export function createQuarantineStore(config: QuarantineStoreConfig): QuarantineStore {
  const client = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: config.forcePathStyle ?? false,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    maxAttempts: 2,
  })

  return {
    async read(key, options = {}) {
      const maxBytes = options.maxBytes ?? IMAGE_SOURCE_MAX_BYTES

      let response
      try {
        response = await client.send(
          new GetObjectCommand({
            Bucket: config.bucket,
            Key: key,
            ChecksumMode: "ENABLED",
          }),
        )
      } catch (error) {
        throw normalizeStoreError(error)
      }

      const body = response.Body as unknown as Readable | undefined
      const declared = response.ContentLength
      if (typeof declared === "number" && declared > maxBytes) {
        body?.destroy()
        throw new QuarantineStoreError("E_SIZE")
      }
      if (!body) throw new QuarantineStoreError("E_STORE")
      const hash = createHash("sha256")
      const chunks: Buffer[] = []
      let total = 0

      try {
        for await (const chunk of body as AsyncIterable<Uint8Array>) {
          total += chunk.byteLength
          if (total > maxBytes) {
            body.destroy()
            throw new QuarantineStoreError("E_SIZE")
          }
          hash.update(chunk)
          chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength))
        }
      } catch (error) {
        if (error instanceof QuarantineStoreError) throw error
        throw new QuarantineStoreError("E_STORE")
      }

      if (total === 0) throw new QuarantineStoreError("E_STORE")

      const sha256 = hash.digest("hex")
      if (options.expectedSha256 && sha256 !== options.expectedSha256) {
        throw new QuarantineStoreError("E_CHECKSUM")
      }

      return { bytes: Buffer.concat(chunks, total), sha256, byteLength: total }
    },
  }
}
