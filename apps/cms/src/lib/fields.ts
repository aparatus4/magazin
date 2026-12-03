import type { Access, Field, PayloadRequest } from "payload"

/**
 * Shared field and access helpers for the FORMA CMS content model (§9.8).
 *
 * The CMS owns editorial content only: projects, journal articles, materials,
 * the homepage modules, About and testimonials. Commerce lives in Medusa, so no
 * collection here duplicates a product, price, order or review.
 */

type CollectionAccess = {
  read: Access
  create: Access
  update: Access
  delete: Access
}

/**
 * Drafts are editor-only; a published document is world-readable so the
 * storefront can fetch it server-side. Every mutation requires a signed-in
 * editor. The first editor is created by `bootstrap:first-user` (or the very
 * first public sign-up, guarded in `Users`).
 */
export const contentAccess: CollectionAccess = {
  read: ({ req }: { req: PayloadRequest }) => {
    if (req.user) return true
    return { _status: { equals: "published" } }
  },
  create: ({ req }: { req: PayloadRequest }) => Boolean(req.user),
  update: ({ req }: { req: PayloadRequest }) => Boolean(req.user),
  delete: ({ req }: { req: PayloadRequest }) => Boolean(req.user),
}

/** Lowercase, strip diacritics, collapse everything else to single hyphens. */
export const toSlug = (value: string): string =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 128)

/**
 * A stable URL slug. Derived from `source` when left blank, so an editor who
 * never touches the field still gets a usable URL; unique so two documents can
 * not share one.
 */
export const slugField = (source = "title"): Field => ({
  name: "slug",
  type: "text",
  required: true,
  unique: true,
  index: true,
  admin: {
    position: "sidebar",
    description:
      "URL segment: lowercase letters, numbers and hyphens. Derived from the title when left empty.",
  },
  hooks: {
    beforeValidate: [
      ({ value, data }) => {
        if (typeof value === "string" && value.trim().length > 0) {
          return toSlug(value)
        }
        const fallback = data && typeof data[source] === "string" ? (data[source] as string) : ""
        return toSlug(fallback)
      },
    ],
  },
})

/** A small set of SEO columns reused by every public content type (§8.1). */
export const seoFields = (): Field[] => [
  {
    name: "seo",
    type: "group",
    label: "SEO",
    fields: [
      {
        name: "title",
        type: "text",
        localized: true,
        admin: { description: "Overrides the document title in the meta tag." },
      },
      {
        name: "description",
        type: "textarea",
        localized: true,
        maxLength: 320,
      },
    ],
  },
]

/** A single cover image reference into the `media` collection. */
export const coverField = (name = "cover"): Field => ({
  name,
  type: "upload",
  relationTo: "media",
  required: true,
})
