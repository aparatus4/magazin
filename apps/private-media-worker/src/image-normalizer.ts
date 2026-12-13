import { createHash } from "node:crypto"
import { readFile, stat, writeFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"

import sharp from "sharp"
import type { Metadata, OutputInfo } from "sharp"

import {
  IMAGE_MAX_DECODED_PIXELS,
  IMAGE_PREVIEW_MAX_BYTES,
  IMAGE_PREVIEW_MAX_EDGE,
  IMAGE_PREVIEW_QUALITY,
  ImageLimitError,
  assertDecodedDimensions,
  assertPreviewByteLength,
  assertSingleFrame,
  assertSourceByteLength,
  isImageFormat,
  sniffImageFormat,
} from "./image-limits.ts"
import type { ImageFormat } from "./image-limits.ts"

/**
 * The isolated image process.
 *
 * This module is the *only* code that decodes a customer photograph. It runs in
 * a child process spawned by `sandbox/adapter.ts` with a scrubbed environment
 * (no R2, Redis, Medusa, or callback secrets), a read-only input file, a single
 * writable output file, and a hard wall-clock budget enforced by the parent.
 *
 * Decoding is fail-closed: a truncated or suspicious file aborts the decode
 * (`failOn: "warning"`), never "repairs" it. Output is re-encoded to WebP with
 * every metadata block dropped, which is what removes EXIF/GPS/ICC and the
 * orientation tag.
 */

export class DecodeError extends Error {
  readonly code: "E_DECODE" | "E_RESULT"

  constructor(code: "E_DECODE" | "E_RESULT") {
    super(code)
    this.name = "DecodeError"
    this.code = code
  }
}

export type NormalizedImage = {
  preview: Buffer
  source: { format: ImageFormat; width: number; height: number; bytes: number }
  previewMeta: { format: "webp"; width: number; height: number; bytes: number; sha256: string }
}

const decodeOptions = {
  limitInputPixels: IMAGE_MAX_DECODED_PIXELS,
  failOn: "warning",
  sequentialRead: true,
} as const

export async function normalizeImage(input: Uint8Array): Promise<NormalizedImage> {
  assertSourceByteLength(input.byteLength)

  const sniffed = sniffImageFormat(input)
  if (!sniffed) throw new ImageLimitError("E_MAGIC")

  const buffer = Buffer.from(input.buffer, input.byteOffset, input.byteLength)

  // Header-only probe: metadata() parses headers without allocating pixels, so
  // the pixel cap is switched off here and enforced by our own check below. That
  // keeps an over-limit file a precise `E_PIXELS` instead of a decoder failure.
  let metadata: Metadata
  try {
    metadata = await sharp(buffer, { failOn: "warning", sequentialRead: true, limitInputPixels: false }).metadata()
  } catch {
    throw new DecodeError("E_DECODE")
  }

  if (typeof metadata.format !== "string" || !isImageFormat(metadata.format)) {
    throw new ImageLimitError("E_MAGIC")
  }
  // The bytes declared a format; the decoder must agree with them.
  if (metadata.format !== sniffed) throw new ImageLimitError("E_MAGIC")

  assertSingleFrame(metadata)

  const width = metadata.width ?? 0
  const height = metadata.height ?? 0
  assertDecodedDimensions(width, height)

  let encoded: { data: Buffer; info: OutputInfo }
  try {
    encoded = await sharp(buffer, decodeOptions)
      .rotate() // applies EXIF orientation, then discards the tag with the rest of the metadata
      .resize({
        width: IMAGE_PREVIEW_MAX_EDGE,
        height: IMAGE_PREVIEW_MAX_EDGE,
        fit: "inside",
        withoutEnlargement: true,
        fastShrinkOnLoad: true,
      })
      .webp({ quality: IMAGE_PREVIEW_QUALITY, effort: 4, smartSubsample: true })
      .toBuffer({ resolveWithObject: true })
  } catch {
    throw new DecodeError("E_DECODE")
  }

  assertPreviewByteLength(encoded.data.byteLength)

  const previewWidth = encoded.info.width
  const previewHeight = encoded.info.height
  if (encoded.info.format !== "webp") throw new DecodeError("E_RESULT")
  if (previewWidth <= 0 || previewHeight <= 0) throw new DecodeError("E_RESULT")
  if (previewWidth > IMAGE_PREVIEW_MAX_EDGE || previewHeight > IMAGE_PREVIEW_MAX_EDGE) {
    throw new DecodeError("E_RESULT")
  }

  // Defence in depth: prove the rewrite dropped every metadata block rather
  // than trusting sharp's defaults to stay stripped across versions.
  let verify: Metadata
  try {
    verify = await sharp(encoded.data).metadata()
  } catch {
    throw new DecodeError("E_RESULT")
  }
  if (verify.exif !== undefined || verify.icc !== undefined || verify.orientation !== undefined) {
    throw new DecodeError("E_RESULT")
  }
  if ((verify.pages ?? 1) > 1) throw new DecodeError("E_RESULT")

  return {
    preview: encoded.data,
    source: { format: metadata.format, width, height, bytes: input.byteLength },
    previewMeta: {
      format: "webp",
      width: previewWidth,
      height: previewHeight,
      bytes: encoded.data.byteLength,
      sha256: createHash("sha256").update(encoded.data).digest("hex"),
    },
  }
}

type CliIo = {
  stdout: (line: string) => void
  stderr: (line: string) => void
}

function readArg(argv: readonly string[], name: string): string | null {
  const index = argv.indexOf(name)
  if (index === -1) return null
  const value = argv[index + 1]
  return value && value.length > 0 ? value : null
}

/**
 * Child-process entry point.
 *
 * Reads exactly one bounded input file and writes exactly one bounded output
 * file. The parent owns both paths; the child never accepts a second input, a
 * directory, or a glob. A JSON verdict goes to stdout and never contains a path.
 */
export async function runNormalizerCli(
  argv: readonly string[],
  io: CliIo = { stdout: (line) => process.stdout.write(line), stderr: (line) => process.stderr.write(line) },
): Promise<number> {
  const inputPath = readArg(argv, "--input")
  const outputPath = readArg(argv, "--output")
  if (!inputPath || !outputPath) {
    io.stdout(`${JSON.stringify({ ok: false, reason: "E_RESULT" })}\n`)
    return 2
  }

  try {
    const inputStat = await stat(inputPath)
    if (!inputStat.isFile()) throw new ImageLimitError("E_SIZE")
    assertSourceByteLength(inputStat.size)

    const bytes = await readFile(inputPath)
    const normalized = await normalizeImage(bytes)

    await writeFile(outputPath, normalized.preview, { mode: 0o600, flag: "wx" })

    io.stdout(
      `${JSON.stringify({
        ok: true,
        source: normalized.source,
        preview: normalized.previewMeta,
      })}\n`,
    )
    return 0
  } catch (error) {
    const candidate = error instanceof Error ? (error as unknown as { code?: unknown }).code : undefined
    const code = typeof candidate === "string" ? candidate : "E_RESULT"
    io.stdout(`${JSON.stringify({ ok: false, reason: code })}\n`)
    return 2
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url

if (invokedDirectly) {
  void runNormalizerCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  })
}

/** Exposed for tests and for the adapter's output verification. */
export const previewLimits = {
  maxEdge: IMAGE_PREVIEW_MAX_EDGE,
  maxBytes: IMAGE_PREVIEW_MAX_BYTES,
} as const
