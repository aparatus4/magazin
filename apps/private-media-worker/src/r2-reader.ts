import { createHash } from "node:crypto"
import type { Readable } from "node:stream"

import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3"

/**
 * Read-only view of the private quarantine bucket.
 *
 * The worker credential is scoped to this one bucket with GET/HEAD only
 * (PLAN.md §8.7.3 A4). The reader never lists, never writes, never presigns,
 * and never returns a URL — a read is bytes plus a digest and nothing else.
 *
 * Two pipelines share this reader: the image worker (bounded by its own 20 MiB
 * source cap) and the mesh parser (bounded by the 25 MiB intake envelope). The
 * cap is therefore a required argument, not a default: a reader without a cap
 * is a bug waiting for a large object.
 *
 * The cap is enforced *while streaming*, not from `Content-Length`, because a
 * declared length is a claim. If the stream crosses the cap the socket is
 * destroyed and the job is rejected.
 */

export type QuarantineReadOptions = {
  maxBytes: number
  expectedSha256?: string
}

export type QuarantineReadResult = {
  bytes: Buffer
  sha256: string
  byteLength: number
}

export interface QuarantineStore {
  read(key: string, options: QuarantineReadOptions): Promise<QuarantineReadResult>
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
  readonly code: "E_STORE" | "E_SIZE" | "E_CHECKSUM"

  constructor(code: "E_STORE" | "E_SIZE" | "E_CHECKSUM") {
    super(code)
    this.name = "QuarantineStoreError"
    this.code = code
  }
}

function normalizeStoreError(): QuarantineStoreError {
  // A foreign or missing key is indistinguishable from an unreachable object.
  return new QuarantineStoreError("E_STORE")
}

/**
 * Consume one byte stream under a hard cap, hashing as it goes.
 *
 * Pure and exported so the cap can be tested without an S3 endpoint: the
 * failure that matters is a stream that crosses the ceiling, and a fake
 * async-iterable proves it in milliseconds.
 */
export async function readBoundedStream(
  body: AsyncIterable<Uint8Array> & { destroy?: () => void },
  options: QuarantineReadOptions,
): Promise<QuarantineReadResult> {
  const { maxBytes } = options
  const hash = createHash("sha256")
  const chunks: Buffer[] = []
  let total = 0

  try {
    for await (const chunk of body) {
      total += chunk.byteLength
      if (total > maxBytes) {
        body.destroy?.()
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
    async read(key, options) {
      let response
      try {
        response = await client.send(
          new GetObjectCommand({
            Bucket: config.bucket,
            Key: key,
            ChecksumMode: "ENABLED",
          }),
        )
      } catch {
        throw normalizeStoreError()
      }

      const body = response.Body as unknown as Readable | undefined
      const declared = response.ContentLength
      if (typeof declared === "number" && declared > options.maxBytes) {
        body?.destroy()
        throw new QuarantineStoreError("E_SIZE")
      }
      if (!body) throw new QuarantineStoreError("E_STORE")

      return readBoundedStream(body as unknown as AsyncIterable<Uint8Array> & { destroy?: () => void }, options)
    },
  }
}
