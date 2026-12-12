import type { CollectionConfig } from "payload"

import { contentAccess, coverField, seoFields, slugField } from "../lib/fields"
import { revalidateCollectionHook } from "../lib/revalidate"

/** Project case studies (§5.4), rendered at `/projects/[slug]`. */
export const Projects: CollectionConfig = {
  slug: "projects",
  labels: { singular: "Project", plural: "Projects" },
  admin: {
    useAsTitle: "title",
    defaultColumns: ["title", "slug", "client", "_status", "updatedAt"],
    group: "Content",
  },
  versions: { drafts: true },
  access: contentAccess,
  hooks: { afterChange: [revalidateCollectionHook("project")] },
  fields: [
    { name: "title", type: "text", required: true, localized: true },
    slugField(),
    {
      type: "row",
      fields: [
        { name: "client", type: "text", localized: true, admin: { width: "50%" } },
        { name: "location", type: "text", localized: true, admin: { width: "25%" } },
        { name: "year", type: "number", admin: { width: "25%" } },
      ],
    },
    {
      name: "services",
      type: "array",
      localized: true,
      fields: [{ name: "name", type: "text", required: true }],
    },
    {
      type: "row",
      fields: [
        {
          name: "materials",
          type: "text",
          localized: true,
          admin: {
            width: "50%",
            description: 'The material note a reader sees, e.g. "Porcelain, satin finish".',
          },
        },
        {
          name: "duration",
          type: "text",
          localized: true,
          admin: { width: "50%", description: 'Elapsed studio time, e.g. "17 studio days".' },
        },
      ],
    },
    {
      name: "productsUsed",
      type: "array",
      admin: {
        description:
          "Medusa product handles only. The CMS never duplicates product data (price, stock, media).",
      },
      fields: [{ name: "handle", type: "text", required: true }],
    },
    coverField(),
    {
      name: "gallery",
      type: "array",
      fields: [{ name: "image", type: "upload", relationTo: "media", required: true }],
    },
    { name: "brief", type: "richText", localized: true },
    { name: "challenge", type: "richText", localized: true },
    { name: "process", type: "richText", localized: true },
    { name: "result", type: "richText", localized: true },
    { name: "clientQuote", type: "textarea", localized: true, maxLength: 600 },
    ...seoFields(),
  ],
}
