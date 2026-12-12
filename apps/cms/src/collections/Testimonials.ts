import type { CollectionConfig } from "payload"

import { contentAccess } from "../lib/fields"
import { revalidateCollectionHook } from "../lib/revalidate"

/**
 * Attributed testimonials (§5.4). These are NOT verified product reviews — the
 * verified review module lives in Medusa (§5.3). `permission` is required so a
 * quote can never be published without the author's consent on record.
 */
export const Testimonials: CollectionConfig = {
  slug: "testimonials",
  labels: { singular: "Testimonial", plural: "Testimonials" },
  admin: {
    useAsTitle: "name",
    defaultColumns: ["name", "context", "permission", "_status"],
    group: "Content",
  },
  versions: { drafts: true },
  access: contentAccess,
  hooks: { afterChange: [revalidateCollectionHook("testimonial")] },
  fields: [
    {
      name: "quote",
      type: "textarea",
      required: true,
      localized: true,
      maxLength: 600,
    },
    { name: "name", type: "text", required: true },
    {
      name: "context",
      type: "text",
      localized: true,
      admin: { description: "Role, place or project, shown beside the name." },
    },
    {
      name: "productOrService",
      type: "text",
      admin: { description: "Medusa product handle or service slug this testimonial relates to." },
    },
    {
      name: "permission",
      type: "checkbox",
      required: true,
      defaultValue: false,
      admin: {
        description:
          "The person has agreed, in writing, to this quote being published. Unchecked entries can be saved as drafts but must never be published.",
      },
    },
    { name: "image", type: "upload", relationTo: "media" },
  ],
}
