import type {
  MedusaNextFunction,
  MedusaResponse,
} from "@medusajs/framework/http"

import { takeTokens } from "../security/store"
import type { StaffRequest } from "../staff-access/require-role"

/**
 * A publication is rare and consequential (§9.6 item 2355): it puts a
 * customer's photograph in public. The budget is per staff user, not per
 * address, because the caller is always authenticated staff and the useful
 * control is "this account is scripting publish/unpublish".
 *
 * It runs after `requireRole`, which is what attaches `staff_user_id`; a request
 * that reached here without one is refused rather than metered anonymously.
 */
export const MARKETING_PUBLISH_RATE = {
  perUser: 30,
  burst: 5,
  windowMs: 60 * 60 * 1000,
} as const

export function marketingPublishRateLimitGuard() {
  return async function marketingPublishRateLimit(
    req: StaffRequest,
    res: MedusaResponse,
    next: MedusaNextFunction
  ): Promise<void> {
    const actorId =
      req.staff_user_id ??
      (req.auth_context?.actor_type === "user" &&
      typeof req.auth_context.actor_id === "string"
        ? req.auth_context.actor_id
        : null)

    if (!actorId) {
      res.status(401).json({
        type: "unauthorized",
        code: "AUTHENTICATION_REQUIRED",
        message: "Admin authentication is required",
      })
      return
    }

    const result = await takeTokens([
      {
        key: `forma:rl:commission:marketing:user:${actorId}`,
        allowance: MARKETING_PUBLISH_RATE.perUser,
        windowMs: MARKETING_PUBLISH_RATE.windowMs,
        capacity: MARKETING_PUBLISH_RATE.burst,
      },
    ])

    if (result.allowed) {
      next()
      return
    }

    const retryAfterSeconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000))
    res.setHeader("Retry-After", String(retryAfterSeconds))
    res.status(429).json({
      type: "rate_limited",
      code: "RATE_LIMITED",
      message: `Too many marketing publication actions; retry in ${retryAfterSeconds}s`,
    })
  }
}
