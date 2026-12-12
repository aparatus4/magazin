import "dotenv/config"
import { getPayload } from "payload"
import type { Payload } from "payload"

import config from "../payload.config"
import { isPlaceholderEnvValue } from "../lib/env"

const readBootstrapCredentials = () => {
  const email = process.env.CMS_FIRST_USER_EMAIL
  const password = process.env.CMS_FIRST_USER_PASSWORD
  const issues: string[] = []

  if (!email) {
    issues.push("CMS_FIRST_USER_EMAIL is required")
  } else if (email.length < 12 || isPlaceholderEnvValue(email) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    issues.push("CMS_FIRST_USER_EMAIL must be a non-placeholder email address of at least 12 characters")
  }

  if (!password) {
    issues.push("CMS_FIRST_USER_PASSWORD is required")
  } else if (password.length < 12 || isPlaceholderEnvValue(password) || /^(.)\1+$/.test(password)) {
    issues.push("CMS_FIRST_USER_PASSWORD must be a non-placeholder password of at least 12 characters")
  }

  if (issues.length > 0) {
    throw new Error(`Invalid first-user bootstrap environment:\n${issues.map((issue) => `- ${issue}`).join("\n")}`)
  }

  return { email: email as string, password: password as string }
}

const main = async () => {
  const { email, password } = readBootstrapCredentials()
  let payload: Payload | undefined

  try {
    payload = await getPayload({ config })
    const { totalDocs } = await payload.count({ collection: "users", overrideAccess: true })

    if (totalDocs > 0) {
      throw new Error("First-user bootstrap refused: at least one user already exists.")
    }

    const user = await payload.create({
      collection: "users",
      data: { email, password },
      overrideAccess: false,
    })

    console.log(`Created first admin user: ${user.id} <${user.email}>`)
  } finally {
    await payload?.destroy()
  }
}

try {
  await main()
} catch (error: unknown) {
  const password = process.env.CMS_FIRST_USER_PASSWORD ?? ""
  const message = error instanceof Error ? error.message : "Unknown error"
  console.error(`First-user bootstrap failed: ${password ? message.replaceAll(password, "[redacted]") : message}`)
  process.exit(1)
}
