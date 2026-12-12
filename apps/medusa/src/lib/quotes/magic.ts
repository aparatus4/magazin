import type { QuoteMeshExtension } from "@forma/contracts/quote"

/**
 * Cheap magic-byte check per allowed extension (§9.7 item 2587).
 *
 * This is a hint, not the parser: the real format validation happens inside the
 * sandbox. What it stops is a plain mismatch — a customer renaming a PNG to
 * `.stl` — from reaching quarantine and a scan slot. A binary STL has no magic
 * string, so it is recognised by its 84-byte header and facet count; ASCII STL
 * starts with `solid`; OBJ is text; 3MF is a ZIP.
 */
export function looksLikeMeshExtension(
  bytes: Buffer,
  extension: QuoteMeshExtension,
): boolean {
  if (bytes.byteLength === 0) return false

  switch (extension) {
    case "stl": {
      if (bytes.byteLength >= 84) {
        const facets = bytes.readUInt32LE(80)
        const expected = 84 + facets * 50
        // A binary STL whose declared facet count matches its own size is the
        // strongest cheap signal; smaller files fall through to the ASCII test.
        if (facets > 0 && expected === bytes.byteLength) return true
      }
      return /^solid[\s\r\n]/i.test(bytes.subarray(0, 16).toString("latin1"))
    }
    case "obj": {
      const head = bytes.subarray(0, 512).toString("latin1")
      return /^\s*(#|v\s|vn\s|vt\s|o\s|g\s|f\s|mtllib\s|usemtl\s)/m.test(head)
    }
    case "3mf":
      return (
        bytes.byteLength >= 4 &&
        bytes[0] === 0x50 &&
        bytes[1] === 0x4b &&
        bytes[2] === 0x03 &&
        bytes[3] === 0x04
      )
  }
}
