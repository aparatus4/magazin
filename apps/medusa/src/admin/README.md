# Admin Customizations

You can extend the Medusa Admin to add widgets and new pages. Your customizations interact with API routes to provide merchants with custom functionalities.

## FORMA extensions

- `widgets/provisional-data-warning.tsx` — product-detail sidebar warning. It is
  shown only when the product's `metadata.data_status` is `provisional`, which
  the seed sets on every catalogue product until launch prices are approved.
  The widget uses `@medusajs/ui` (pinned `4.3.1`).
- `i18n/index.ts` — empty namespace map; add Admin translations here when a
  custom string needs one.
- `routes/commissions/page.tsx` — the staff work queue: status / artist /
  due-before filters bound to `GET /admin/custom/commissions`, a paged table and
  an honest empty state. `routes/commissions/[id]/page.tsx` is the detail board:
  summary, linked orders, private asset previews, charges, the event trail, the
  pricing snapshot and the action cards (transition, assignment, send proof,
  price, balance checkout, mismatch resolution).
- `lib/api.ts` — the board's request helper (see the deployment note below),
  `lib/types.ts` — the DTO shapes it renders, `lib/roles.ts` — which controls a
  role may see, `lib/commission-state.ts` — the status/transition mirror, and
  `lib/format.ts` — money in RON minor units, dates, labels.
- Build with `pnpm --filter @forma/medusa admin:build`. The output is
  `.medusa/admin`.

### Talking to the API from a custom page

Medusa's documented shape for a custom admin route is `fetch("/admin/…", { credentials: "include" })`:
the dashboard session is a cookie, and every `/admin/custom/**` route is behind
`authenticate("user", ["session", "bearer", "api-key"])`. `lib/api.ts` does that
and also covers the standalone-host case:

- `__BACKEND_URL__` prefixes the request when the dashboard is hosted separately
  (its origin must be in `ADMIN_CORS`, because the Admin commission routes check
  the exact `Origin` on every mutation);
- with `ADMIN_AUTH_TYPE=jwt` the bearer token is read from local storage at
  `__JWT_TOKEN_STORAGE_KEY__` instead of relying on the cookie.

Two constraints are not obvious until they break:

- **Do not import runtime values from `@forma/contracts` in admin code.** The
  package compiles to CommonJS and `medusa develop` serves it as a source module,
  so a named import fails at load ("does not provide an export named …") even
  though the production build interops it. Type-only imports are fine. The
  status/transition tables live in `lib/commission-state.ts`, and
  `verify:staff-access` asserts them equal to the contract.
- **A proof preview is a server decision, not an image URL.** The board asks
  `GET /admin/custom/commissions/:id/assets/:asset_id/preview` for a 300 s signed
  GET; when no `R2_DOWNLOAD_SIGNER_*` credential is provisioned the route answers
  a coded `503 MEDIA_NOT_CONFIGURED` and the page shows that message. Do not add
  a client-side fallback to a bucket URL.

> Learn more about Admin Extensions in [this documentation](https://docs.medusajs.com/learn/fundamentals/admin).

## Example: Create a Widget

A widget is a React component that can be injected into an existing page in the admin dashboard.

For example, create the file `src/admin/widgets/product-widget.tsx` with the following content:

```tsx title="src/admin/widgets/product-widget.tsx"
import { defineWidgetConfig } from "@medusajs/admin-sdk"

// The widget
const ProductWidget = () => {
  return (
    <div>
      <h2>Product Widget</h2>
    </div>
  )
}

// The widget's configurations
export const config = defineWidgetConfig({
  zone: "product.details.after",
})

export default ProductWidget
```

This inserts a widget with the text “Product Widget” at the end of a product’s details page.