import "dotenv/config"
import { existsSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { getPayload } from "payload"
import type { Payload } from "payload"

import config from "../payload.config"
import { LEGACY_PROJECTS, type LegacyProjectSeed } from "./content/legacy-projects"

/**
 * Seeds the six legacy project case studies into Payload (§5.5, §9.8 item 2).
 *
 * Run: `pnpm --dir apps/cms seed:projects` (idempotent - safe to repeat).
 *
 * Three properties worth stating, because each one is a failure mode avoided:
 *
 * 1. **Idempotent by slug.** A second run updates the documents it created
 *    instead of duplicating them, so the command is safe to re-run after a
 *    copy change and safe to run on a fresh database.
 * 2. **Media is uploaded once.** Each cover is uploaded into the Media
 *    collection under its own file name and reused afterwards, so the CMS owns
 *    its copy of the image instead of the storefront serving it from its public
 *    folder. The upload is skipped when a document with that file name exists.
 * 3. **English only, published.** The legacy copy is English; the Romanian
 *    fields are left empty on purpose (see the generated content module). The
 *    documents are published so the storefront serves them, and the storefront
 *    labels the Romanian route until real translations land.
 */

const dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(dirname, "../../../..")

/** One lexical paragraph. The only rich-text shape the storefront renders. */
const richText = (text: string) => ({
  root: {
    type: "root",
    format: "" as const,
    indent: 0,
    version: 1,
    direction: "ltr" as const,
    children: [
      {
        type: "paragraph",
        format: "" as const,
        indent: 0,
        version: 1,
        direction: "ltr" as const,
        textFormat: 0,
        children: [
          {
            type: "text",
            detail: 0,
            format: 0,
            mode: "normal" as const,
            style: "",
            text,
            version: 1,
          },
        ],
      },
    ],
  },
})

const coverFields = (seed: LegacyProjectSeed) => ({
  title: seed.title,
  slug: seed.slug,
  client: seed.client,
  location: seed.location,
  year: seed.year,
  services: seed.services.map((name) => ({ name })),
  materials: seed.materials,
  duration: seed.duration,
  brief: richText(seed.brief),
  process: richText(seed.process),
  seo: { title: seed.title, description: seed.brief },
  _status: "published" as const,
})

const ensureMedia = async (payload: Payload, seed: LegacyProjectSeed) => {
  const filename = path.basename(seed.cover)
  const existing = await payload.find({
    collection: "media",
    where: { filename: { equals: filename } },
    limit: 1,
    overrideAccess: true,
  })

  if (existing.docs.length > 0) return existing.docs[0].id

  const filePath = path.join(repoRoot, seed.cover)
  if (!existsSync(filePath)) {
    throw new Error(`Missing cover image for ${seed.slug}: ${seed.cover}`)
  }

  const media = await payload.create({
    collection: "media",
    data: { alt: seed.alt },
    filePath,
    overrideAccess: true,
  })

  return media.id
}

const main = async () => {
  const payload = await getPayload({ config })

  try {
    for (const seed of LEGACY_PROJECTS) {
      const cover = await ensureMedia(payload, seed)

      const existing = await payload.find({
        collection: "projects",
        where: { slug: { equals: seed.slug } },
        limit: 1,
        draft: true,
        overrideAccess: true,
      })

      const data = { ...coverFields(seed), cover }

      const doc =
        existing.docs.length > 0
          ? await payload.update({
              collection: "projects",
              id: existing.docs[0].id,
              data,
              locale: "en",
              overrideAccess: true,
            })
          : await payload.create({
              collection: "projects",
              data,
              locale: "en",
              overrideAccess: true,
            })

      const action = existing.docs.length > 0 ? "updated" : "created"
      console.log(`${action} ${seed.slug} (${doc.id})`)
    }

    const { totalDocs } = await payload.count({
      collection: "projects",
      overrideAccess: true,
    })
    console.log(`projects in the CMS: ${totalDocs}`)
  } finally {
    await payload.destroy()
  }
}

try {
  await main()
} catch (error: unknown) {
  const message = error instanceof Error ? error.message : "Unknown error"
  console.error(`Project seed failed: ${message}`)
  process.exit(1)
}
