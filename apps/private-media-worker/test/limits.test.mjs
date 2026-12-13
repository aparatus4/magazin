import assert from "node:assert/strict"
import { test } from "node:test"

import {
  IMAGE_MAX_DECODED_PIXELS,
  IMAGE_PREVIEW_MAX_EDGE,
  IMAGE_SOURCE_MAX_BYTES,
  ImageLimitError,
  assertDecodedDimensions,
  assertPreviewByteLength,
  assertSingleFrame,
  assertSourceByteLength,
  formatFromExtension,
  previewTargetSize,
  sniffImageFormat,
} from "../src/image-limits.ts"

const code = (fn) => {
  try {
    fn()
    return null
  } catch (error) {
    return error instanceof ImageLimitError ? error.code : "NOT_A_LIMIT_ERROR"
  }
}

test("sniffImageFormat identifies the four accepted containers", () => {
  assert.equal(sniffImageFormat(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "jpeg")
  assert.equal(
    sniffImageFormat(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])),
    "png",
  )
  const webp = Buffer.concat([
    Buffer.from("RIFF", "ascii"),
    Buffer.from([0x24, 0x00, 0x00, 0x00]),
    Buffer.from("WEBP", "ascii"),
  ])
  assert.equal(sniffImageFormat(webp), "webp")
})

test("sniffImageFormat rejects GIF, PDF, HTML, and empty input", () => {
  assert.equal(sniffImageFormat(Buffer.from("GIF89a", "ascii")), null)
  assert.equal(sniffImageFormat(Buffer.from("%PDF-1.7", "ascii")), null)
  assert.equal(sniffImageFormat(Buffer.from("<html>", "ascii")), null)
  assert.equal(sniffImageFormat(Buffer.alloc(0)), null)
  // A RIFF container that is not WebP (e.g. WAV) must not pass the WEBP branch.
  const wav = Buffer.concat([Buffer.from("RIFF", "ascii"), Buffer.alloc(4), Buffer.from("WAVE", "ascii")])
  assert.equal(sniffImageFormat(wav), null)
})

test("formatFromExtension maps only the four accepted extensions", () => {
  assert.equal(formatFromExtension("jpg"), "jpeg")
  assert.equal(formatFromExtension("JPEG"), "jpeg")
  assert.equal(formatFromExtension("png"), "png")
  assert.equal(formatFromExtension("webp"), "webp")
  assert.equal(formatFromExtension("gif"), null)
  assert.equal(formatFromExtension("stl"), null)
  assert.equal(formatFromExtension(""), null)
})

test("assertSourceByteLength enforces 0 < size <= 20 MiB", () => {
  assert.equal(code(() => assertSourceByteLength(1)), null)
  assert.equal(code(() => assertSourceByteLength(IMAGE_SOURCE_MAX_BYTES)), null)
  assert.equal(code(() => assertSourceByteLength(0)), "E_SIZE")
  assert.equal(code(() => assertSourceByteLength(-1)), "E_SIZE")
  assert.equal(code(() => assertSourceByteLength(IMAGE_SOURCE_MAX_BYTES + 1)), "E_SIZE")
  assert.equal(code(() => assertSourceByteLength(1.5)), "E_SIZE")
})

test("assertDecodedDimensions enforces the 40 megapixel ceiling", () => {
  assert.equal(code(() => assertDecodedDimensions(8000, 5000)), null)
  assert.equal(code(() => assertDecodedDimensions(8000, IMAGE_MAX_DECODED_PIXELS / 8000 + 1)), "E_PIXELS")
  assert.equal(code(() => assertDecodedDimensions(0, 100)), "E_GEOMETRY")
  assert.equal(code(() => assertDecodedDimensions(100, -5)), "E_GEOMETRY")
  assert.equal(code(() => assertDecodedDimensions(70000, 10)), "E_PIXELS")
  assert.equal(code(() => assertDecodedDimensions(10.5, 10)), "E_GEOMETRY")
})

test("assertSingleFrame rejects animated and stacked frames", () => {
  assert.equal(code(() => assertSingleFrame({})), null)
  assert.equal(code(() => assertSingleFrame({ pages: 1 })), null)
  assert.equal(code(() => assertSingleFrame({ pages: 2 })), "E_ANIMATED")
  assert.equal(code(() => assertSingleFrame({ pages: 0 })), "E_ANIMATED")
  assert.equal(code(() => assertSingleFrame({ height: 200, pageHeight: 100 })), "E_ANIMATED")
  assert.equal(code(() => assertSingleFrame({ height: 100, pageHeight: 100 })), null)
})

test("previewTargetSize fits the longest edge and never enlarges", () => {
  assert.deepEqual(previewTargetSize(800, 600), { width: 800, height: 600 })
  assert.deepEqual(previewTargetSize(6000, 3000), { width: 3000, height: 1500 })
  assert.deepEqual(previewTargetSize(3000, 6000), { width: 1500, height: 3000 })
  assert.deepEqual(previewTargetSize(IMAGE_PREVIEW_MAX_EDGE, 10), { width: 3000, height: 10 })
  assert.equal(code(() => previewTargetSize(0, 10)), "E_GEOMETRY")
})

test("assertPreviewByteLength rejects empty and oversized previews", () => {
  assert.equal(code(() => assertPreviewByteLength(1024)), null)
  assert.equal(code(() => assertPreviewByteLength(0)), "E_OUTPUT")
  assert.equal(code(() => assertPreviewByteLength(9 * 1024 * 1024)), "E_OUTPUT")
})
