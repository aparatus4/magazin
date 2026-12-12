import type { CollectionConfig } from "payload"

import { contentAccess, coverField, seoFields, slugField } from "../lib/fields"
import { revalidateCollectionHook } from "../lib/revalidate"

/** Journal articles (§5.4), rendered at `/journal/[slug]`. */
export const Journal: CollectionConfig = {
  slug: "journal",
  labels: { singular: "Journal article", plural: "Journal" },
  admin: {
    useAsTitle: "title",
    defaultColumns: ["title", "slug", "author", "publishedAt", "_status"],
    group: "Content",
  },
  versions: { drafts: true },
  access: contentAccess,
  hooks: { afterChange: [revalidateCollectionHook("journal")] },
  fields: [
    { name: "title", type: "text", required: true, localized: true },
    slugField(),
    {
      name: "excerpt",
      type: "textarea",
      required: true,
      localized: true,
      maxLength: 320,
    },
    coverField(),
    {
      name: "body",
      type: "richText",
      required: true,
      localized: true,
    },
    {
      type: "row",
      fields: [
        { name: "author", type: "text", admin: { width: "50%" } },
        {
          name: "publishedAt",
          type: "date",
          admin: { width: "50%", date: { pickerAppearance: "dayOnly" } },
        },
      ],
    },
    {
      name: "categories",
      type: "array",
      localized: true,
      fields: [{ name: "name", type: "text", required: true }],
    },
    {
      name: "relatedProducts",
      type: "array",
      admin: { description: "Medusa product handles for internal linking." },
      fields: [{ name: "handle", type: "text", required: true }],
    },
    ...seoFields(),
  ],
}
