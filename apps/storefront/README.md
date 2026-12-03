# @forma/storefront

Next.js App Router storefront for FORMA. Pinned to Next.js `16.4.6`, React
`19.3.1`, and Medusa JS SDK `2.23.1`.

## Local setup

1. Copy `.env.example` to `.env.local` and fill in local values. The publishable
   key comes from the Medusa seed output; never commit it.
2. Start the Medusa backend (`pnpm --filter @forma/medusa dev`).
3. From the repository root:

   ```powershell
   pnpm install
   pnpm --filter @forma/storefront dev
   ```

The storefront runs at `http://localhost:3000` and redirects `/` to `/ro`.

## Commands

```powershell
pnpm --filter @forma/storefront dev
pnpm --filter @forma/storefront build
pnpm --filter @forma/storefront typecheck
pnpm --filter @forma/storefront lint
pnpm --filter @forma/storefront test
pnpm --filter @forma/storefront verify:env
```

`build` succeeds without a running Medusa instance: catalogue reads are
request-time data behind `<Suspense>`, so the static shell prerenders and the
catalogue streams in at request time.

`verify:env` is the deployment gate. It validates the production environment and
exits non-zero on a missing or placeholder Medusa credential, a non-HTTPS or
loopback origin, an indicative EUR rate older than a year, a malformed chat
destination, or any `NEXT_PUBLIC_*` variable that looks like a secret. Values are
never printed — only variable names and reasons. Set
`VERIFY_ENV_MODE=development` to check a local file instead.

`test` runs the environment-validator suite (`node --test test/`), which imports
the schema directly — it needs no browser, server, or credentials.

## Cart data layer

`src/lib/cart/` is the only place a cart id or a cart mutation is handled:

| File | Responsibility |
| --- | --- |
| `policy.ts` | Pure contract: cookie flags, id/quantity validation, the cart guard, the cart summary DTO, and quantity intents. Importable by tests. |
| `cookie.ts` | `HttpOnly`, `Secure` in production, `SameSite=Lax` cart cookie (`forma_cart`, 30 days). |
| `get-cart.ts` | Uncached, server-only cart read with an explicit field list, then the guard. |
| `create-cart.ts` | Creates the Romania RON cart, verifies it, stores the cookie. |
| `mutate-cart.ts` | Add/update/remove, re-verifying region, sales channel, customer binding, line eligibility, and server totals before and after every mutation. |

Rules the layer enforces:

- The client sends only ids and intents — never a price, quantity target,
  discount, or owner. Quantity buttons derive the next value from the cart Medusa
  returned.
- Every read checks the region, the RON currency, the sales channel (when
  `MEDUSA_SALES_CHANNEL_ID` is set), the customer binding, the line ids, and the
  stored totals against the line totals.
- Availability is checked against the Store API catalogue, which the publishable
  key scopes to the storefront sales channel, so a variant from another channel
  or a product without a positive calculated price cannot be added.
- Cart reads never use `use cache`; catalogue caching stays in
  `src/lib/medusa/queries`.

Cookie writes only work from a Server Action or Route Handler, so
`createCart`/`writeCartId` must never run during a Server Component render.

## Catalogue caching and invalidation

`src/lib/medusa/queries/catalog.ts` marks every catalogue read `use cache` with
an explicit `cacheLife` ceiling and `cacheTag` tags from
`src/lib/medusa/cache-tags.ts`:

| Tag | Covers | Cleared by |
| --- | --- | --- |
| `medusa:catalog` | product lists, category lists, product reads | any catalogue change |
| `medusa:product:<handle>` | one product | that product |
| `medusa:category:<handle>` | one category page | that category |
| `medusa:collection:<handle>` | one collection page | that collection's products change |
| `medusa:region` | the Romania region | region/tax changes |

Handles are validated as lowercase slugs before they become tags, so a bad
handle fails loudly instead of producing an untaggable cache entry.

Only `POST /api/revalidate` clears them, and only with a valid
`x-forma-signature: sha256=<hex>` HMAC-SHA256 over the exact request body using
`REVALIDATE_SECRET`. It fails closed: no secret configured → `503`; bad or
missing signature → `401`; unknown keys or an empty action → `400`; body over
8 KB → `413`. Revalidation uses the `max` profile, so the next request is served
stale content while the refresh runs rather than a cold blocking miss.

```bash
BODY='{"catalog":true,"productHandles":["arch-bust"],"collectionHandles":["ready-to-ship"]}'
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$REVALIDATE_SECRET" -hex | awk '{print $NF}')
curl -X POST https://forma.example/api/revalidate \
  -H "x-forma-signature: sha256=$SIG" -d "$BODY"
```

Catalogue data must never be fetched by a Client Component, and cart, customer,
checkout, quote, and commission reads must not use `use cache` at all — they are
per-customer and must stay uncached.

## Search (Meilisearch)

`src/lib/search/` is the whole search surface. The browser never holds a
Meilisearch key; it calls `GET /api/search` and nothing else.

| File | Responsibility |
| --- | --- |
| `documents.ts` | Pure document contract: the index name, settings, and the product/category → document builders. Importable by tests. |
| `request.ts` | Pure request/DTO contract: bounded term and page size, hit validation, suggestion links. Importable by tests. |
| `meilisearch.server.ts` | The only Meilisearch client. Reads the key through `getSearchConfig()`, fails soft. |
| `sync.server.ts` | Reads the publishable Store API and replaces the document set. |
| `components/search/search-field.tsx` | Client typeahead over `/api/search`; the plain GET form still works without JavaScript. |

Routes:

- `GET /api/search?q=<term>&limit=<1-10>` → `200 { query, available, reason,
  total, tookMs, suggestions }`. A term under 2 characters answers with an empty
  list; a malformed `limit` is `400`. Everything is `no-store` and `noindex`.
- `POST /api/search/sync` → full catalogue resync. Signed exactly like
  `/api/revalidate` (`x-forma-signature: sha256=<hex>` over the raw body with
  `REVALIDATE_SECRET`), so the index cannot be rewritten anonymously.

A degraded search answers `200` with `available: false` and a reason
(`disabled`, `unreachable`, `unindexed`, `rejected`); the typeahead then stays
closed and the catalogue page is unaffected. Search is never a launch
dependency, but `verify:env` requires the host and key as a pair in production.

Local instance (no Docker, no root):

```bash
# one-time, from https://github.com/meilisearch/meilisearch/releases
curl -sL -o ~/.local/bin/meilisearch \
  https://github.com/meilisearch/meilisearch/releases/latest/download/meilisearch-linux-amd64
chmod +x ~/.local/bin/meilisearch

meilisearch --db-path ~/.local/share/meilisearch/data.ms \
  --http-addr 127.0.0.1:7700 --master-key "$MEILISEARCH_API_KEY" --no-analytics
```

Set `MEILISEARCH_HOST=http://localhost:7700` and a real `MEILISEARCH_API_KEY`
(at least 16 bytes — Meilisearch rejects a shorter master key), then sync:

```bash
BODY='{"scope":"catalog"}'
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$REVALIDATE_SECRET" | awk '{print $NF}')
curl -X POST localhost:3000/api/search/sync \
  -H 'content-type: application/json' -H "x-forma-signature: sha256=$SIG" -d "$BODY"
```

The report is `{ documents, products, categories, removed, tasks, target,
durationMs }`. A sync replaces the whole set — unpublished products leave the
index — and an over-limit catalogue fails loudly instead of indexing a subset.

Only published products and their categories are indexed, from the same
publishable Store API the pages use. Carts, customers, orders, quotes,
commissions and private uploads have no document shape and must never gain one
(PLAN.md §8.7).

## Environment

`src/lib/env/schema.ts` is the single source of truth for configuration:
Zod shapes plus the deployment policy. `src/lib/env/index.ts` exposes the
server-only accessors (`getMedusaEnv`, `getSiteUrl`, `getChatDestinations`,
`getCurrencyDisplay`) and never leaks a value into an error message.

- Development tolerates missing values, loopback HTTP, and unknown
  `NEXT_PUBLIC_*` names so a clean checkout builds and renders its fallbacks.
- Production requires HTTPS absolute origins with no path, a `pk_` publishable
  key that matches its `NEXT_PUBLIC_` counterpart, and a valid, recent
  `EUR_TO_RON_DISPLAY_RATE`/`_DATE` pair.
- Anything named like a secret (`*_SECRET`, `*_PRIVATE*`, `*_TOKEN`,
  `*_PASSWORD`, `*_CREDENTIAL`, `*_ADMIN_KEY`) fails in every mode if published
  as `NEXT_PUBLIC_*`.
- Browser Medusa settings must match the server ones, so both clients use one
  backend origin and one key.

Render paths never read the clock: Next.js blocks `new Date()` during
prerendering, so the EUR-rate freshness rule is enforced only by `verify:env`
and `assertDeploymentConfig()`. Call those from a deployment script, never from
a component.

## Structure

- `src/app/[locale]/layout.tsx` is the root layout: it owns `<html>`/`<body>`,
  fonts, global CSS, metadata, and `NextIntlClientProvider`.
- `src/app/[locale]/(store)/` holds the public shell (announcement, header,
  footer) and the pages beneath it.
- `src/app/global-not-found.tsx` handles unmatched routes because the root
  layout lives under a dynamic segment (`experimental.globalNotFound`).
- `src/proxy.ts` is the next-intl locale proxy (Next 16 renamed middleware).
- `src/lib/medusa/` contains the Store API client, queries, and the product
  mapper that validates `metadata.forma` against `@forma/contracts`.

## Routes

| Route | Notes |
| --- | --- |
| `/[locale]` | Home: hero, trust strip, portrait feature, studio picks, disciplines, custom printing, projects, proof bands |
| `/[locale]/shop` | Full catalogue with `?q=` search |
| `/[locale]/shop/[category]` | Ten seeded disciplines, prerendered |
| `/[locale]/products/[handle]` | Product detail with specs, variants, add-to-bag for priced variants, provisional and indicative EUR notes |
| `/[locale]/portrait-studio` | Process, sizes, pricing on request |
| `/[locale]/custom-printing` | Capabilities and quote policy |
| `/[locale]/projects` | Case-study index, designed empty state until real projects exist |
| `/[locale]/materials` | Resin, filament, nylon, care |
| `/[locale]/reviews` | Verified-reviews policy, designed empty state |
| `/[locale]/about` | Studio positioning |
| `/[locale]/cart` | Server-rendered bag: lines, quantity intents, RON totals with indicative EUR, checkout labelled as opening at launch |

`app/sitemap.ts` and `app/robots.ts` emit localized URLs; the sitemap reads the
live catalogue per request.

## Routing and currency

- Public routes are `/ro` (default) and `/en`. `localeDetection` is off, so `/`
  always lands on `/ro` regardless of `Accept-Language`.
- Romanian is primary; English is secondary. Canonical and `hreflang`
  alternates are emitted per page.
- RON is authoritative for catalogue prices, carts, checkout, orders, payment,
  analytics purchase values, and JSON-LD.
- EUR is an indicative display only, labelled with its rate. It is hidden
  entirely when `EUR_TO_RON_DISPLAY_RATE` is missing, empty, or a placeholder.
  Never send a converted EUR value to Medusa, checkout, payment, analytics, or
  structured data.

## Data honesty

- Reviews and projects render designed empty states; no invented ratings,
  counts, or case studies.
- Product availability and lead times come from Medusa metadata, not badges.
- Prices carry a provisional marker while `metadata.data_status` is
  `provisional`.
- Online ordering is labelled as opening at launch until checkout ships.
