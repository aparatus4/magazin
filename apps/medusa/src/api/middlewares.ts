import { authenticate, defineMiddlewares } from "@medusajs/framework/http"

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
 *
 * TODO(plan): rate limiting, CSRF protection and idempotency keys for this
 * route family are a later plan item and are deliberately not implemented here.
 */
export const COMMISSION_STORE_ROUTE_MATCHER =
  /^\/store\/custom\/commissions(?:\/.*)?$/

export default defineMiddlewares({
  routes: [
    {
      matcher: COMMISSION_STORE_ROUTE_MATCHER,
      middlewares: [authenticate("customer", ["session", "bearer"])],
    },
  ],
})
