# The complete quote checkout, end to end — 2026-12-13

§9.7 item "Verify the complete test checkout". This is the record of one
continuous run against the local stack: a customer's file becomes a priced,
paid order, and every refusal beside it is asserted rather than described.

The chain had been proven in pieces — `verify:quote-checkout` starts at an
accepted quote it writes into the database by hand, `verify:quote-admin` drives
the staff board with fixtures it inserts, `verify:quotes` runs the lifecycle
against in-memory doubles. What was missing was the seam between them: a real
customer session creating a real quote, a real PUT into the private gateway, the
real parser's document delivered through the signed sink, a staff member pricing
what came back, and that same customer paying for it.

## What ran

| Piece | Command | Result |
| --- | --- | --- |
| Dev server | `cd apps/medusa && pnpm run dev` (port 9000, Neon) | ready |
| Private storage | `~/.local/share/forma-dev-storage/start.sh` (port 9100) | ready |
| Queue | Redis on 127.0.0.1:6379 | connected |
| The continuous run | `cd apps/medusa && pnpm exec medusa exec <probe-checkout.ts>` | **79 passed, 0 failed** |
| Checkout verifier | `pnpm --dir apps/medusa verify:quote-checkout` | **17/0** |
| Admin verifier | `MEDUSA_VERIFY_URL=http://127.0.0.1:9000 pnpm --dir apps/medusa verify:quote-admin` | **94/0** (was 87/7, see F-1) |
| Store routes | `MEDUSA_VERIFY_URL=http://127.0.0.1:9000 pnpm --dir apps/medusa verify:quote-routes` | **131/0, 0 skipped** |
| Result sink | `MEDUSA_VERIFY_URL=http://127.0.0.1:9000 pnpm --dir apps/medusa verify:quote-result-sink` | **19/0** |
| Lifecycle | `pnpm --dir apps/medusa verify:quotes` | **46/0** |
| Private storage agrees | `pnpm --dir apps/medusa verify:object-existence` | **12/0**, `assets=0 required_objects=0 listed_objects=0` |
| Types and lint | `pnpm typecheck`, `pnpm lint` | clean (lint: 0 errors, 4 pre-existing CMS-migration warnings) |

The harness is a one-off probe, not a repository script (this card was scoped to
`docs/**`); a copy is attached to the kanban card as `probe-checkout.ts`. It
creates its own customer, staff user, quote, asset, cart and order, and purges
all of them — including the bucket objects and the BullMQ job — at the end.

## The chain, stage by stage

| Stage | Assertion (all `ok` in the run) |
| --- | --- |
| Session | Registration is not re-driven (the route's address budget is three bursts an hour); the fixture customer is created through the module and **signs in through `POST /auth/customer/emailpass`**, and `/store/customers/me` proves the token is attached. A staff user is created, granted `admin`, and signs in the same way. |
| Quote | `POST /store/custom/quotes` → `201`, `draft`, `aggregate_version 1`. |
| Intent | `POST …/assets/upload-intents` → `201`; the signed URL is `http://127.0.0.1:9100/forma-upload-staging/…`; the signed header set is exactly `content-type`, `if-none-match: *`, `x-amz-meta-intent` — nothing browser-chosen. |
| PUT | The bytes are PUT to the presigned URL → `200`. |
| Finalize | `200`; measured `684` bytes; the stored digest equals the local SHA-256; `queued: true` with a job id; the quote moves to `processing`; a replay answers `already_finalized: true` with the same job id. |
| Storage | The staging object is gone (`head` → `null`); the quarantine object reads back **byte-identical** (684 bytes, same SHA-256); the row's `sha256` is the measured one and the customer DTO exposes neither the hash nor a key. |
| Queue | The BullMQ job exists under the persisted id with name `quote.mesh-analysis`; its payload is `job_id, asset_id, quote_id, spec_revision, sha256, object_key` — no URL, no bytes. |
| Parser | The real parser (`apps/private-media-worker/parser`, Python 3.12 venv) runs the quarantined bytes: one V1 document, same digest, **12 triangles, watertight, bounds 20 × 20 × 20 mm**, volume 8,000 mm³. |
| Sink | The document is signed with `QUOTE_ANALYSIS_RESULT_KEYS` and posted to `/internal/custom/quotes/analysis-results` → `200`. A replay is accepted idempotently and leaves **one** `quote_analysis` row. |
| Manual review | With no price book configured, the valid file lands in `review_required` with **no price** — the plan's rule, asserted as the absence of a price rather than a comment. |
| Staff revision | `GET /admin/custom/quotes/:id` carries the geometry; `POST …/price` with a coherent snapshot → `200`, status `sent`, the stored total equals the snapshot total, the SHA-256 digest is stored. |
| Acceptance | The customer sees `sent`, the digest and `385000` bani. Accepting a **different** digest is `409 PRICE_DRIFT`; accepting the exact revision and digest → `200 accepted`. |
| Cart | `POST …/checkout` → `201` with a cart, a Payment Collection and a Stripe `pi_…_secret_…`. The line's `unit_price` is `3800.00` (major units at every Medusa write), its metadata carries `{quote_id, accepted_spec_revision}` and nothing else, and the item total is the snapshot total **in bani**. |
| Payment | The PaymentIntent is confirmed with `pm_card_visa` at Stripe: `succeeded`, `387500` bani, `ron`. |
| Order | `POST …/complete` → `201`, one order, total `3875.00` RON, tax `672.52` RON, shipping `25.00` RON; the cart is completed; the Quote↔Order link names that order and there is exactly one; the cart produced exactly one order. |
| Replays | A second `complete` answers `200 created:false` with the same order and the cart still has one order; the capture row sums to `387500` bani. |

### The money, in one table

| Row | Bani | RON |
| --- | ---: | ---: |
| Snapshot unit (1 × 8 cm³ PLA, 3,600 s machine time at the probe's test rates) | 380,000 | 3,800.00 |
| Per-order setup fee | 5,000 | 50.00 |
| **Quote total** (server snapshot, echoed by the customer's digest) | **385,000** | **3,850.00** |
| Shipping (the region's first option) | 2,500 | 25.00 |
| VAT inside the total (21 %) | 67,252 | 672.52 |
| **Charged by Stripe / captured by Medusa** | **387,500** | **3,875.00** |

The same number appears at each hop — snapshot → cart item total → line unit
price → PaymentIntent → order total → capture — which is the property D-73/D-74
exist for. It was checked absolutely, in bani, not relatively.

## Refusals, and what a refusal says

- `extension: "step"` → `400` from the body schema before any URL is signed; the
  body names the option, not a bucket.
- `byte_size` one byte over 25 MiB → `400` (`Too big: expected number to be
  <=26214400`).
- A corrupt STL is a *file*, not a protocol error: it is quarantined, queued, and
  the parser answers `rejected E_MAGIC`; the result carries **no path and no
  stack**; the quote ends `rejected` with no bounds (so no screen can show a
  measured-looking 0 mm model).
- A foreign customer asking for the quote gets a `404` **byte-identical** to the
  one for an id that does not exist.
- Every refusal in the run (20 of them) was scanned for `forma-upload-*`,
  `127.0.0.1:9100`, `X-Amz-Signature`, key names, `DATABASE_URL` and stack
  traces: **none**. The only response that legitimately carries the bucket and a
  signed URL is the upload intent itself.

## Findings

**F-1 — `verify:quote-admin` had been red since 2026-12-04 (87 passed, 7 failed).**
Its price fixture folded the 5,000-bani setup fee into the per-piece base
(`unit_minor 390,000`, `total_minor 780,000`), which D-71 moved out
(`total = setup + unit × quantity`). The arithmetic guard `verifyQuoteSnapshot`
landed with the pricing engine and has refused that snapshot ever since, so the
staff-revision leg's own gate was failing on a stale fixture while PLAN §13 still
quoted 94/0. The probe for this card reproduced the arithmetic independently
(`applyQuoteMoneyFormula` derives `unit 385,000 / total 775,000`, the fixture
claimed `390,000 / 780,000`) and the fix is three numbers in
`apps/medusa/src/scripts/verify-quote-admin.ts` plus a comment naming D-71.
The gate is **94/0** again. The application was never wrong — a red verifier is
a disabled gate, which is why this is recorded rather than quietly repaired.

No other defect surfaced. In particular, the hygiene scan, the idempotent
finalize/result/complete replays, and the absolute money assertions all held on
the first correct attempt.

## What this run does not prove

- **The worker supervisor's own hop.** Locally the job is enqueued and the real
  parser's document is delivered through the signed sink, but the supervisor
  process (ClamAV + the gVisor runner) is not started: this workstation has no
  `clamd` and no `runsc`, and the worker fails closed without them. That hop is
  proven where it runs — the sandbox box: valid tetrahedron → `valid`, NaN →
  `rejected E_GEOMETRY`, external OBJ reference → `rejected E_REF`, 500k
  triangles → `review_required` (PLAN §9.7 item 2568), and the image pipeline's
  live round trip on the deployed box (2026-12-12).
- **A 3-D Secure challenge** in a browser (the probe confirms the server-created
  intent; the card form was not driven here).
- **A deployed Resend receipt** — `RESEND_FROM` is still a placeholder locally, so
  the notification subscriber logs `QUOTE_NOTIFICATION_TRANSPORT_NOT_CONFIGURED`
  and writes no row, as designed.

## Cleanup, and one honest note about it

Every run leaves nothing behind: quote, asset, analysis, events, links, cart,
order, payment rows, the customer, the staff user, the quarantine object
(purged, not deleted — the gateway is versioned) and the BullMQ job are removed,
and the run asserts the quote rows are gone. After the first interrupted
attempts, `verify:object-existence` found **one 684-byte orphan** in the
quarantine bucket from a run that crashed before cleanup; `OBJECT_EXISTENCE_APPLY=1`
removed it, and the read-only pass now reads
`assets=0 required_objects=0 listed_objects=0`, **12/0**. Those four interrupted
attempts also left **four BullMQ job hashes** whose asset rows had been purged
(a job whose subject no longer exists); they were removed by id after checking
each against the database, and the queue is empty. That is the reconciler and
the queue doing their job on real residue, and it is recorded because a probe
that crashes mid-way is exactly how buckets and queues drift.
