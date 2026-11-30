# @forma/storefront

Next.js App Router storefront for FORMA. Pinned to Next.js `16.4.3`, React
`19.3.1`, and Medusa JS SDK `2.22.1`.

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
```

`build` succeeds without a running Medusa instance: catalogue reads are
request-time data behind `<Suspense>`, so the static shell prerenders and the
catalogue streams in at request time.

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
| `/[locale]/products/[handle]` | Product detail with specs, variants, provisional and indicative EUR notes |
| `/[locale]/portrait-studio` | Process, sizes, pricing on request |
| `/[locale]/custom-printing` | Capabilities and quote policy |
| `/[locale]/projects` | Case-study index, designed empty state until real projects exist |
| `/[locale]/materials` | Resin, filament, nylon, care |
| `/[locale]/reviews` | Verified-reviews policy, designed empty state |
| `/[locale]/about` | Studio positioning |
| `/[locale]/cart` | Empty-bag state; online ordering is labelled as opening at launch |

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
