import type { CollectionConfig } from "payload"

export const Users: CollectionConfig = {
  slug: "users",
  admin: {
    useAsTitle: "email",
  },
  auth: true,
  access: {
    create: async ({ req }) => {
      if (req.user) return true

      const { totalDocs } = await req.payload.count({
        collection: "users",
        overrideAccess: true,
        req,
      })

      return totalDocs === 0
    },
    update: ({ req }) => Boolean(req.user),
    delete: ({ req }) => Boolean(req.user),
  },
  fields: [],
  versions: false,
}
