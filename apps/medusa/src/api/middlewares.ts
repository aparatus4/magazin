import { authenticate, defineMiddlewares } from "@medusajs/framework/http"

import {
  COMMISSION_BODY_LIMITS,
} from "../lib/security/policy"
import {
  commissionIdempotencyGuard,
  commissionOriginGuard,
  commissionRateLimitGuard,
} from "../lib/security/middleware"

/**
 * Every customer commission endpoint — the collection POST and every nested
 * route under it — requires an authenticated customer. One matcher covers the
 * whole family so a new nested route cannot ship unauthenticated by omission.
 *
 * The pattern must consume the whole path: Express 5 only applies a RegExp
 * `use()` layer when the expression matches the full request path, so the
 * prefix-only form (`^/store/custom/commissions`) would protect the collection
 * and silently miss `/commissions/:id/...`. `(?:/.*)?` keeps the family
 * together and still refuses `/store/custom/commissionsXYZ`.
 *
 * `session` first is the storefront's cookie session; `bearer` covers the
 * storefront's server-side calls. The actor is still derived per request from
 * `req.auth_context` in each handler: authentication proves identity, never
 * ownership.
 */
export const COMMISSION_STORE_ROUTE_MATCHER =
  /^\/store\/custom\/commissions(?:\/.*)?$/i

/** One body ceiling per mutation, so an oversized JSON body is refused while streaming. */
/**
 * The body-parser registry matches with a plain `RegExp.test(req.path)`, and
 * Express serves `/commissions`, `/commissions/` and `/STORE/CUSTOM/COMMISSIONS`
 * as the same route — so an anchored, case-sensitive matcher silently hands each
 * variant the framework's default 100 KB parser instead of the route cap
 * (verified live: a 20 KB body to `/store/custom/commissions/` reached the
 * handler and was only refused by the zod length rule). Every matcher therefore
 * ends `\/?$` and carries the `i` flag, and `verify:route-hardening` asserts a
 * trailing-slash *and* an upper-case variant for each entry.
 */
export const COMMISSION_BODY_PARSER_ROUTES = [
  {
    matcher: /^\/store\/custom\/commissions(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: COMMISSION_BODY_LIMITS.create },
  },
  {
    matcher: /^\/store\/custom\/commissions\/[^/]+\/assets\/upload-intents(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: COMMISSION_BODY_LIMITS["upload-intent"] },
  },
  {
    matcher: /^\/store\/custom\/commissions\/[^/]+\/assets\/[^/]+\/finalize(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: COMMISSION_BODY_LIMITS.finalize },
  },
  {
    matcher: /^\/store\/custom\/commissions\/[^/]+\/checkout\/(?:deposit|balance)(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: COMMISSION_BODY_LIMITS.checkout },
  },
  {
    matcher: /^\/store\/custom\/commissions\/[^/]+\/proof\/(?:approval|changes)(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: COMMISSION_BODY_LIMITS.proof },
  },
] satisfies Array<{
  matcher: RegExp
  methods: ("POST" | "GET" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "HEAD" | "ALL" | "USE")[]
  bodyParser: { sizeLimit: string }
}>

export default defineMiddlewares({
  routes: [
    ...COMMISSION_BODY_PARSER_ROUTES,
    {
      matcher: COMMISSION_STORE_ROUTE_MATCHER,
      middlewares: [
        authenticate("customer", ["session", "bearer"]),
        // Origin → rate limit → idempotency. The last two need the actor that
        // the first middleware established.
        commissionOriginGuard,
        commissionRateLimitGuard,
        commissionIdempotencyGuard,
      ],
    },
  ],
})
