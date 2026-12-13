import { createHmac } from "node:crypto"

import type { CollectionAfterChangeHook, GlobalAfterChangeHook } from "payload"

import type { CmsDocKind, CmsGlobal, CmsRevalidateBody } from "@forma/contracts/cms"

import { cmsEnv } from "./env"

/**
 * The CMS → storefront revalidation webhook (§9.8 Phase 5).
 *
 * Publishing or unpublishing content signs the exact request bytes with
 * HMAC-SHA256 and `POST`s them to the storefront's `/api/revalidate`, which is
 * the only route allowed to clear a cache tag. The signing rule mirrors
 * `apps/storefront/src/lib/revalidate/signature.ts`: header `x-forma-signature:
 * sha256=<hex>`, a secret of at least 32 characters, verified constant-time.
 *
 * The hook never throws: a storefront that is down or unconfigured must not fail
 * an editor's save. A missed clear is bounded by the tag's own cache lifetime.
 */

const REVALIDATE_PATH = "/api/revalidate"
export const SIGNATURE_HEADER = "x-forma-signature"

type RevalidateConfig = { origin: string; secret: string }

const readConfig = (): RevalidateConfig | null => {
  const env = cmsEnv()
  const origin = env.STOREFRONT_REVALIDATE_URL
  const secret = env.REVALIDATE_SECRET
  if (!origin || !secret || secret.length < 32) return null
  return { origin: origin.replace(/\/+$/, ""), secret }
}

export const signRevalidateBody = (rawBody: string, secret: string): string =>
  `sha256=${createHmac("sha256", secret).update(rawBody, "utf8").digest("hex")}`

/** Returns true when the storefront accepted the request, false otherwise. */
export const sendRevalidate = async (
  content: CmsRevalidateBody,
  log?: (message: string) => void,
): Promise<boolean> => {
  const config = readConfig()

  if (!config) {
    log?.(
      "CONTENT_REVALIDATE_NOT_CONFIGURED: set STOREFRONT_REVALIDATE_URL and a 32+ character REVALIDATE_SECRET",
    )
    return false
  }

  const rawBody = JSON.stringify({ content })

  try {
    const response = await fetch(`${config.origin}${REVALIDATE_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [SIGNATURE_HEADER]: signRevalidateBody(rawBody, config.secret),
      },
      body: rawBody,
      cache: "no-store",
    })

    if (!response.ok) {
      log?.(`CONTENT_REVALIDATE_FAILED: storefront answered ${response.status}`)
      return false
    }

    return true
  } catch (error) {
    log?.(
      `CONTENT_REVALIDATE_ERROR: ${error instanceof Error ? error.message : "unknown error"}`,
    )
    return false
  }
}

const docSlug = (doc: unknown): string | null => {
  if (!doc || typeof doc !== "object") return null
  const value = (doc as Record<string, unknown>).slug
  return typeof value === "string" && value.length > 0 ? value : null
}

const isPublished = (doc: unknown): boolean =>
  Boolean(doc) && typeof doc === "object" && (doc as Record<string, unknown>)._status === "published"

const contentForDoc = (kind: CmsDocKind, slug: string): CmsRevalidateBody => {
  switch (kind) {
    case "project":
      return { projects: [slug] }
    case "journal":
      return { journal: [slug] }
    case "material":
      return { materials: [slug] }
    case "testimonial":
      return { testimonials: true }
  }
}

/**
 * A Payload `afterChange` hook that clears a document's storefront tag whenever
 * the document's *public* state could have changed.
 *
 * That is deliberately broader than "the publish state changed": an edit to an
 * already-published document (a corrected typo, a swapped photograph) is exactly
 * the change an editor expects to see on the site immediately, and firing only
 * on `draft -> published` would leave that copy stale for the whole
 * `cacheLife("hours")` window. So a save fires when the document is published
 * *or* was published (an unpublish must clear too).
 *
 * A draft save on a document that has never been published clears nothing:
 * there is no public cache entry to clear.
 */
export const revalidateCollectionHook =
  (kind: CmsDocKind): CollectionAfterChangeHook =>
  async ({ doc, previousDoc, req }) => {
    const slug = docSlug(doc)
    const nowPublished = isPublished(doc)
    const wasPublished = isPublished(previousDoc)

    if (slug && (nowPublished || wasPublished)) {
      await sendRevalidate(contentForDoc(kind, slug), (message) =>
        req.payload.logger.warn(message),
      )
    }

    return doc
  }

/** The same for a global (homepage, About): only a published save clears a tag. */
export const revalidateGlobalHook =
  (global: CmsGlobal): GlobalAfterChangeHook =>
  async ({ doc, req }) => {
    if (isPublished(doc)) {
      const content: CmsRevalidateBody = global === "homepage" ? { homepage: true } : { about: true }
      await sendRevalidate(content, (message) => req.payload.logger.warn(message))
    }

    return doc
  }
