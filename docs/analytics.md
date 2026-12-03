# Funnel analytics

§9.5 and §9.6 item 2341, decisions D-42 (Umami, self-hosted), D-44 (withdrawal
detaches the id) and D-45 (page-level events are reported by the server). This
note is the operator's half: which events exist, who emits each, and what has to
exist in Umami before either funnel can be read.

## The events

Only these names exist. The allowlist lives in
`packages/contracts/src/analytics.ts` and is enforced in three places: the
browser tracker, the storefront's beacon route and Medusa's sender.

### Portrait Studio

| event | emitted by | properties |
| --- | --- | --- |
| `portrait_start` | browser, after the brief is accepted | `subject_type`, `style_key`, `size_key`, `finish_key`, `plinth_key` |
| `portrait_photo_upload` | browser, after a batch finalizes | `photo_count` |
| `portrait_proof_view` | storefront server, when the commission page shows a proof | `proof_revision` |
| `portrait_proof_approved` | Medusa, on `proof_sent > approved` | `proof_revision` |
| `portrait_deposit` | Medusa, on the first deposit capture | — |
| `portrait_balance_paid` | Medusa, on the first balance capture | — |

### Shop

| event | emitted by | properties |
| --- | --- | --- |
| `view_item_list` | storefront server, when a list renders with items | `list_type` (`shop`/`category`/`collection`/`subcategory`), `list_handle`, `item_count` |
| `view_item` | storefront server, on a product page | `product_handle` |
| `add_to_cart` | storefront server action, after the line lands | `product_handle`, `quantity` |
| `begin_checkout` | storefront server, when checkout renders with a bag | `item_count` |
| `purchase` | Medusa, on `order.placed` | `order_id` |
| `search` | storefront server, when a query returns hits | `result_count` |
| `search_no_results` | storefront server, when a query returns none | `result_count` (`0`) |

Nothing else may ride an event: no gift note, filename, page URL, signed URL,
amount, charge id, commission id, customer id or search term. A property outside
the allowlist is a `400` from the route, never a silently dropped field.

The payment events carry no identifier at all. A Stripe charge id is a payment
identifier and does not belong in an analytics tool; the once-only guarantee
comes from the CAS claim that decides whether the capture is the first, not from
a value in the payload.

## Who reports what, and why

The split is by knowledge, not by fashion:

- **The browser** reports only what only it saw — a brief accepted, a batch of
  photos finished.
- **The storefront server** reports the pages it served: a list, a product, the
  bag-to-checkout step, a search. These were first written as a client component
  and moved (D-45): the shop, category, collection and product bodies are
  streamed inside `<Suspense>`, and client components inside those segments do
  not mount their effects in this app — measured, not assumed. A failed
  hydration must not delete a whole funnel.
- **Medusa** reports anything that must survive a closed tab: the approval, the
  two payments, and the purchase.

Server-reported page views are gated on the same consent cookie, skip RSC
prefetch renders, and POST inside `after()` so a slow collector never delays a
page. A page that reports a visit is per-visit: `reportPageView` calls
`connection()` first, so such a route can never be prerendered.

One navigation is one look even though the server renders the route twice in
`next dev` (two renders, byte-identical headers, ~250 ms apart). A one-minute,
bounded in-process memo collapses that pair; a real reload a minute later is a
new look and counts again.

## Attribution and the purchase

The anonymous id rides the brief (`analytics_id`) so Medusa's commission events
join the same visitor's portrait funnel.

For the shop it rides the **cart**: the storefront writes `analytics_id` into
`cart.metadata` at the address step, and Medusa copies cart metadata onto the
order at completion. `order.placed` is then read from `order.metadata` — a cart
that completes once cannot be reported twice by a refresh, and a client cannot
invent a purchase.

Two orders are deliberately not counted as shop purchases:

- the **commission-charge carts** (portrait deposit and balance), which carry
  `commission_id` in their metadata and whose own events already report them;
- any order whose visitor never consented — no id, nothing to attribute.

Redelivery is the remaining risk: Medusa's bus is at-least-once, so the
subscriber claims `forma:analytics:purchase:<order_id>` in Redis with `SET NX EX
30d` before sending. A replay finds the key and stays silent; if Redis cannot
answer, the event is sent anyway — a visible duplicate is correctable, a missing
sale is not.

## Consent

Umami sets no cookie and does not fingerprint, but the gate is an application
rule, not the vendor's: nothing is minted, stored or sent until the visitor turns
analytics on in the footer. Until then `forma_analytics_consent` is absent or
`denied`, there is no `forma_analytics_id`, and every tracker call returns
immediately.

Withdrawal is two steps, and both matter. The Server Action first calls
`POST /store/custom/commissions/analytics/withdraw`, which nulls
`commission.analytics_id` on the signed-in customer's rows in one transaction —
without it the deposit, approval and balance events would keep arriving for a
commission that was already started, while the footer said otherwise (D-44) —
and then the browser clears both cookies, which happens even if that call fails,
because a visitor's "off" must never depend on the network. Server-side events
for a commission created after the detach simply have no id and are dropped.

The anonymous id is 32 hex characters minted from `crypto.getRandomValues` at the
moment of consent. It is never projected by a DTO, never rendered in Admin, and
never accepted as a query parameter.

## Transport

```
browser ──POST /api/analytics/events──▶ storefront (validate, allowlist)
                                          └─POST UMAMI_URL/api/send──▶ umami
storefront server (page views, cart) ─────POST UMAMI_URL/api/send──▶ umami
Medusa (payment, approval, purchase) ─────POST UMAMI_URL/api/send──▶ umami
```

The browser never reaches the collector: no third-party origin, no CORS surface,
no page URL sent (the payload's `url` is always `/`, so a commission id in a path
cannot travel). The beacon route is same-origin-checked and rate-limited
(`analytics:event`, 120/min per address) and answers `204` when it forwards,
`202` when analytics is off or the collector is unreachable, `400` for a refused
body.

## Wiring it on the box

1. `deploy/.env`: `UMAMI_HOSTNAME` (the site's domain) and, once step 2 has run,
   `UMAMI_WEBSITE_ID`. The Caddy vhost is `ANALYTICS_HOST`; the compose file
   already passes `http://umami:3000` to both the storefront and Medusa as
   `UMAMI_URL`.
2. Bring the stack up, then create the website and the funnels with one command —
   it logs in, creates what is missing, and prints the id to paste into
   `deploy/.env`:

   ```sh
   UMAMI_URL=http://localhost:3000 \
   UMAMI_ADMIN_PASSWORD=<the admin password> \
   UMAMI_HOSTNAME=$UMAMI_HOSTNAME \
   pnpm --filter @forma/storefront umami:bootstrap
   # ... UMAMI_WEBSITE_ID=<uuid>
   ```

   Re-run it whenever the contract gains an event: it updates each report in
   place from `ANALYTICS_FUNNELS`, so the funnels follow the contract instead of
   drifting from it. Every report is saved with a 7-day default range and a
   30-day step window (the portrait steps really do span weeks); the window is
   minutes in Umami's API.
3. Restart the storefront and Medusa (`forma up`) so they pick the id up.

Until the id is set the routes stay silent by design: `verify:env` reports a
half-configured deployment, and `/api/analytics/events` answers `202` with
`x-analytics: off`.

## A local Umami, if the box is not up yet

This is what proved the plumbing here (2026-12-03): Umami **v2.20.2** from
source, against a second database on the dev Postgres (Neon) — `create database
umami`, then

```sh
git clone --depth 1 --branch v2.20.2 https://github.com/umami-software/umami.git
pnpm install --frozen-lockfile --dangerously-allow-all-builds   # pnpm 11 blocks postinstalls
DATABASE_TYPE=postgresql DATABASE_URL=.../umami pnpm build-db
DATABASE_TYPE=postgresql DATABASE_URL=.../umami pnpm update-db
DATABASE_TYPE=postgresql DATABASE_URL=.../umami APP_SECRET=<random> next dev -p 3005
```

The first boot seeds `admin` / `umami`; change it immediately on anything that
is not a throwaway. `pnpm dev` is enough — a production build is not needed to
create a website or read a funnel.

**Two pitfalls this found.** `/api/send` answers `200 {"beep":"boop"}` to a
request whose `User-Agent` its bot list matches, and drops the event silently —
`isbot` flags `HeadlessChrome`, so a headless test browser sends nothing unless
its agent is overridden (CDP `Network.setUserAgentOverride`). And a saved report
without a `parameters.dateRange` opens on "1 Issue" with an empty chart; the
bootstrap writes the range so nobody has to click it.

A funnel that silently stays empty is the failure this costs you an afternoon to
find: check `website_event` before believing a green HTTP status.

## What is proven, and what is not

Proven here (2026-12-03): the contract's allowlists and dedupe rules; the consent
gate's cookie arithmetic and the "no grant ⇒ no id" rule; the control in a real
browser (grant mints a 32-hex id, withdraw clears both cookies); the beacon route
end to end against a stub collector — the forwarded body is exactly
`{type:"event",payload:{website,hostname,url:"/",name,id,data}}` with no extra
keys, and a gift note, a foreign origin, a bad id and an oversized body are each
refused with their own marker; Medusa's mapping and sender against a stubbed
`fetch`; the withdrawal route against Neon with minted customer JWTs (401
unauthenticated, `cleared: 2` for one owner, another owner's row untouched,
repeat `0`); and the module migration on the live database.

**Against a real Umami v2.20.2** (local stand-in, one website, two funnels), all
thirteen events have been written through the real paths and read back from
`website_event`:

- portrait: start, upload, proof view, deposit, approval and balance, from the
  browser path and from `sendFunnelEvent`;
- shop: `view_item_list` for a category and for the shop, `view_item` for a
  product, `add_to_cart` from the cart Server Action (handle and quantity),
  `begin_checkout` from the checkout page, and `search` — each with the expected
  properties and none besides;
- `purchase`: a real order placed through the Store API with `analytics_id` in
  the cart metadata. The subscriber read the id off the order, claimed the
  ledger and sent `{order_id}`; re-emitting `order.placed` for the same order
  produced **no second row**.

`pnpm --filter @forma/storefront umami:bootstrap` created both reports
idempotently (a second run updated them in place and printed the same ids), and
the "Portrait Studio" funnel reported 1 visitor at all six steps.

**The whole shop funnel has since been driven through the real UI**, not just the
API: a consenting browser added a product to the bag, saved a Romanian address,
chose the courier, opened the Stripe Payment Element and paid with the `4242` test
card. The four events of that order — `view_item`, `add_to_cart`,
`begin_checkout`, `purchase` — share one `session_id` and one `visit_id` in
`website_event`, so the "Shop" funnel reads 1 visitor at each step, and the
`purchase` row carries the order id Medusa created. The card fields live in a
cross-origin Stripe iframe, so they are filled with real CDP input at coordinates
rather than by scripting the DOM; there is no page on the site that can read them,
which is the point.

Not yet: the box itself — Umami on the PidginHost VM with the real hostname and
its own database, which the same bootstrap command sets up; and the `purchase`
replay guard under real bus pressure, as opposed to a manual re-emit.
