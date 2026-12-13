import type { GlobalConfig } from "payload"

import { contentAccess } from "../lib/fields"
import { revalidateGlobalHook } from "../lib/revalidate"

/**
 * Homepage modules (§4.4 / §5.4): hero slides, featured collection, selected
 * products and projects, the announcement bar. Product and project references
 * are handles/slugs, never duplicated content.
 */
export const HomePage: GlobalConfig = {
  slug: "homepage",
  label: "Homepage",
  admin: { group: "Content" },
  versions: { drafts: true },
  access: contentAccess,
  hooks: { afterChange: [revalidateGlobalHook("homepage")] },
  fields: [
    {
      name: "announcement",
      type: "group",
      fields: [
        { name: "enabled", type: "checkbox", defaultValue: false },
        { name: "text", type: "text", localized: true },
      ],
    },
    {
      name: "heroSlides",
      type: "array",
      maxRows: 5,
      localized: true,
      fields: [
        { name: "eyebrow", type: "text" },
        { name: "title", type: "text", required: true },
        { name: "copy", type: "textarea", maxLength: 400 },
        { name: "image", type: "upload", relationTo: "media" },
        {
          name: "ctas",
          type: "array",
          maxRows: 2,
          fields: [
            { name: "label", type: "text", required: true },
            { name: "href", type: "text", required: true },
          ],
        },
      ],
    },
    {
      name: "featuredCollection",
      type: "text",
      admin: { description: "Medusa collection handle for the studio-picks band." },
    },
    {
      name: "selectedProducts",
      type: "array",
      maxRows: 12,
      fields: [{ name: "handle", type: "text", required: true }],
    },
    {
      name: "selectedProjects",
      type: "array",
      maxRows: 6,
      fields: [{ name: "slug", type: "text", required: true }],
    },
  ],
}
