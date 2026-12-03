import type { MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"

import {
  turnstileError,
  turnstileGate,
  verifyTurnstileToken,
} from "./turnstile"

/**
 * The one place commission creation asks for a challenge (§8.7.3 I).
 *
 * The route calls this before the workflow, so a refused brief never reaches the
 * database. Three decisions are kept here rather than in the route:
 *
 * - **who is "new"** — read from the Customer module's own `created_at`, never
 *   from anything the browser sends;
 * - **what "not configured" means** — a warning once per process in development,
 *   and a hard `verify:env` requirement in production, so the gap is loud in the
 *   one place it can be fixed;
 * - **which refusals are which** — missing token `400`, rejected token `403`,
 *   Cloudflare unreachable `503`.
 */

const TURNSTILE_SECRET_ENV = "TURNSTILE_SECRET_KEY"

let warnedNotConfigured = false

function configuredSecret(): string | undefined {
  const value = process.env[TURNSTILE_SECRET_ENV]?.trim()
  return value && value.length > 0 ? value : undefined
}

async function customerCreatedAt(
  container: MedusaContainer,
  customerId: string
): Promise<Date | null> {
  try {
    const customer = container.resolve(Modules.CUSTOMER) as {
      retrieveCustomer(id: string, config?: unknown): Promise<{ created_at?: unknown }>
    }
    const row = await customer.retrieveCustomer(customerId, { select: ["id", "created_at"] })
    const created = row?.created_at
    return created instanceof Date ? created : typeof created === "string" ? new Date(created) : null
  } catch {
    // Unknown means "treat as new": a challenge is cheap, a bypass is not.
    return null
  }
}

export async function assertTurnstileForCreation(input: {
  container: MedusaContainer
  customerId: string
  token: string | null
  remoteIp?: string | null
  now?: Date
}): Promise<void> {
  const secret = configuredSecret()
  const gate = turnstileGate({
    secret,
    customerCreatedAt: await customerCreatedAt(input.container, input.customerId),
    now: input.now ?? new Date(),
  })

  if (!gate.required) {
    if (gate.reason === "not_configured" && !warnedNotConfigured) {
      warnedNotConfigured = true
      // Code only: the message names the variable the operator must set and
      // nothing about the customer. `verify:env` fails a production boot.
      console.warn(
        `[security] TURNSTILE_NOT_CONFIGURED — new accounts are not challenged; set ${TURNSTILE_SECRET_ENV} before launch.`
      )
    }
    return
  }

  const result = await verifyTurnstileToken({
    secret: secret as string,
    token: input.token,
    remoteIp: input.remoteIp ?? null,
  })
  if (!result.ok) throw turnstileError(result.code)
}
