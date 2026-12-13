import type { CollectionConfig } from "payload"

import { contentAccess, seoFields, slugField } from "../lib/fields"
import { revalidateCollectionHook } from "../lib/revalidate"

/** Material library entries (§5.4), rendered at `/materials`. */
export const Materials: CollectionConfig = {
  slug: "materials",
  labels: { singular: "Material", plural: "Materials" },
  admin: {
    useAsTitle: "name",
    defaultColumns: ["name", "slug", "processes", "_status"],
    group: "Content",
  },
  versions: { drafts: true },
  access: contentAccess,
  hooks: { afterChange: [revalidateCollectionHook("material")] },
  fields: [
    { name: "name", type: "text", required: true, localized: true },
    slugField("name"),
    {
      name: "processes",
      type: "select",
      hasMany: true,
      options: ["FDM", "SLA", "SLS", "MJF"].map((value) => ({ label: value, value })),
    },
    {
      name: "properties",
      type: "group",
      fields: [
        { name: "strength", type: "text", localized: true },
        { name: "heatResistance", type: "text", localized: true },
        { name: "foodSafe", type: "text", localized: true },
        { name: "uvStability", type: "text", localized: true },
      ],
    },
    {
      name: "colors",
      type: "array",
      fields: [
        { name: "name", type: "text", required: true, localized: true },
        { name: "hex", type: "text" },
      ],
    },
    { name: "care", type: "richText", localized: true },
    { name: "description", type: "richText", localized: true },
    { name: "image", type: "upload", relationTo: "media" },
    {
      name: "compatibleProducts",
      type: "array",
      admin: { description: "Medusa product handles for internal linking." },
      fields: [{ name: "handle", type: "text", required: true }],
    },
    ...seoFields(),
  ],
}
