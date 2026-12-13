import type { GlobalConfig } from "payload"

import { contentAccess, seoFields } from "../lib/fields"
import { revalidateGlobalHook } from "../lib/revalidate"

/** About / studio page (§5.4): story, team, machines, values, press, SEO. */
export const About: GlobalConfig = {
  slug: "about",
  label: "About / Studio",
  admin: { group: "Content" },
  versions: { drafts: true },
  access: contentAccess,
  hooks: { afterChange: [revalidateGlobalHook("about")] },
  fields: [
    { name: "story", type: "richText", localized: true },
    {
      name: "team",
      type: "array",
      fields: [
        { name: "name", type: "text", required: true },
        { name: "role", type: "text", localized: true },
        { name: "bio", type: "textarea", localized: true, maxLength: 800 },
        { name: "photo", type: "upload", relationTo: "media" },
      ],
    },
    {
      name: "machines",
      type: "array",
      fields: [
        { name: "name", type: "text", required: true },
        { name: "purpose", type: "text", localized: true },
        { name: "specs", type: "textarea", localized: true, maxLength: 500 },
      ],
    },
    {
      name: "values",
      type: "array",
      localized: true,
      fields: [
        { name: "title", type: "text", required: true },
        { name: "copy", type: "textarea", maxLength: 400 },
      ],
    },
    {
      name: "gallery",
      type: "array",
      fields: [{ name: "image", type: "upload", relationTo: "media", required: true }],
    },
    {
      name: "press",
      type: "array",
      fields: [
        { name: "outlet", type: "text", required: true },
        { name: "url", type: "text" },
        { name: "date", type: "date", admin: { date: { pickerAppearance: "dayOnly" } } },
      ],
    },
    ...seoFields(),
  ],
}
