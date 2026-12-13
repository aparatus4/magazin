/**
 * Object-key contract for private assets (PLAN.md §8.7.3 A1).
 *
 * The worker never derives a key, accepts a key from a customer, or trusts the
 * key it is handed. It re-validates the shape and the owner prefix on every job,
 * because a queue message is attacker-influenced input just like a request body
 * (a compromised producer, a replayed message, or a bug upstream).
 *
 * NOTE: PLAN.md §8.7.3 A1 writes the owner segment as `[a-z0-9_]+`. Medusa's
 * generated IDs are uppercase-bearing (for example
 * `order_01M8QXKC1KQDG8P61DEV39A8XX`), so that character class would reject
 * every real key. This implementation accepts `[A-Za-z0-9_]+`; the correction
 * is recorded in the plan's decision log rather than silently diverging.
 */

import type { ImageExtension } from "./image-limits.ts"
import { IMAGE_ALLOWED_EXTENSIONS } from "./image-limits.ts"

const KEY_RE =
  /^v1\/(quotes|commissions)\/([A-Za-z0-9_]+)\/([0-9a-f-]{36})\/([A-Za-z0-9_-]{22})\.(stl|obj|3mf|jpg|jpeg|png|webp)$/

export type ParsedObjectKey = {
  module: "quotes" | "commissions"
  ownerId: string
  publicAssetId: string
  nonce: string
  extension: string
}

export class ObjectKeyError extends Error {
  constructor(message: "BAD_KEY" | "KEY_PREFIX_MISMATCH" | "KEY_NOT_AN_IMAGE") {
    super(message)
    this.name = "ObjectKeyError"
  }
}

export function parseObjectKey(key: string): ParsedObjectKey {
  if (key.length > 512) throw new ObjectKeyError("BAD_KEY")
  const match = KEY_RE.exec(key)
  if (!match) throw new ObjectKeyError("BAD_KEY")

  const [, module, ownerId, publicAssetId, nonce, extension] = match
  if (!module || !ownerId || !publicAssetId || !nonce || !extension) {
    throw new ObjectKeyError("BAD_KEY")
  }

  return {
    module: module as ParsedObjectKey["module"],
    ownerId,
    publicAssetId,
    nonce,
    extension,
  }
}

/**
 * Asserts the key belongs to the module and owner the job claims. A mismatch is
 * a hard reject: it means the producer and the asset row disagree.
 */
export function assertObjectKey(key: string, expected: { module: string; ownerId: string }): ParsedObjectKey {
  const parsed = parseObjectKey(key)
  if (parsed.module !== expected.module || parsed.ownerId !== expected.ownerId) {
    throw new ObjectKeyError("KEY_PREFIX_MISMATCH")
  }
  return parsed
}

/** Asserts the key extension is one of the four accepted image extensions. */
export function assertImageKeyExtension(key: string): ImageExtension {
  const parsed = parseObjectKey(key)
  if (!(IMAGE_ALLOWED_EXTENSIONS as readonly string[]).includes(parsed.extension)) {
    throw new ObjectKeyError("KEY_NOT_AN_IMAGE")
  }
  return parsed.extension as ImageExtension
}
