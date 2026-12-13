/**
 * Technical limits for customer source photographs and staff proofs.
 *
 * These are the Phase 3 launch limits from PLAN.md §9.6. They are deliberately
 * hard-coded rather than configurable: raising them is a resource/security
 * decision, not a deployment knob. Every limit is enforced twice — once by the
 * supervisor before it touches a byte, and again by the isolated image process
 * while it decodes (defence in depth).
 */

export const IMAGE_NORMALIZER_VERSION = "1.0.0"

/** Source file ceiling accepted from the quarantine bucket (20 MiB). */
export const IMAGE_SOURCE_MAX_BYTES = 20 * 1024 * 1024

/** Decoded pixel ceiling (40 megapixels). Checked before any resize. */
export const IMAGE_MAX_DECODED_PIXELS = 40_000_000

/** sharp/libvips hard dimension ceiling per side. */
export const IMAGE_MAX_DIMENSION = 65_000

/** Normalized preview longest edge, in pixels. */
export const IMAGE_PREVIEW_MAX_EDGE = 3_000

/** Upper bound on a normalized preview (8 MiB). */
export const IMAGE_PREVIEW_MAX_BYTES = 8 * 1024 * 1024

/** Wall-clock budget for one isolated image process (15 s, per PLAN.md §9.6). */
export const IMAGE_WALL_TIME_MS = 15_000

/** Preview encoding. WebP keeps quality at a fraction of the JPEG size. */
export const IMAGE_PREVIEW_FORMAT = "webp"
export const IMAGE_PREVIEW_QUALITY = 82

export const IMAGE_ALLOWED_FORMATS = ["jpeg", "png", "webp"] as const
export type ImageFormat = (typeof IMAGE_ALLOWED_FORMATS)[number]

export const IMAGE_ALLOWED_EXTENSIONS = ["jpg", "jpeg", "png", "webp"] as const
export type ImageExtension = (typeof IMAGE_ALLOWED_EXTENSIONS)[number]

export const IMAGE_MIME_BY_FORMAT: Readonly<Record<ImageFormat, string>> = Object.freeze({
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
})

export const IMAGE_FORMAT_BY_EXTENSION: Readonly<Record<ImageExtension, ImageFormat>> = Object.freeze({
  jpg: "jpeg",
  jpeg: "jpeg",
  png: "png",
  webp: "webp",
})

export type ImageLimitCode =
  | "E_SIZE"
  | "E_MAGIC"
  | "E_MIME"
  | "E_ANIMATED"
  | "E_PIXELS"
  | "E_GEOMETRY"
  | "E_OUTPUT"

export class ImageLimitError extends Error {
  readonly code: ImageLimitCode

  constructor(code: ImageLimitCode) {
    super(code)
    this.name = "ImageLimitError"
    this.code = code
  }
}

function isAllowedFormat(value: string): value is ImageFormat {
  return (IMAGE_ALLOWED_FORMATS as readonly string[]).includes(value)
}

/**
 * Magic-byte identification. The declared Content-Type and the file extension
 * are claims; these bytes are the truth (PLAN.md §8.7.3 B3).
 */
export function sniffImageFormat(bytes: Uint8Array): ImageFormat | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg"
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png"
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  ) {
    return "webp"
  }
  return null
}

export function formatFromExtension(extension: string): ImageFormat | null {
  const normalized = extension.toLowerCase()
  if (!(IMAGE_ALLOWED_EXTENSIONS as readonly string[]).includes(normalized)) return null
  return IMAGE_FORMAT_BY_EXTENSION[normalized as ImageExtension] ?? null
}

/** Rejects a source file that is empty or above the byte ceiling. */
export function assertSourceByteLength(byteLength: number): void {
  if (!Number.isInteger(byteLength) || byteLength <= 0) throw new ImageLimitError("E_SIZE")
  if (byteLength > IMAGE_SOURCE_MAX_BYTES) throw new ImageLimitError("E_SIZE")
}

/** Rejects a decoded image above the pixel or per-side ceiling. */
export function assertDecodedDimensions(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height)) throw new ImageLimitError("E_GEOMETRY")
  if (width <= 0 || height <= 0) throw new ImageLimitError("E_GEOMETRY")
  if (width > IMAGE_MAX_DIMENSION || height > IMAGE_MAX_DIMENSION) throw new ImageLimitError("E_PIXELS")
  if (width * height > IMAGE_MAX_DECODED_PIXELS) throw new ImageLimitError("E_PIXELS")
}

export type FrameMetadata = {
  pages?: number | undefined
  pageHeight?: number | undefined
  height?: number | undefined
}

/**
 * Animated and multi-frame files are rejected outright: the commission flow has
 * no use for them, and a frame count is a cheap way to multiply decode cost.
 */
export function assertSingleFrame(metadata: FrameMetadata): void {
  const pages = metadata.pages ?? 1
  if (!Number.isInteger(pages) || pages < 1 || pages > 1) throw new ImageLimitError("E_ANIMATED")
  if (
    metadata.pageHeight !== undefined &&
    metadata.height !== undefined &&
    metadata.height > 0 &&
    metadata.pageHeight > 0 &&
    metadata.pageHeight < metadata.height
  ) {
    throw new ImageLimitError("E_ANIMATED")
  }
}

/** Preview target box; the longest edge never exceeds `maxEdge`. */
export function previewTargetSize(
  width: number,
  height: number,
  maxEdge: number = IMAGE_PREVIEW_MAX_EDGE,
): { width: number; height: number } {
  if (width <= 0 || height <= 0 || maxEdge <= 0) throw new ImageLimitError("E_GEOMETRY")
  if (width <= maxEdge && height <= maxEdge) return { width, height }
  const scale = maxEdge / Math.max(width, height)
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

/** Rejects a preview that came back empty or above the output ceiling. */
export function assertPreviewByteLength(byteLength: number): void {
  if (!Number.isInteger(byteLength) || byteLength <= 0) throw new ImageLimitError("E_OUTPUT")
  if (byteLength > IMAGE_PREVIEW_MAX_BYTES) throw new ImageLimitError("E_OUTPUT")
}

export function isAllowedImageContentType(value: string): boolean {
  return (Object.values(IMAGE_MIME_BY_FORMAT) as string[]).includes(value)
}

export function isImageFormat(value: string): value is ImageFormat {
  return isAllowedFormat(value)
}
