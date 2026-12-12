import { authenticate, defineMiddlewares } from "@medusajs/framework/http"

import { MEDIA_RESULT_BODY_LIMIT } from "@forma/contracts/commission"
import { REVIEW_PHOTO_LIMITS } from "@forma/contracts/review"

import { ADMIN_BODY_LIMITS, STAFF_ROUTE_ROLES } from "../lib/staff-access/policy"
import { requireRole } from "../lib/staff-access/require-role"
import { authRateLimitGuard } from "../lib/security/auth-rate-limit"
import { marketingPublishRateLimitGuard } from "../lib/commissions/marketing-rate-limit"
import {
  COMMISSION_BODY_LIMITS,
  QUOTE_BODY_LIMITS,
  REVIEW_BODY_LIMITS,
} from "../lib/security/policy"
import {
  adminOriginGuard,
  commissionIdempotencyGuard,
  commissionOriginGuard,
  commissionRateLimitGuard,
  publicGalleryRateLimitGuard,
  publicReviewRateLimitGuard,
  quoteIdempotencyGuard,
  quoteRateLimitGuard,
  reviewRateLimitGuard,
} from "../lib/security/middleware"
import { QUOTE_FAILURE_BODY_LIMIT, QUOTE_RESULT_BODY_LIMIT } from "@forma/contracts/quote"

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

/**
 * The Admin family has the same shape and the same anchoring rule, with
 * `authenticate("user", ["session", "bearer", "api-key"])` instead of a
 * customer session. Authentication only proves the caller is a user; every route
 * below additionally runs `requireRole`, which reads the live grant rows, because
 * `authenticate("user")` is identity and never authority (§8.7.3 G12).
 */
export const COMMISSION_ADMIN_ROUTE_MATCHER =
  /^\/admin\/custom\/commissions(?:\/.*)?$/i

/**
 * The staff directory the commission board reads for its artist picker.
 *
 * Same anchoring rule, same guard order. It is a second family rather than a
 * child of the commission one because a directory has nothing to do with a
 * specific commission, and role resolution has to happen before any handler can
 * say which actions to show.
 */
export const STAFF_DIRECTORY_ROUTE_MATCHER = /^\/admin\/custom\/staff(?:\/.*)?$/i

/**
 * One body ceiling per Admin mutation, mirroring the Store family.
 *
 * Same rule as the Store caps: the body-parser registry matches with a plain
 * `RegExp.test(req.path)` and Express serves `/price`, `/price/` and
 * `/PRICE` as one route, so every matcher ends `(?:\/+)?$` with the `i` flag.
 */
export const COMMISSION_ADMIN_BODY_PARSER_ROUTES = [
  {
    matcher: /^\/admin\/custom\/commissions\/[^/]+\/assign(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: ADMIN_BODY_LIMITS.assign },
  },
  {
    matcher: /^\/admin\/custom\/commissions\/[^/]+\/transition(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: ADMIN_BODY_LIMITS.transition },
  },
  {
    matcher: /^\/admin\/custom\/commissions\/[^/]+\/price(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: ADMIN_BODY_LIMITS.price },
  },
  {
    matcher: /^\/admin\/custom\/commissions\/[^/]+\/proof(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: ADMIN_BODY_LIMITS.proof },
  },
  {
    matcher: /^\/admin\/custom\/commissions\/[^/]+\/checkout\/balance(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: ADMIN_BODY_LIMITS.checkout },
  },
  {
    matcher:
      /^\/admin\/custom\/commissions\/[^/]+\/charges\/[^/]+\/mismatch(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: ADMIN_BODY_LIMITS.mismatch },
  },
  {
    matcher:
      /^\/admin\/custom\/commissions\/[^/]+\/assets\/[^/]+\/marketing(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: ADMIN_BODY_LIMITS.marketing },
  },
  {
    // The staff proof upload (§12 B-1). Two small JSON bodies; the file itself
    // goes straight to the signed URL, never through this server.
    matcher:
      /^\/admin\/custom\/commissions\/[^/]+\/assets\/upload-intents(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: ADMIN_BODY_LIMITS.proofUpload },
  },
  {
    matcher:
      /^\/admin\/custom\/commissions\/[^/]+\/assets\/[^/]+\/finalize(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: ADMIN_BODY_LIMITS.proofFinalize },
  },
] satisfies Array<{
  matcher: RegExp
  methods: ("POST" | "GET" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "HEAD" | "ALL" | "USE")[]
  bodyParser: { sizeLimit: string }
}>

/**
 * The per-route authority checks. Each entry names the action and the roles it
 * admits — the same table `lib/staff-access/policy.ts` exposes for tests, so a
 * role change is one edit and the verifier asserts the matcher/role pairing.
 */
export const COMMISSION_ADMIN_ROLE_ROUTES = [
  {
    matcher: COMMISSION_ADMIN_ROUTE_MATCHER,
    methods: ["GET"],
    allowed: STAFF_ROUTE_ROLES.read,
  },
  {
    matcher: /^\/admin\/custom\/commissions\/[^/]+\/assign(?:\/+)?$/i,
    methods: ["POST"],
    allowed: STAFF_ROUTE_ROLES.assign,
  },
  {
    matcher: /^\/admin\/custom\/commissions\/[^/]+\/transition(?:\/+)?$/i,
    methods: ["POST"],
    allowed: STAFF_ROUTE_ROLES.transition,
  },
  {
    matcher: /^\/admin\/custom\/commissions\/[^/]+\/price(?:\/+)?$/i,
    methods: ["POST"],
    allowed: STAFF_ROUTE_ROLES.price,
  },
  {
    matcher: /^\/admin\/custom\/commissions\/[^/]+\/proof(?:\/+)?$/i,
    methods: ["POST"],
    allowed: STAFF_ROUTE_ROLES.proof,
  },
  {
    matcher: /^\/admin\/custom\/commissions\/[^/]+\/checkout\/balance(?:\/+)?$/i,
    methods: ["POST"],
    allowed: STAFF_ROUTE_ROLES.checkout,
  },
  {
    matcher:
      /^\/admin\/custom\/commissions\/[^/]+\/charges\/[^/]+\/mismatch(?:\/+)?$/i,
    methods: ["POST"],
    allowed: STAFF_ROUTE_ROLES.mismatch,
  },
  {
    // Publication and its withdrawal are one authority: whoever may put a
    // photograph in the gallery may take it out.
    matcher:
      /^\/admin\/custom\/commissions\/[^/]+\/assets\/[^/]+\/marketing(?:\/+)?$/i,
    methods: ["POST", "DELETE"],
    allowed: STAFF_ROUTE_ROLES.marketing,
  },
  {
    // Uploading and finalizing a proof is the same authority as sending one
    // (§12 B-1): the artist who draws it, and an admin. `ops` and `finance`
    // write no files into a commission.
    matcher:
      /^\/admin\/custom\/commissions\/[^/]+\/assets\/upload-intents(?:\/+)?$/i,
    methods: ["POST"],
    allowed: STAFF_ROUTE_ROLES.proof,
  },
  {
    matcher:
      /^\/admin\/custom\/commissions\/[^/]+\/assets\/[^/]+\/finalize(?:\/+)?$/i,
    methods: ["POST"],
    allowed: STAFF_ROUTE_ROLES.proof,
  },
] satisfies Array<{
  matcher: RegExp
  methods: ("POST" | "GET" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "HEAD" | "ALL" | "USE")[]
  allowed: readonly ("ops" | "artist" | "finance" | "admin")[]
}>

/**
 * The Admin quote family (§9.7 item 2577).
 *
 * Same anchoring and guard order as the commission family: identity first
 * (`authenticate("user")`), then the exact-Origin check, then one `requireRole`
 * per action. The matcher is separate from the Store quote matcher on purpose —
 * `/admin/custom/quotes` is a different audience with a different session, and a
 * shared expression is how one family's guard ends up on the other's routes.
 */
export const QUOTE_ADMIN_ROUTE_MATCHER = /^\/admin\/custom\/quotes(?:\/.*)?$/i

export const QUOTE_ADMIN_BODY_PARSER_ROUTES = [
  {
    matcher: /^\/admin\/custom\/quotes\/[^/]+\/assign(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: ADMIN_BODY_LIMITS.quoteAssign },
  },
  {
    matcher: /^\/admin\/custom\/quotes\/[^/]+\/(?:approve|reject|send)(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: ADMIN_BODY_LIMITS.quoteReview },
  },
  {
    matcher: /^\/admin\/custom\/quotes\/[^/]+\/price(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: ADMIN_BODY_LIMITS.quotePrice },
  },
  {
    matcher: /^\/admin\/custom\/quotes\/[^/]+\/replacement-upload(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: ADMIN_BODY_LIMITS.quoteReplacement },
  },
] satisfies Array<{
  matcher: RegExp
  methods: ("POST" | "GET" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "HEAD" | "ALL" | "USE")[]
  bodyParser: { sizeLimit: string }
}>

export const QUOTE_ADMIN_ROLE_ROUTES = [
  {
    matcher: QUOTE_ADMIN_ROUTE_MATCHER,
    methods: ["GET"],
    allowed: STAFF_ROUTE_ROLES.quoteRead,
  },
  {
    matcher: /^\/admin\/custom\/quotes\/[^/]+\/assign(?:\/+)?$/i,
    methods: ["POST"],
    allowed: STAFF_ROUTE_ROLES.quoteAssign,
  },
  {
    matcher: /^\/admin\/custom\/quotes\/[^/]+\/approve(?:\/+)?$/i,
    methods: ["POST"],
    allowed: STAFF_ROUTE_ROLES.quotePrice,
  },
  {
    matcher: /^\/admin\/custom\/quotes\/[^/]+\/reject(?:\/+)?$/i,
    methods: ["POST"],
    allowed: STAFF_ROUTE_ROLES.quoteReview,
  },
  {
    matcher: /^\/admin\/custom\/quotes\/[^/]+\/send(?:\/+)?$/i,
    methods: ["POST"],
    allowed: STAFF_ROUTE_ROLES.quotePrice,
  },
  {
    matcher: /^\/admin\/custom\/quotes\/[^/]+\/price(?:\/+)?$/i,
    methods: ["POST"],
    allowed: STAFF_ROUTE_ROLES.quotePrice,
  },
  {
    matcher: /^\/admin\/custom\/quotes\/[^/]+\/replacement-upload(?:\/+)?$/i,
    methods: ["POST"],
    allowed: STAFF_ROUTE_ROLES.quoteReview,
  },
] satisfies Array<{
  matcher: RegExp
  methods: ("POST" | "GET" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "HEAD" | "ALL" | "USE")[]
  allowed: readonly ("ops" | "artist" | "finance" | "admin")[]
}>

/**
 * One body ceiling per Store mutation, so an oversized JSON body is refused while streaming.
 *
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

/**
 * The private-media worker's result sink.
 *
 * No session, no role, no CORS: the request is server-to-server and proves
 * itself with an HMAC over the raw body (`lib/media/result-auth.ts`), so adding
 * `authenticate()` here would be the wrong guard. The body cap is the only
 * middleware-level rule — the handler reads `req.rawBody`, which the framework's
 * JSON parser keeps for exactly this kind of signature check.
 */
/**
 * The only anonymous route family (D-39). Exported so the verifier can assert
 * the matcher against real paths: a gallery route that fell through to the
 * customer matcher would answer 401 to every visitor, and one mis-anchored the
 * other way would swallow a lookalike prefix.
 */
export const PUBLIC_GALLERY_ROUTE_MATCHER = /^\/store\/custom\/gallery(?:\/.*)?(?:\/+)?$/i

export const MEDIA_RESULT_BODY_PARSER_ROUTES = [
  {
    matcher: /^\/internal\/custom\/media\/results(?:\/+)?$/i,
    methods: ["POST"],
    // `preserveRawBody` is what puts the exact bytes on `req.rawBody`; without
    // it the signature can only be checked over a re-serialised object, which is
    // not the thing the worker signed.
    bodyParser: { sizeLimit: MEDIA_RESULT_BODY_LIMIT, preserveRawBody: true },
  },
] satisfies Array<{
  matcher: RegExp
  methods: ("POST" | "GET" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "HEAD" | "ALL" | "USE")[]
  bodyParser: { sizeLimit: string; preserveRawBody?: boolean }
}>

/**
 * Every customer quote endpoint — the collection POST and every nested route
 * under it — requires an authenticated customer. The anchoring rules are the
 * commission family's, for the same measured reasons: consume the whole path
 * (Express 5 only applies a RegExp `use()` layer on a full match), keep `i`
 * (routes are case-insensitive), and refuse a lookalike prefix such as
 * `/store/custom/quotesXYZ`.
 */
export const QUOTE_STORE_ROUTE_MATCHER = /^\/store\/custom\/quotes(?:\/.*)?$/i

/**
 * The review family (§9.8 item 6), split by audience rather than by path alone.
 *
 * `GET /store/custom/reviews` and `/summary` are public — a product page and the
 * reviews index load for a visitor — while `POST` on the collection and
 * `GET /eligible` are the customer's own. One matcher over the whole family
 * would force authentication onto the public reads, so the family is anchored
 * once and the guards below are method- or path-scoped. Both patterns consume
 * the whole path and keep `i`, for the same measured reason as the others:
 * Express 5 only applies a RegExp layer on a full match and serves routes
 * case-insensitively.
 */
export const REVIEW_STORE_FAMILY = /^\/store\/custom\/reviews(?:\/.*)?$/i

export const REVIEW_STORE_COLLECTION = /^\/store\/custom\/reviews(?:\/+)?$/i

/** The customer's photo family: POST on the collection, DELETE on one photo. */
export const REVIEW_PHOTO_ROUTE =
  /^\/store\/custom\/reviews\/[^/]+\/photos(?:\/[^/]+)?(?:\/+)?$/i

export const REVIEW_STORE_ELIGIBLE = /^\/store\/custom\/reviews\/eligible(?:\/+)?$/i

export const REVIEW_ADMIN_ROUTE_MATCHER = /^\/admin\/custom\/reviews(?:\/.*)?$/i

export const REVIEW_MODERATE_ROUTE = /^\/admin\/custom\/reviews\/[^/]+\/moderate(?:\/+)?$/i

/**
 * One body ceiling per review mutation, on the same rule as the quote caps: the
 * registry tests `req.path` against the matcher, so a `$`-anchored pattern with
 * no trailing-slash tolerance silently falls back to the 100 KB default parser.
 */
export const REVIEW_BODY_PARSER_ROUTES = [
  {
    matcher: /^\/store\/custom\/reviews(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: REVIEW_BODY_LIMITS.submit },
  },
  {
    // A photo body is base64 inside JSON: the contract's own ceiling, so the
    // parser and the schema cannot disagree about what "too large" means.
    matcher: /^\/store\/custom\/reviews\/[^/]+\/photos(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: REVIEW_PHOTO_LIMITS.body },
  },
  {
    matcher: /^\/admin\/custom\/reviews\/[^/]+\/moderate(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: REVIEW_BODY_LIMITS.moderate },
  },
] satisfies Array<{
  matcher: RegExp
  methods: ("POST" | "GET" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "HEAD" | "ALL" | "USE")[]
  bodyParser: { sizeLimit: string }
}>

/**
 * Who may call what on the review board. Reading the queue is an ops view;
 * publishing a customer's words is `ops|admin`, never `artist` or `finance`.
 */
export const REVIEW_ADMIN_ROLE_ROUTES = [
  {
    matcher: REVIEW_ADMIN_ROUTE_MATCHER,
    methods: ["GET" as const],
    allowed: STAFF_ROUTE_ROLES.reviewRead,
  },
  {
    matcher: REVIEW_MODERATE_ROUTE,
    methods: ["POST" as const],
    allowed: STAFF_ROUTE_ROLES.reviewModerate,
  },
]

/**
 * One body ceiling per quote mutation. Same rule as the commission caps: the
 * registry matches with `RegExp.test(req.path)`, so every matcher ends
 * `(?:\/+)?$` with the `i` flag or a trailing-slash/upper-case variant silently
 * gets the framework's 100 KB default parser instead.
 */
export const QUOTE_BODY_PARSER_ROUTES = [
  {
    matcher: /^\/store\/custom\/quotes(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: QUOTE_BODY_LIMITS.create },
  },
  {
    matcher: /^\/store\/custom\/quotes\/[^/]+\/assets\/upload-intents(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: QUOTE_BODY_LIMITS["upload-intent"] },
  },
  {
    matcher: /^\/store\/custom\/quotes\/[^/]+\/assets\/[^/]+\/finalize(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: QUOTE_BODY_LIMITS.finalize },
  },
  {
    matcher: /^\/store\/custom\/quotes\/[^/]+\/accept(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: QUOTE_BODY_LIMITS.accept },
  },
  {
    matcher: /^\/store\/custom\/quotes\/[^/]+\/checkout(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: QUOTE_BODY_LIMITS.checkout },
  },
  {
    matcher: /^\/store\/custom\/quotes\/[^/]+\/complete(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: QUOTE_BODY_LIMITS.complete },
  },
] satisfies Array<{
  matcher: RegExp
  methods: ("POST" | "GET" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "HEAD" | "ALL" | "USE")[]
  bodyParser: { sizeLimit: string }
}>

/**
 * The analysis supervisor's failure report.
 *
 * No session, no role, no CORS: the caller is a service and proves itself with
 * an HMAC over the raw body plus a single-use nonce (`lib/quotes/failure-auth.ts`).
 * `preserveRawBody` is required for exactly the reason it is on the media sink.
 */
export const QUOTE_FAILURE_BODY_PARSER_ROUTES = [
  {
    matcher: /^\/internal\/custom\/quotes\/analysis-failures(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: QUOTE_FAILURE_BODY_LIMIT, preserveRawBody: true },
  },
] satisfies Array<{
  matcher: RegExp
  methods: ("POST" | "GET" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "HEAD" | "ALL" | "USE")[]
  bodyParser: { sizeLimit: string; preserveRawBody?: boolean }
}>

/**
 * The parser's analysis result.
 *
 * Same credential shape as the failure report and a different keyring; the cap
 * is the V1 document plus envelope room. `preserveRawBody` is what lets the
 * route verify the exact bytes the supervisor signed.
 */
export const QUOTE_RESULT_BODY_PARSER_ROUTES = [
  {
    matcher: /^\/internal\/custom\/quotes\/analysis-results(?:\/+)?$/i,
    methods: ["POST"],
    bodyParser: { sizeLimit: QUOTE_RESULT_BODY_LIMIT, preserveRawBody: true },
  },
] satisfies Array<{
  matcher: RegExp
  methods: ("POST" | "GET" | "PUT" | "PATCH" | "DELETE" | "OPTIONS" | "HEAD" | "ALL" | "USE")[]
  bodyParser: { sizeLimit: string; preserveRawBody?: boolean }
}>

export default defineMiddlewares({
  routes: [
    {
      // The framework's own credential endpoints, which no custom family covers
      // and Medusa does not throttle: without this, a public origin answers
      // unlimited password guesses against staff and customer accounts. Keyed by
      // the attempted email (ten an hour) and, loosely, by address — a studio or
      // a mobile carrier puts many people behind one IP, so the address budget
      // must never be the thing that locks a real user out.
      matcher: /^\/auth\/(?:user|customer)\/(?!providers(?:\/|$))[^/]+(?:\/(?:register|reset-password|update))?(?:\/+)?$/i,
      methods: ["POST"],
      middlewares: [authRateLimitGuard],
    },
    ...COMMISSION_BODY_PARSER_ROUTES,
    ...COMMISSION_ADMIN_BODY_PARSER_ROUTES,
    ...QUOTE_ADMIN_BODY_PARSER_ROUTES,
    ...MEDIA_RESULT_BODY_PARSER_ROUTES,
    ...QUOTE_BODY_PARSER_ROUTES,
    ...QUOTE_FAILURE_BODY_PARSER_ROUTES,
    ...QUOTE_RESULT_BODY_PARSER_ROUTES,
    ...REVIEW_BODY_PARSER_ROUTES,
    {
      // The review family (§9.8 item 6). The write is the customer's, the reads
      // are public, and the two are guarded separately rather than by a single
      // matcher that would force authentication onto a visitor-facing page.
      matcher: REVIEW_STORE_COLLECTION,
      methods: ["POST"],
      middlewares: [
        authenticate("customer", ["session", "bearer"]),
        commissionOriginGuard,
        reviewRateLimitGuard,
      ],
    },
    {
      // "What may I review?" is the customer's own question about their own
      // orders; ownership comes from the session, never the query.
      matcher: REVIEW_STORE_ELIGIBLE,
      middlewares: [authenticate("customer", ["session", "bearer"]), commissionOriginGuard],
    },
    {
      // Photos are the customer's own upload against their own pending review.
      // Same guard order as the collection write: identity, then Origin, then the
      // per-identity budget — a photo is a decode and an upload, not a text row.
      matcher: REVIEW_PHOTO_ROUTE,
      methods: ["POST", "DELETE"],
      middlewares: [
        authenticate("customer", ["session", "bearer"]),
        commissionOriginGuard,
        reviewRateLimitGuard,
      ],
    },
    {
      matcher: REVIEW_STORE_FAMILY,
      methods: ["GET"],
      middlewares: [publicReviewRateLimitGuard],
    },
    {
      // The review board: identity and the CSRF shape first, then one role gate
      // per action — the same order as the commission and quote families, for
      // the same reason (`requireRole` needs the actor `authenticate` set).
      matcher: REVIEW_ADMIN_ROUTE_MATCHER,
      middlewares: [
        authenticate("user", ["session", "bearer", "api-key"]),
        adminOriginGuard,
      ],
    },
    ...REVIEW_ADMIN_ROLE_ROUTES.map((route) => ({
      matcher: route.matcher,
      methods: route.methods,
      middlewares: [requireRole(route.allowed)],
    })),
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
    {
      // The quote family: the same order and the same rules, with its own
      // budget table and its own replay exclusions (upload intents and the
      // checkout route are outside the stored-response surface).
      matcher: QUOTE_STORE_ROUTE_MATCHER,
      middlewares: [
        authenticate("customer", ["session", "bearer"]),
        commissionOriginGuard,
        quoteRateLimitGuard,
        quoteIdempotencyGuard,
      ],
    },
    {
      /*
       * The one anonymous route family (D-39): a visitor lists consented works
       * and follows a signed thumbnail. No `authenticate` — that is the point —
       * but the address budget still applies, because the thumbnail route mints
       * a credential per request. Anchored like every other matcher so
       * `/store/custom/galleryXYZ` is not swallowed.
       */
      matcher: PUBLIC_GALLERY_ROUTE_MATCHER,
      middlewares: [publicGalleryRateLimitGuard],
    },
    {
      // Identity, then the CSRF shape. `requireRole` entries below run after
      // this one, so they always have an authenticated user to look up.
      matcher: COMMISSION_ADMIN_ROUTE_MATCHER,
      middlewares: [
        authenticate("user", ["session", "bearer", "api-key"]),
        adminOriginGuard,
      ],
    },
    ...COMMISSION_ADMIN_ROLE_ROUTES.map((route) => ({
      matcher: route.matcher,
      methods: route.methods,
      middlewares: [requireRole(route.allowed)],
    })),
    {
      // The quote board: identity and the CSRF shape first, then one role gate
      // per action. Same order as the commission family, for the same reason —
      // `requireRole` needs the actor `authenticate` established.
      matcher: QUOTE_ADMIN_ROUTE_MATCHER,
      middlewares: [
        authenticate("user", ["session", "bearer", "api-key"]),
        adminOriginGuard,
      ],
    },
    ...QUOTE_ADMIN_ROLE_ROUTES.map((route) => ({
      matcher: route.matcher,
      methods: route.methods,
      middlewares: [requireRole(route.allowed)],
    })),
    {
      // After `requireRole`, which attaches `staff_user_id`: the budget is per
      // staff account, not per address. Publication is rare and public-facing.
      matcher:
        /^\/admin\/custom\/commissions\/[^/]+\/assets\/[^/]+\/marketing(?:\/+)?$/i,
      methods: ["POST", "DELETE"],
      middlewares: [marketingPublishRateLimitGuard()],
    },
    {
      matcher: STAFF_DIRECTORY_ROUTE_MATCHER,
      middlewares: [
        authenticate("user", ["session", "bearer", "api-key"]),
        adminOriginGuard,
      ],
    },
    {
      matcher: STAFF_DIRECTORY_ROUTE_MATCHER,
      methods: ["GET"],
      middlewares: [requireRole(STAFF_ROUTE_ROLES.read)],
    },
  ],
})
