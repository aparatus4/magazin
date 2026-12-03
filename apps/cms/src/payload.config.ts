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
