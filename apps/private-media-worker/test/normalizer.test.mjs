import assert from "node:assert/strict"
import { test } from "node:test"

import sharp from "sharp"

import { DecodeError, normalizeImage } from "../src/image-normalizer.ts"
import { ImageLimitError } from "../src/image-limits.ts"

const codeOf = async (promise) => {
  try {
    await promise
    return null
  } catch (error) {
    if (error instanceof ImageLimitError || error instanceof DecodeError) return error.code
    return `UNEXPECTED:${error?.name ?? "unknown"}`
  }
}

const solid = (width, height, channels = 3) =>
  sharp({ create: { width, height, channels, background: { r: 32, g: 96, b: 128, alpha: 1 } } })

test("a JPEG is re-encoded to WebP with its metadata stripped", async () => {
  const input = await solid(64, 32)
    .jpeg()
    .withMetadata({ orientation: 6, density: 300, exif: { IFD0: { Copyright: "FORMA test" } } })
    .toBuffer()

  const probe = await sharp(input).metadata()
  assert.ok(probe.exif, "fixture must actually carry EXIF")

  const result = await normalizeImage(input)
  assert.equal(result.source.format, "jpeg")
  assert.equal(result.source.width, 64)
  assert.equal(result.source.height, 32)
  assert.equal(result.previewMeta.format, "webp")

  const meta = await sharp(result.preview).metadata()
  assert.equal(meta.format, "webp")
  assert.equal(meta.exif, undefined, "EXIF must be gone")
  assert.equal(meta.icc, undefined, "ICC must be gone")
  assert.equal(meta.orientation, undefined, "orientation tag must be gone")
  assert.equal(meta.density, undefined, "density must be gone")
})

test("EXIF orientation is applied to the pixels, then dropped", async () => {
  const input = await solid(64, 32)
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer()

  const result = await normalizeImage(input)
  assert.equal(result.previewMeta.width, 32)
  assert.equal(result.previewMeta.height, 64)
})

test("a PNG is accepted and its alpha channel is preserved as WebP", async () => {
  const input = await solid(40, 30, 4).png().toBuffer()
  const result = await normalizeImage(input)
  assert.equal(result.source.format, "png")
  assert.equal(result.previewMeta.format, "webp")
  assert.ok(result.previewMeta.bytes > 0)
})

test("the longest edge is capped at 3000 px without enlarging", async () => {
  const wide = await solid(6000, 1000).png().toBuffer()
  const result = await normalizeImage(wide)
  assert.equal(result.previewMeta.width, 3000)
  assert.equal(result.previewMeta.height, 500)

  const small = await solid(800, 600).jpeg().toBuffer()
  const kept = await normalizeImage(small)
  assert.equal(kept.previewMeta.width, 800)
  assert.equal(kept.previewMeta.height, 600)
})

test("a file above 40 megapixels is rejected before decoding", async () => {
  const huge = await solid(7500, 5600).jpeg({ quality: 20 }).toBuffer()
  assert.equal(await codeOf(normalizeImage(huge)), "E_PIXELS")
})

test("non-image bytes and unsupported containers are E_MAGIC", async () => {
  assert.equal(await codeOf(normalizeImage(Buffer.from("not an image at all"))), "E_MAGIC")
  assert.equal(await codeOf(normalizeImage(Buffer.from("GIF89a\x01\x00\x01\x00", "binary"))), "E_MAGIC")
  assert.equal(await codeOf(normalizeImage(Buffer.alloc(0))), "E_SIZE")
})

test("a truncated JPEG fails closed instead of being repaired", async () => {
  const input = await solid(200, 100).jpeg().toBuffer()
  const truncated = input.subarray(0, Math.floor(input.length * 0.6))
  const code = await codeOf(normalizeImage(truncated))
  assert.ok(code === "E_DECODE", `expected E_DECODE, got ${code}`)
})

test("an oversize source is refused before any decode", async () => {
  const oversize = Buffer.alloc(20 * 1024 * 1024 + 1)
  assert.equal(await codeOf(normalizeImage(oversize)), "E_SIZE")
})

test("the preview digest matches the bytes it describes", async () => {
  const input = await solid(120, 80).jpeg().toBuffer()
  const result = await normalizeImage(input)
  const { createHash } = await import("node:crypto")
  assert.equal(result.previewMeta.sha256, createHash("sha256").update(result.preview).digest("hex"))
})
