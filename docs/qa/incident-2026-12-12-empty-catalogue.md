# Incident 2026-12-12 — the shop serves an empty catalogue

**Status: closed.** The shop serves the seeded 14 products again; the cause was not
in the storefront's catalogue code, and the gate that let it ship is now
`forma deploy`'s own.

## Symptom
- `https://www.3dprintstudio.ro/ro` and `/ro/shop` answered 200 with **0 product links**.
- Storefront logs repeated: `Failed to load the collection band` and `Hero product read failed`, Server Component digest `3227098399`. The real stack is swallowed by the production boundary.

## Ruled out (kept so the dead ends stay closed)
- **Medusa has the data**: from *inside* the storefront container,
  `fetch(MEDUSA_BACKEND_URL + "/store/products?limit=2", { headers: { "x-publishable-api-key": MEDUSA_PUBLISHABLE_KEY } })`
  returns `count: 14`.
- **Network**: the same container reaches `http://medusa:9000/health` → 200.
- **Environment**: `MEDUSA_PUBLISHABLE_KEY` present (`pk_a…`), `MEDUSA_BACKEND_URL=http://medusa:9000`.
- **Images**: rolling storefront and medusa back to `76c9278` and then `cd92595` did **not** restore the catalogue.

## What was actually wrong
Two separate faults, neither of them a code defect in the catalogue read.

### 1. The tags did not describe the images (the landmine)
Rollback testing ran `docker tag forma/storefront:76c9278 forma/storefront:da1cd84`
(and again with `cd92595`, for both images). On the box `:da1cd84` and `:cd92595`
are therefore the **same image ID** (`4ddb0221495c`, built 05:04 UTC, i.e. the
`cd92595` build), and no image built from `da1cd84` exists there at all. The
incident's "first bad image: `da1cd84`" was background information from a tag
that had already been overwritten — the box never ran a `da1cd84` build.

### 2. The deploy and a concurrent session crossed (the state)
A sibling session was deploying to the same host while this one ran; the two
`forma deploy` invocations shared one compose project and the storefront came up
mid-run on the inherited `:local` image. That image fails **its own** env gate
(`EnvironmentError: MEILISEARCH_HOST: must use https in production`) and answers
500 — which is the shape of a crossed deploy, not of committed code.

## Evidence (this session, on the box, against the live Medusa)
Four storefront images were run beside the live container, with the compose
service's own environment and the same API:

| image | `/ro/shop` | product links | log |
| --- | --- | --- | --- |
| `forma/storefront:4a33009` (the deployed tree) | 200 | **12 of 14** (page 1, "14 produse") | clean |
| `forma/storefront:0b8267d` | 200 | 12 | clean |
| `forma/storefront:local` (2026-12-11) | **500** | — | `MEILISEARCH_HOST: must use https in production` |
| live container (tag `:da1cd84`) | 200 | 12 | clean |

- `git diff cd92595 HEAD -- apps/storefront/src/components/home/collection-section.tsx apps/storefront/src/lib/medusa` is **empty**: the SDK client, the cached queries, the product mapper and the price boundary are byte-identical across the alleged range, so no commit in it could change the catalogue read. Only `hero-section.tsx` changed, by adding `getOverallRating()`, which catches everything.
- Medusa's request log shows the storefront's own queries answering **200 / 58,849 bytes** (`/store/products?region_id=…&limit=14&fields=…`), so nothing threw in the production path.
- The 0-product state could not be reproduced from any image that can still be identified.

## Fixed forward
1. **`forma deploy` reads the shop.** `deploy/bin/forma` gained `shop_product_links()` + `require_catalogue()`: it fetches `/ro/shop` from inside the storefront and counts `href="/ro/products/…"` in the served HTML. Fewer than one product link now fails the deploy after the env gate (previously it printed `✓ deployed`), and `forma doctor` reports an empty catalogue as a failure. The health check proves the shell renders; the env gate proves the configuration parses; neither ever looked at the catalogue, and that is exactly how this shipped.
2. **Tags made honest.** The deploy tags both images with the deployed commit; the inherited `:da1cd84` / `:cd92595` names were untagged so that no tag names a commit its layers do not contain.

## Rules that came out of it
- Never `docker tag` over a commit tag to test a rollback. Start the old image by its own tag, or by ID. A retag destroys the only record of what the box is running.
- The box is a single-writer resource. Serialise deploys; a crossed deploy shows up as a container on a `:local` image, and the catalogue gate is the cheap way to notice.
