import { MedusaError } from "@medusajs/framework/utils"
import { REVIEW_PHOTO_LIMITS, sniffImageType } from "@forma/contracts/review"

/**
 * The one place an uploaded review photo becomes the stored derivative.
 *
 * Three rules, and each one is the reason this module exists rather than storing
 * the upload:
 *
 * 1. **The magic bytes decide the type.** A `content_type` header and a file
 *    extension are claims; a JPEG that is really a ZIP, or a PNG whose payload is
 *    an HTML document, is refused here (and `sharp`'s decode failure is the
 *    second gate).
 * 2. **The original is never kept.** A phone photograph carries GPS in EXIF, a
 *    screenshot can carry a device serial, and a polyglot can carry a script
 *    after the image data. Decoding to a raster and re-encoding to JPEG drops all
 *    of it, and `rotate()` bakes the EXIF orientation into pixels before the
 *    metadata goes away.
 * 3. **The derivative is bounded** — longest edge 1600 px, quality stepped down
 *    once if the result is still over the byte cap — so three photos on a review
 *    cost the page a fixed amount rather than whatever the camera produced.
 *
 * `limitInputPixels` is a decompression-bomb guard: 80 MP admits a 48 MP phone
 * camera and refuses a small file that expands to gigabytes.
 */
const MAX_INPUT_PIXELS = 80_000_000
const QUALITY_STEPS = [82, 70] as const

export type ReviewPhotoDerivative = {
  data: Buffer
  contentType: "image/jpeg"
  width: number
  height: number
  bytes: number
}

function invalid(code: string): never {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, code)
}

/** Strict enough for our own schema: base64 only, and the byte cap applies. */
export function decodeReviewPhoto(data: string): Buffer {
  if (typeof data !== "string" || data.length === 0) invalid("REVIEW_PHOTO_EMPTY")
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) invalid("REVIEW_PHOTO_NOT_BASE64")

  const buffer = Buffer.from(data, "base64")
  if (buffer.length === 0) invalid("REVIEW_PHOTO_EMPTY")
  if (buffer.length > REVIEW_PHOTO_LIMITS.bytes) invalid("REVIEW_PHOTO_TOO_LARGE")
  return buffer
}

export async function renderReviewPhoto(
  buffer: Buffer,
  declaredContentType?: string,
): Promise<ReviewPhotoDerivative> {
  const detected = sniffImageType(buffer)
  if (!detected) invalid("REVIEW_PHOTO_TYPE_UNSUPPORTED")
  if (declaredContentType && declaredContentType !== detected) {
    invalid("REVIEW_PHOTO_TYPE_MISMATCH")
  }

  // Lazy load: the native binary is not part of the boot path, and the route is
  // the only caller.
  const { default: sharp } = await import("sharp")

  for (const quality of QUALITY_STEPS) {
    let encoded: { data: Buffer; info: { width: number; height: number } }
    try {
      encoded = await sharp(buffer, {
        limitInputPixels: MAX_INPUT_PIXELS,
        sequentialRead: true,
        failOn: "error",
      })
        .rotate()
        .resize({
          width: REVIEW_PHOTO_LIMITS.edge,
          height: REVIEW_PHOTO_LIMITS.edge,
          fit: "inside",
          withoutEnlargement: true,
        })
        .jpeg({ quality, mozjpeg: true })
        .toBuffer({ resolveWithObject: true })
    } catch {
      // A decode failure is the caller's file, not our bug: one stable code.
      invalid("REVIEW_PHOTO_UNREADABLE")
    }

    if (encoded.data.length > REVIEW_PHOTO_LIMITS.bytes) continue

    return {
      data: encoded.data,
      contentType: "image/jpeg",
      width: encoded.info.width,
      height: encoded.info.height,
      bytes: encoded.data.length,
    }
  }

  // A 1600 px JPEG that is still over the cap at quality 70 is pathological.
  invalid("REVIEW_PHOTO_TOO_LARGE")
}
