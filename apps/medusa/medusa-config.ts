import type { Logger } from "@medusajs/framework/types"
import { logger as baseLogger } from "@medusajs/framework/logger"
import { defineConfig, loadEnv } from "@medusajs/framework/utils"

import { createRedactingLogger } from "./src/lib/security/redact"
import { captureLoggedError } from "./src/lib/observability/sentry"

import {
  assertRuntimeEnv,
  isEmailTransportConfigured,
  isMedusaBuildCommand,
  isPlaceholderValue,
  readRuntimeEnv,
} from "./src/lib/env"

loadEnv(process.env.NODE_ENV || "development", process.cwd())

const env = readRuntimeEnv()

// `medusa build` must run without runtime secrets (CI uses dummy values).
// Every other command validates the environment before boot.
if (!isMedusaBuildCommand()) {
  assertRuntimeEnv(env)
}

const modules: Array<Record<string, unknown>> = []

if (env.REDIS_URL) {
  modules.push({
    resolve: "@medusajs/medusa/workflow-engine-redis",
    options: {
      redis: {
        redisUrl: env.REDIS_URL,
      },
    },
  })
}

// Never register Stripe with the placeholder values from `.env.example`.
if (
  env.STRIPE_API_KEY &&
  env.STRIPE_WEBHOOK_SECRET &&
  !isPlaceholderValue(env.STRIPE_API_KEY) &&
  !isPlaceholderValue(env.STRIPE_WEBHOOK_SECRET)
) {
  modules.push({
    resolve: "@medusajs/medusa/payment",
    options: {
      providers: [
        {
          resolve: "@medusajs/medusa/payment-stripe",
          id: "stripe",
          options: {
            apiKey: env.STRIPE_API_KEY,
            webhookSecret: env.STRIPE_WEBHOOK_SECRET,
            capture: true,
          },
        },
      ],
    },
  })
}

if (
  env.R2_PUBLIC_ENDPOINT &&
  env.R2_PUBLIC_BUCKET &&
  env.R2_PUBLIC_ACCESS_KEY_ID &&
  env.R2_PUBLIC_SECRET_ACCESS_KEY &&
  env.R2_PUBLIC_URL
) {
  // `acl: false` omits the `x-amz-acl` header. Backblaze B2 does not support
  // object ACLs, and public access is configured on the bucket instead. R2 also
  // uses bucket-level public access, so the setting is safe for both providers.
  const publicFileOptions: Record<string, unknown> = {
    file_url: env.R2_PUBLIC_URL,
    access_key_id: env.R2_PUBLIC_ACCESS_KEY_ID,
    secret_access_key: env.R2_PUBLIC_SECRET_ACCESS_KEY,
    region: env.R2_PUBLIC_REGION ?? "auto",
    bucket: env.R2_PUBLIC_BUCKET,
    endpoint: env.R2_PUBLIC_ENDPOINT,
    acl: false,
  }

  // B2 supports virtual-hosted-style requests; path style is available as an
  // escape hatch for S3-compatible providers that do not.
  if (env.R2_PUBLIC_FORCE_PATH_STYLE === "true") {
    publicFileOptions.additional_client_config = { forcePathStyle: true }
  }

  modules.push({
    resolve: "@medusajs/medusa/file",
    options: {
      providers: [
        {
          resolve: "@medusajs/medusa/file-s3",
          id: "s3",
          options: publicFileOptions,
        },
      ],
    },
  })
}

// Keep Medusa's local provider for the `feed` channel in every environment.
// Register Resend only when real credentials are present, so development and CI
// never attempt to send email with `.env.example` placeholders.
const resendApiKey = env.RESEND_API_KEY
const resendFrom = env.RESEND_FROM

// One rule, shared with the commission notification subscriber: a live key
// beside a placeholder sender is not a configured transport.
if (resendApiKey && resendFrom && isEmailTransportConfigured(env)) {
  modules.push({
    resolve: "@medusajs/medusa/notification",
    options: {
      providers: [
        {
          resolve: "@medusajs/medusa/notification-local",
          id: "local",
          options: {
            name: "Local Notification Provider",
            channels: ["feed"],
          },
        },
        {
          resolve: "./src/modules/resend-notification",
          id: "resend",
          options: {
            channels: ["email"],
            apiKey: resendApiKey,
            from: resendFrom,
            storeName: env.STORE_NAME?.trim() || "3D Print Studio",
            storeUrl: env.STORE_CORS?.split(",")[0]?.trim(),
          },
        },
      ],
    },
  })
}

// FORMA commissions (§9.6). Registered in every environment: the module owns
// its own tables, and the Store/Admin routes plus the payment reconciler depend
// on it being resolvable. Its migration is applied with `medusa db:migrate`.
modules.push({
  resolve: "./src/modules/commissions",
})

// FORMA quotes (§9.7). Registered in every environment for the same reason:
// the Store and Admin quote routes plus the parser result route resolve the
// module by name, and its migration is applied with `medusa db:migrate`.
modules.push({
  resolve: "./src/modules/quotes",
})

// FORMA staff access (§8.7.3 G12, D-29): the ops | artist | finance | admin
// role grants that every Admin commission route checks with `requireRole`.
modules.push({
  resolve: "./src/modules/staff-access",
})

// FORMA verified reviews (§9.8 item 6). Registered in every environment: the
// Store read/write routes, the Admin moderation board and the storefront's
// rating summary all resolve it by name, and its migration is applied with
// `medusa db:migrate`.
modules.push({
  resolve: "./src/modules/reviews",
})

module.exports = defineConfig({
  // §8.7.3 J: every log line Medusa emits passes through this wrapper, so a
  // presigned URL, a bearer header, a client secret or an email address is
  // scrubbed before it reaches stdout — including the framework's own lines,
  // which a pino redact list could not reach because Medusa takes a Logger
  // instance here rather than pino options. `logger` is a top-level key, not a
  // `projectConfig` one.
  logger: createRedactingLogger(baseLogger as unknown as Logger, {
    // Every error Medusa logs — its own error handler's 5xx lines included —
    // becomes a Sentry event when a DSN is configured (§9.9).
    onError: captureLoggedError,
  }),
  projectConfig: {
    databaseUrl: env.DATABASE_URL,
    http: {
      storeCors: env.STORE_CORS ?? "",
      adminCors: env.ADMIN_CORS ?? "",
      authCors: env.AUTH_CORS ?? "",
      jwtSecret: env.JWT_SECRET ?? "",
      cookieSecret: env.COOKIE_SECRET ?? "",
    },
  },
  admin: {
    disable: env.ADMIN_DISABLED === "true",
    path: (env.ADMIN_PATH ?? "/app") as `/${string}`,
    backendUrl: env.ADMIN_BACKEND_URL,
  },
  modules,
})
