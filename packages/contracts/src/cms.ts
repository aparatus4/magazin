import { z } from "zod"

/**
 * FORMA CMS → storefront revalidation contract (§9.8 Phase 5, `apps/cms`).
 *
 * Payload owns project, journal, material, homepage, About and testimonial
 * content on Neon Postgres. The storefront reads published content server-side
 * and revalidates through the same signed webhook the catalogue already uses
 * (`POST /api/revalidate`, HMAC-SHA256 over the exact bytes) — but the catalogue
 * tag vocabulary (`medusa:*`) and the CMS vocabulary (`cms:*`) are separate, so
 * one shared definition has to exist on both sides of the wire.
 *
 * Everything here is pure: no `server-only`, no `process.env`, no clock, so the
 * CMS webhook, the storefront route and `node --test` all import the same file.
 *
 * Two rules are structural:
 *
 * 1. **A tag is built from a validated slug, never interpolated from free text.**
 *    Next silently never assigns a tag over 256 characters, so a bad handle would
 *    make revalidation a no-op instead of an error.
 * 2. **The document kinds and globals are a closed set.** A new content type has
 *    to be named here, exactly like the analytics event list.
 */

export const CMS_DOC_KINDS = ["project", "journal", "material", "testimonial"] as const
export type CmsDocKind = (typeof CMS_DOC_KINDS)[number]

export const CMS_GLOBALS = ["homepage", "about"] as const
export type CmsGlobal = (typeof CMS_GLOBALS)[number]

export const CMS_TAG_PREFIX = "cms:"

/** The slug rule every tag-builder enforces, matching the catalogue's handle rule. */
export const CMS_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,127}$/

export const isCmsSlug = (value: string) => CMS_SLUG_PATTERN.test(value)

export const cmsGlobalTag = (global: CmsGlobal) => `${CMS_TAG_PREFIX}${global}`

/** One document, e.g. `cms:project:mobius-vase`. */
export const cmsDocTag = (kind: CmsDocKind, slug: string) => `${CMS_TAG_PREFIX}${kind}:${slug}`

/** The index listing for a document kind, e.g. a project index page. */
export const cmsIndexTag = (kind: CmsDocKind) => `${CMS_TAG_PREFIX}index:${kind}`

/** Every CMS tag, useful when a collector or editor wants a broad clear. */
export const cmsAllTag = () => `${CMS_TAG_PREFIX}all`

const slug = z
  .string()
  .trim()
  .regex(CMS_SLUG_PATTERN, "must be a lowercase slug")

/**
 * The `content` half of a revalidation request body. Strict, like the catalogue
 * half: an unknown key is a caller bug, not something to strip.
 */
export const cmsRevalidateBodySchema = z.strictObject({
  homepage: z.boolean().optional(),
  about: z.boolean().optional(),
  projects: z.array(slug).max(50).optional(),
  journal: z.array(slug).max(50).optional(),
  materials: z.array(slug).max(50).optional(),
  testimonials: z.boolean().optional(),
})

export type CmsRevalidateBody = z.infer<typeof cmsRevalidateBodySchema>

/**
 * Pure tag collector shared by the storefront route. Order-stable and
 * deduplicated; reuses the same index + document tags the payloads use.
 */
export const collectCmsTags = (input: CmsRevalidateBody | undefined): string[] => {
  if (!input) return []

  const tags: string[] = []

  if (input.homepage) tags.push(cmsGlobalTag("homepage"))
  if (input.about) tags.push(cmsGlobalTag("about"))
  if (input.testimonials) {
    tags.push(cmsIndexTag("testimonial"))
    tags.push(cmsAllTag())
  }

  const docKinds: { key: "projects" | "journal" | "materials"; kind: CmsDocKind }[] = [
    { key: "projects", kind: "project" },
    { key: "journal", kind: "journal" },
    { key: "materials", kind: "material" },
  ]

  for (const { key, kind } of docKinds) {
    const handles = input[key]
    if (!handles || handles.length === 0) continue
    tags.push(cmsIndexTag(kind))
    for (const handle of handles) tags.push(cmsDocTag(kind, handle))
  }

  return [...new Set(tags)]
}

/** True when a body asks for at least one CMS tag. */
export const cmsRevalidateHasTarget = (input: CmsRevalidateBody) => collectCmsTags(input).length > 0
