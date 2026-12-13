import { postgresAdapter } from "@payloadcms/db-postgres"
import { lexicalEditor } from "@payloadcms/richtext-lexical"
import path from "path"
import { buildConfig } from "payload"
import { fileURLToPath } from "url"

import { Journal } from "./collections/Journal"
import { Materials } from "./collections/Materials"
import { Media } from "./collections/Media"
import { Projects } from "./collections/Projects"
import { Testimonials } from "./collections/Testimonials"
import { Users } from "./collections/Users"
import { About } from "./globals/About"
import { HomePage } from "./globals/HomePage"
import { cmsEnv } from "./lib/env"

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)
const env = cmsEnv()

export default buildConfig({
  admin: {
    user: Users.slug,
    importMap: {
      baseDir: path.resolve(dirname),
    },
  },
  collections: [Users, Media, Projects, Journal, Materials, Testimonials],
  globals: [HomePage, About],
  cors: [env.CMS_PUBLIC_URL],
  csrf: [env.CMS_PUBLIC_URL],
  editor: lexicalEditor(),
  secret: env.PAYLOAD_SECRET,
  serverURL: env.CMS_PUBLIC_URL,
  typescript: {
    outputFile: path.resolve(dirname, "payload-types.ts"),
  },
  db: postgresAdapter({
    pool: {
      connectionString: env.DATABASE_URL,
    },
    /**
     * Payload's tables live in their own Postgres schema, not in `public`
     * beside Medusa's 151. Two reasons, and the alternative was weighed:
     *
     * 1. The editorial content is the owner's and must be in the nightly dump.
     *    A separate *database* (the shape `umami` uses) would leave the CMS out
     *    of `deploy/bin/backup.sh`, which dumps `POSTGRES_DB` only — so the
     *    isolation would trade a collision risk for a backup hole. One database
     *    with two schemas is dumped and restored in one consistent snapshot.
     * 2. Payload owns the whole schema, so an editor-added field can never touch
     *    a commerce table, and `\dt payload.*` vs `\dt public.*` is a proof a
     *    reviewer can read.
     *
     * `push` is pinned to the non-production branch because a deployment must
     * apply committed migrations (`payload migrate`, run by `forma deploy`), not
     * diff the live schema on boot; a dev server keeps the push behaviour the
     * migration files are generated from.
     */
    schemaName: "payload",
    push: process.env.NODE_ENV !== "production",
  }),
  localization: {
    locales: [
      { code: "ro", label: "Română" },
      { code: "en", label: "English" },
    ],
    fallback: true,
    defaultLocale: "ro",
  },
})
