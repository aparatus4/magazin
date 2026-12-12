import { APIError } from "payload"
import type { CollectionConfig } from "payload"

export const MAX_PUBLIC_MEDIA_BYTES = 10 * 1024 * 1024

const PUBLIC_IMAGE_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"] as const

export const Media: CollectionConfig = {
  slug: "media",
  admin: {
    description:
      "Public editorial and catalogue assets only. Never upload portrait photographs, proofs, quotes, or other private customer files; those belong in the private Phase 3 R2 pipeline.",
  },
  access: {
    read: () => true,
    create: ({ req }) => Boolean(req.user),
    update: ({ req }) => Boolean(req.user),
    delete: ({ req }) => Boolean(req.user),
  },
  fields: [
    {
      name: "alt",
      type: "text",
      required: true,
    },
  ],
  hooks: {
    beforeValidate: [
      ({ data, req }) => {
        if (!req.file) return data

        if (
          typeof data?.filesize !== "number" ||
          !Number.isSafeInteger(data.filesize) ||
          data.filesize < 0 ||
          data.filesize > MAX_PUBLIC_MEDIA_BYTES
        ) {
          throw new APIError("Public media uploads must be 10 MB or smaller.", 413)
        }

        return data
      },
    ],
  },
  upload: {
    // Public editorial/catalogue images only; private customer media uses R2.
    mimeTypes: [...PUBLIC_IMAGE_MIME_TYPES],
    constructorOptions: {
      failOn: "error",
      limitInputPixels: 40_000_000,
    },
    resizeOptions: {
      width: 2560,
      height: 2560,
      fit: "inside",
      withoutEnlargement: true,
    },
    imageSizes: [
      {
        name: "thumbnail",
        width: 320,
        withoutEnlargement: true,
      },
      {
        name: "card",
        width: 768,
        withoutEnlargement: true,
      },
      {
        name: "full",
        width: 1920,
        withoutEnlargement: true,
      },
    ],
  },
}
