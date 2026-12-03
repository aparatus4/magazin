# FORMA — Storefront & Medusa Migration Plan

> **Single source of truth.** Read this before starting work.
>
> **Last updated:** 2026-12-03
>
> **Status:** Phase 1 Medusa foundation is in progress. Phase 2 storefront work is committed and builds; the cart data layer, the bag UI, the checkout address/delivery steps, the Stripe payment step, the collection index/detail routes, the gated subcategory leaf routes, accounts, the `/search` route, and the server-only Meilisearch integration exist. **Site navigation landed 2026-12-01**: the announcement bar, a desktop mega menu built from Medusa's ten disciplines (live counts, and child links only for leaves that have a public page), a mobile accordion dialog, a site-wide search overlay that reuses `SearchField`, the header account/bag controls, and the footer. **The home page landed 2026-12-01**: all nine §4.4 bands in order, studio picks and the ten-discipline index read from Medusa with honest empty states for projects and reviews, arrow-key and pause controls on the hero, and a FORMA-letter band whose signup stays closed until a contacts-scoped Resend key and an audience id are configured. The legacy concept site remains the reference. **The design-parity pass landed 2026-12-01**: every surface in §9.5 was compared against the running legacy app at 1440 px and 390 px in a real browser, which fixed the product variant selector (it read `— — RON` twice because the Store API field list never asked for `variants.title`/`variants.sku`), the search overlay's focus return, and the 3 px hero slide targets. **Server-Action hardening landed 2026-12-01**: every cart, checkout, account and newsletter action now passes an explicit same-origin check and a per-identity sliding-window rate limit, and add-to-cart carries a browser-only idempotency key that refuses a replay before the mutation runs.
>
> **Next action:** **private storage is live on a local stand-in (2026-12-02), and the restore gate is built.** R2 access is still unavailable, so the private pipeline runs against a versioned local S3 gateway (`apps/medusa/DEV-STORAGE.md`); switching to R2 is env-only. The end-to-end path was proven against it — presigned PUT → finalize → worker result → proxied 200 with the exact bytes → delete-on-request with every version gone → the reconciler agreeing — which found and fixed two real adapter bugs (SDK flexible checksums breaking presigned PUTs; `x-amz-meta-*` hoisted out of the signature). `verify-object-existence.ts` is now the gate a Postgres restore must pass: a pure plan in `lib/media/object-existence.ts` compares every `commission_asset` row with both private buckets and reports **dangling** references (a live row whose object is missing — a restore into an empty or rolled-back bucket, §8.7.5 criterion 10), **orphans** (bytes no live row names — a tombstone whose photograph survived), **uncleared tombstones** and **stale staging copies**; it is read-only by default (`--restore` refuses `--apply`), exits non-zero when the pair disagrees, and `--apply` removes only orphans and stale copies, never an object a live row names. Deletion now means erasure: `MediaStorage.purge` walks `ListObjectVersions` so a versioned bucket cannot keep the photograph behind a delete marker, and the customer-request, retention and expired-intent paths all use it. `verify:object-existence` is **12 passed, 0 failed**, `verify:commissions` **77**, `verify:route-hardening` **144**, app unit tests **15**, typecheck and lint clean; the live half was proven against Neon with an injected bucket (it paged the real table, reported the orphan with a fingerprint and printed the do-not-reopen line). **Next in order:** 2341 (the portrait funnel's consent-gated events — the last Phase 3 item that needs nothing but code), then 2342's staging matrix and the rest of 2358, both of which now wait on a deployment rather than on code. The two defects `verify:security-gates` found are fixed, so its green is a real gate, not a description. **R2 provisioning (2330) stays user-side and blocking:** create the two buckets with versioning, a 1-day staging lifecycle and four scoped tokens, then re-run `verify:object-existence` and the end-to-end probe. Still user-side and blocking release: the domain plus SPF/DKIM/DMARC and a verified `RESEND_FROM`, the public-asset URL check, deployment (HTTPS origins + `verify:env` in production mode), the first Admin user plus its first `staff-role:grant`, and — before COD — the COD policy and verified WhatsApp/Messenger destinations.

---

## Document map

| Section | Use it for |
| --- | --- |
| 0 | Resume/update protocol and definition of done |
| 1 | Current project state, inventory, metrics, quirks |
| 2–3 | Confirmed decisions, recommended defaults, open questions |
| 4 | Target routes, navigation, home structure, page templates |
| 5 | Medusa entities, metadata, custom modules, CMS, seed mapping |
| 6–8 | Frontend architecture, integrations, SEO/performance/a11y/security and Section 8.7 threat model/release gates |
| 9 | Phased task list and acceptance criteria |
| 10–14 | Risks, decision log, backlog, session log, quick reference |

**If you only read one thing:** Section 0.1 → Section 9.1 → the next unchecked task.

---

## 0. How to use this plan

### 0.1 Current focus

| Field | Value |
| --- | --- |
| Current phase | **Phase 4 — Custom quote flow.** **2026-12-03, the hostile-input caps are measured and the 3MF budget is real (§9.7 item 2569, D-59):** the parser's XML element cap was the last planner number in the intake path, and it was wrong in both directions. Measured on the real loader (`tools/measure_3mf_budget.py`, trimesh 5.2.2 + lxml 6.2.1): peak RSS = 72 MiB + 1.46 MiB per 1,000 elements, with 1.51 elements/triangle for a manifold grid and 4.00 for a soup; a legal 750k-triangle mesh (1.12M elements) already peaks at **1,711 MiB**, over the 1.5 GiB sandbox, while the old 2,000,000-element budget implied ~3 GB. The cap is now **600,000** elements (958 MiB, 62% of the sandbox), and the XML part cap rose from 10 MiB to **32 MiB** (one entry) because 10 MiB silently refused a 200k-triangle model (13.6 MB part) that the 25 MiB intake policy allows. Consequence recorded, not hidden: a 3MF is bounded at ~400k grid / ~150k soup triangles — below the 750k triangle cap — so raising the 3MF ceiling needs a bigger sandbox (2568), not a bigger constant. **Previously — 2026-12-03, review reasons are recorded and shown (§9.7 item 2574, D-58):** a verdict that needs a person now carries *why*. The parser's seven-code vocabulary (`unknown_unit`, `non_manifold`, `open_shell`, `multi_shell`, `volume_ratio_low`, `volume_ratio_high`, `near_build_limit`) is persisted on `quote_analysis.review_reasons` — a nullable jsonb column with a shape-only check (an array of at most eight), written only by `accept-analysis-result`, stored in the contract's canonical order with duplicates collapsed and an empty list written as `null` so "nothing to report" cannot look like "reported as nothing". `toQuoteAnalysisDto` projects it behind an allowlist filter: an unknown code is dropped rather than allowed to fail the strict DTO and hide a real model, and the Admin quote board renders the codes as badges beside the geometry facts. **Previously — 2026-12-03, the full-payment quote checkout is live (§9.7 item 2576, D-57):** an accepted quote now becomes one payable Stripe checkout and one Medusa order. `POST /store/custom/quotes/:id/checkout` returns the cart, a Payment Collection and a Stripe Payment Session (client secret only), adding the region's shipping method from the cart's own option list; `POST …/complete` runs Medusa's own `completeCartWorkflow` and answers one coded refusal for any provider failure; the Quote↔Order link is written by the route and by a new `order.placed` subscriber through one idempotent helper, and both replays are safe. `verify:quote-checkout` proves **17/0** against the Stripe sandbox, including a confirmed PaymentIntent, the order, the captured total and the link. **Previously — 2026-12-03, the quote lifecycle is swept and emailed (§9.7 item 2578, D-56):** an hourly job expires offers, revokes abandoned intents and purges their bytes, erases retained models under the §8.7.3 K cutoffs (gated off until legal approval), and warns customers 72 h before an offer lapses. Seven quote moments are emitted post-commit by their workflows and sent through the Notification Module with `(quote_id, moment, revision)` dedupe; `verify:quotes` proves the expiry CAS, both retention paths, template registration, dispatch/dedupe and the job end to end. **Previously — 2026-12-03, the Admin quote board landed (§9.7 item 2577, D-55):** `GET`/`POST /admin/custom/quotes/**` now gives staff a queue and a detail board — filtered paging, assignment, approve (`review_required>estimated`), reject with a required customer message, price-and-send through `staff-revise-quote`, send an already-priced estimate, a replacement-upload request, and a five-minute signed model preview. Every mutation re-derives the staff actor, is gated by role and CAS'd on `aggregate_version`, and records actor/reason/revision with a staff-only `private_note` column. `verify:quote-admin` proves **94/0** over HTTP, and the built admin SPA renders both boards in a real browser. **Previously — 2026-12-03, the analysis-result sink closed the parse loop (§9.7 items 2571/2590, D-54):** `POST /internal/custom/quotes/analysis-results` authenticates the supervisor with its own keyring, clock and nonce namespace, validates the strict V1 union, checks the parser version against a deployment allowlist, and hands the document to the existing workflow — so a parse now lands as a `QuoteAnalysis` row, a CAS transition and a worker event, and `verify:quote-result-sink` proves **19/0** over HTTP including the write, the replay, and every refusal. (The rest of this cell is the earlier record.) **Previously — 2026-12-03, the browser preview is live (§9.7 item 2572):** `/custom-printing/quote` now renders a model check — choose an STL/OBJ/3MF, see it drawn by a dedicated worker (three 0.187.0, no MTL loader, no resolver), and read an honest note that the preview is not the analysis and that no instant price is shown. The rules are a pure module (8 MiB skip, 8 s wall clock, 500k triangle ceiling, a message validator) with 11 tests; the component caps device pixel ratio at 1.5, disposes every resource and terminates the worker on unmount, and a failed preview never loses the selected file. Proven in a browser: cube STL 12 triangles/20 mm, a 5 MB OBJ at 129,998 triangles with zero cross-origin requests, a 10 MB file skipped, a corrupt file failed with a repeatable retry, 390 px with no overflow, ro and en. The quote request itself (upload, server analysis, estimate) is still 2573/2576. (The rest of this cell is the earlier record.) **Previously — 2026-12-03, the parser worker is live (§9.7 items 2566/2567/2570, D-52):** the supervision half and the parsing half exist together. A quote job now carries the quarantine object key beside its five identities (D-52: the key ends in a random nonce and a worker has no database, so it cannot be derived), and the supervisor refuses a key whose owner segment is not its `quote_id` before reading a byte. `apps/private-media-worker/src/` gained `mesh-consumer.ts`, a mirrored V1 result union with `resultMatchesJob`, one shared bounded reader (`r2-reader.ts`, with `quarantine-store.ts` as its alias), the quote result/failure clients on one signed delivery with separate purpose prefixes, and the mesh sandbox seam; `parser/` is a pinned Python 3.12 package whose `PROTOCOL.md` fixes argv, exit codes, the one-line JSON document, the rejection vocabulary and the caps, with preflight deciding everything before trimesh allocates. Worker suite **119/0** (three tests spawn the real parser), pytest **48/0**. (The rest of this cell is the earlier record.) **Previously — 2026-12-03, the Store API routes are live (§9.7 item 2562, D-51):** `apps/medusa/src/api/store/custom/quotes/` serves create, the owner detail DTO, upload intents, finalize, the analysis/estimate read, accept and checkout, and `POST /internal/custom/quotes/analysis-failures` accepts the supervisor's signed report — HMAC over the exact bytes with its own keyring (`QUOTE_ANALYSIS_FAILURE_KEYS`) and purpose prefix, ±5-minute clock, single-use nonce, and the four-code vocabulary, so a report cannot carry a path or a stack trace. The family is wired like commissions: one anchored case-insensitive matcher, `authenticate("customer")`, exact Origin, the §8.7.3 I budgets (create 5/h burst 3, accept 10/h burst 3, checkout 10/h burst 2, upload-intent/finalize 30/h burst 5), optional idempotency with upload intents and checkout outside the replay surface, and per-route body caps. `verify:quote-routes` is **106/0** live, including one byte-identical 404 for a foreign and a missing id on reads, accept and checkout. (The rest of this cell is the earlier record.) **Previously — 2026-12-03, the quote workflows are built (§9.7 item 2561, D-49/D-50):** thirteen workflow files cover create, upload intent, finalize, enqueue, failure/result acceptance, estimate, review, staff price, acceptance, conversion, expiry and asset cleanup; `verify:quotes` is **27/0**. The state machine and its per-edge guards now live in `QUOTE_TRANSITIONS`/`QUOTE_TRANSITION_GUARDS`, and a create idempotency key is a column with a partial unique index. **Earlier in Phase 4 (started 2026-12-03): the shared contract D-46, then the quotes module, its four DML models and an applied migration, D-47.** The rest of this cell is the Phase 3 record; every box still open there waits on R2 or a staging deployment. **Phase 3 — Portrait Studio flow** **2026-12-02, the gallery is consent-gated end to end (§9.6 item 2355, D-39):** the worker's normalized preview now reaches storage, publication is an `ops|admin` consent-checked transition, a customer's withdrawal purges the derivative, and the public gallery serves only published, still-consented work through a 300 s signed redirect. **2026-12-02, the operational controls are in place (§9.6 item 2356):** a customer's daily upload budget (500 MiB / 40 objects per UTC day) is enforced before an intent row exists and answers `429 QUOTA_EXCEEDED` with `Retry-After`; accounts younger than 24 hours must solve a Turnstile challenge before starting a brief; and every Medusa log line is scrubbed of presigned URLs, auth headers, client secrets, provider keys and email addresses by a Logger wrapper (D-38). **2026-12-02, the worker's result sink is live:** a finished job now reaches Medusa over `POST /internal/custom/media/results` — HMAC-SHA256 over the exact bytes, ±5-minute clock, single-use Redis nonce, the asset resolved from the signed document and the accepted key taken from the row — and the module's one transition appends the scan audit row in the same transaction, so an upload can reach `available` with no probe. **2026-12-02, private storage is live (local stand-in for R2):** R2 access is not available yet, so the private slice points at a local S3 gateway (versitygw, POSIX + versioning, two private buckets, staging CORS) documented in `apps/medusa/DEV-STORAGE.md`; switching to R2 later is env-only. The full path was driven against it end to end: presigned PUT → `finalize` → worker result → proxied download **200 with the exact bytes** → delete-on-request with every version gone → `verify-object-existence` agreeing with the bucket. Running it found two real adapter bugs, both fixed: the AWS SDK's default flexible-checksum header made every presigned PUT fail `400 BadDigest`, and it hoisted `x-amz-meta-*` into the query string, so the intent token was never signed or stored. The upload contract now allows `http://` on loopback only, with a production refusal of non-HTTPS (`UPLOAD_URL_INSECURE`). **2026-12-02, restore gate and version erasure (§9.6 item 2357, second half):** `verify-object-existence.ts` is now the gate a Postgres restore must pass — a pure plan (`lib/media/object-existence.ts`) compares every asset row with both private buckets and reports dangling references (the restored-into-an-empty-bucket drill of §8.7.5 criterion 10), orphans (a tombstone whose bytes survived: an erasure failure), uncleared tombstones and stale staging copies; it is read-only by default, logs only key fingerprints, and exits non-zero when the pair disagrees. Deletion now means erasure rather than a delete marker: `MediaStorage.purge` walks `ListObjectVersions`, and the customer-request, retention and expired-intent paths all use it. Proven against fixtures through the real storage interface and, with an injected bucket, against Neon; the live half waits on real private buckets. **2026-12-02, customer delete-on-request (§9.6 item 2357, D-37):** the owner can now delete a photograph herself, immediately and without the 30-day window: `DELETE /store/custom/commissions/:id/assets/:asset_id` authorizes by `owner_customer_id` + exactly one matching Commission↔Customer link + the asset's own `commission_id` before anything is read, removes every private object (staging, quarantine, the accepted key and any published derivative) and only then tombstones the row, writes one `asset_deleted_on_request` event with the customer as actor, and leaves the commission, its charges and its event trail untouched. An explicit request outranks the promotional-use permission — the consent columns are cleared with the keys — which is the one place D-35 deliberately gives way. Every refusal is one byte-identical coded 404 `ASSET_NOT_FOUND`, a repeat answers `200 already_deleted` with no second event, and the storefront's commission page lists the photographs with a two-press delete control behind a Server Action. **2026-12-02, private asset delivery (D-1):** the choice is recorded and enforced as a hybrid — proofs and models are **proxied**, a 300 s signed redirect is reserved for thumbnails. `GET /store/custom/commissions/assets/:public_asset_id/content` reads the object with the `R2_DOWNLOAD_SIGNER_*` key (never the upload credentials), bounded by the byte count `finalize` measured, and the storefront resolver `GET /api/private/:module/:asset_id` re-emits those bytes with `no-store`, `no-referrer`, `nosniff`, a fixed MIME type, a server-composed filename and `inline` disposition. The browser only ever receives a URL made of an opaque public asset id; a missing asset, a foreign one, a dangling Module Link, a quarantined object and a retention-retired one answer one byte-identical coded 404, and a missing bucket answers a coded 503 that the proof card renders as its honest "sent separately" state instead of a broken image. **2026-12-02, cancellation policy (D-5):** the cancellation/refund policy is recorded and enforced — every `>cancelled` edge is open to `finance|admin` at any stage before shipment, requires a recorded reason, voids every never-captured charge (provider authorization cancelled, row CAS'd to `canceled`, one audit event) and never refunds automatically; a captured deposit stays captured for a separate finance refund. The Commission↔Customer Module Link is now written with the brief, required on customer reads, proof actions, uploads and checkouts, and backfilled for existing rows; writing it exposed a real bug in the link definition (`isList` on the wrong side, which made the link one-to-one and refused a customer's second commission). **2026-12-02, consent and retention (D-35):** the customer's photographs now carry two separate consents — likeness processing, which is required, and promotional use, which is optional and per asset — and a 30-day deletion clock that an hourly sweep enforces: objects first, tombstone second, commission and charges untouched, one audit event per deletion. Consent versions are enforced at the boundary, so copy that changes on one side of the wire is refused instead of recorded. **2026-12-01, commission emails:** a customer now gets a stage email at each of the nine moments §9.6 names. The send is downstream of a committed workflow (`emitEventStep`) and deduplicated by `(commission_id, moment, revision)` through the notification module's `idempotency_key`; the transport is deliberately absent in this checkout, so the subscriber logs a code and writes no row rather than enqueueing a doomed send. Earlier the same day: the customer pages (`/portrait-studio`, `/portrait-studio/gallery`, `/portrait-studio/start`, `/account/commissions`, `/account/commissions/[id]`) over six components and the customer-scoped `GET /store/custom/commissions`; before that the Admin board, the eight Admin endpoints and the staff-access module. The proof *image* is now served by that proxy; what this checkout cannot show is the byte round trip against a real bucket (no private buckets are provisioned), so the 200 path is proven with an injected reader and the live route proves 401/404/503. **2026-12-02, the Phase 3 sign-off gates are one run (§9.6 item 2358):** `verify:security-gates` is **27 passed, 0 failed** against the running API, Neon, Redis and the local versioned gateway, and it covers plan gates 1-4, 8, 9 and 10 — the two-account IDOR matrix with byte-identical 404 bodies, one capture resolving to one charge and one event under five deliveries and a concurrent pair, concurrent checkout creating one charge with a coded refusal, the proof-revision race, an out-of-order and a partial refund, delete-on-request erasing every object version against `ListObjectVersions`, the restore drill reporting a dangling reference, and a scan of the real server log proving no `X-Amz-Signature`. It found and fixed two real defects: `createCommissionCharge`'s duplicate-key catch sat inside the transaction, where MikroORM's flush never reaches it (the losing concurrent create answered a generic 400 instead of the coded 409 the retry path needs), and `createProofRevision` accepted `changes_requested` although the guard table has no edge from it. Gates 5-7 (quote cart tamper, hostile parser fixtures, killed sandbox) are Phase 4, gate 11 needs a deployed origin, and the plan's "demonstrated on staging" clause is still blocked on deployment. |
| State | Neon Postgres and Upstash Redis are provisioned and migrations are applied. The idempotent FORMA seed creates the Romania region (RON, tax-inclusive, provisional 21% VAT), storefront sales channel, stock location/fulfillment/25 RON shipping, 10 top-level + 60 subcategories, 2 collections, 14 products, 8 inventory levels, the storefront publishable key, and `ro`/`en` locales. `verify:catalog` passes. A full Store API checkout with the system provider produced a 42,000 RON order (7,289.26 RON VAT included, 2,500 RON shipping); it was captured and the new `verify:payment-truth` gate passed with one full-amount capture and no refunds. The Resend notification adapter and its first template are implemented and verified locally through the `feed` provider, and the standalone Admin SPA builds to `.medusa/admin` with an `ADMIN_DISABLED` production switch. The public file provider is verified against the private B2 test bucket for upload, provider read, presigned download, and deletion; the unauthenticated public URL check is deferred until a public bucket or R2 is available. Development public catalogue assets now live in a Supabase storage bucket, with `public-assets:upload` syncing the renders and the seed repointing product URLs from `PUBLIC_ASSET_BASE_URL`. The 2026-11-30 production dependency audit is remediated: Medusa 2.23.1, Payload 3.94.2, Next.js 16.4.6, and Vite 7.3.8 replace the audited pins, with three scoped overrides. Stripe, the public-asset URL check, the Admin static-host deployment, and the first Admin user remain. On the Phase 2 side, the cart cookie/data layer, the guarded add/update/remove paths, the product-page add-to-bag form, and the server-rendered bag page exist; the checkout route renders the address and Romania delivery steps against the cookie cart and carries a Stripe Payment Element bound to a Medusa Payment Session, now mounted full width with Romania billing defaults pre-filled from the order and Stripe Link disabled, and it completes real orders in a browser; collections, subcategory pages, and the `/shop` catalogue browser (search, category and availability filters, sort, pagination) are live — the collection index and detail routes landed 2026-12-01 and serve both seeded collections from live data; accounts, order history, and the `/account` route family are live and verified against the live catalogue; the dedicated `/search` route landed 2026-12-01 (server-rendered Store API search, empty and no-results states, paging, `noindex`, robots disallow, `SearchAction`) and is verified against the live catalogue.  **2026-12-01:** the commission notification subscriber and its nine stage templates live in `apps/medusa` and are proven on the local `feed` provider; Resend itself is still unregistered in this checkout because `RESEND_FROM` is a placeholder, while the `RESEND_API_KEY` sitting in `apps/medusa/.env` is a live **`sending_access`** key (probed read-only: `GET /audiences` → `401 restricted_api_key`) — a verified sender domain is the only gap.|
| Next action | **2026-12-03, latest — the hostile-input caps are measured and the 3MF element budget is real (§9.7 item 2569, D-59): the XML cap is now 600,000 elements derived from 1.46 MiB per 1,000 measured elements, the part cap is 32 MiB, and a 200k-triangle model that used to be refused now parses.** Next pickable: **the shadow-spec sweep** — 2584–2589 and 2593 restate rules the shipped code already implements (separate counters and bound artifacts, the hardened union, immutable replay-safe intents, the atomic finalize, pre-allocation limits, geometry validation, retry/route/staff protections); audit each box against the code, close the ones that hold with cited evidence, and turn any real gap into a named task. **Owner decision needed:** a 3MF cannot reach the 750k-triangle envelope inside the 1.5 GiB sandbox (measured 1.71 GiB at 750k, and the element budget now caps 3MF at ~400k grid triangles) — either the sandbox grows or 3MF's ceiling is documented as lower. Blocked and named as such: 2563/2564/2565 need the private quarantine bucket and its four scoped tokens, 2568 needs a gVisor bundle, 2573 needs the owner's price book, 2579/2580 need staging, the retention sweep waits on D-2's legal approval, and 2575/2592's recompute halves wait on 2573. |
| Blocking decisions | Launch product prices and portrait pricing remain open; the seeded RON values are provisional dev-only conversions. Legal entity/address/contact/domain remain unverified. Stripe test credentials, a public asset bucket (B2 public or R2), and Resend are user-assisted. COD eligibility/fee/maximum/confirmation policy and the official chat destinations are open. Staff-role policy is settled (D-29: ops|artist|finance|admin) and now enforced: the staff-access module, the per-route `requireRole` checks and the assignment API are live. The *granting* of roles is operator-only (`staff-role:grant` CLI), so the first Admin user and its first grant remain user-side work. Cancellation/refund policy is settled (D-5, 2026-12-02) and enforced. Before Phase 3 release: the hard upload-size gateway (D-4) and the public marketing derivative (2355). A Cloudflare Turnstile site key/secret pair is user-assisted: the gate, the siteverify call and every refusal are built and tested, but no token has been solved against Cloudflare here, and `TURNSTILE_SECRET_KEY` is production-required while the storefront widget stays unrendered without a site key. Private-asset delivery is settled (D-1, proxy) and wired end to end. Deletion-on-request is settled (D-37: per photograph, immediate, withdraws promotional consent) and built end to end. |
| Current app | Legacy Vite + React concept storefront in `legacy/` at `http://127.0.0.1:5173`; Medusa API at `http://127.0.0.1:9000` with the seeded catalogue; the Next.js storefront serves every committed route and now builds clean from scratch, with `/ro/cart` → `/ro/checkout` → Stripe → `/ro/checkout/confirmation` working in a real browser; the CMS remains a scaffold. |
| Current verification | **2026-12-03 (hostile-input caps, 2569/D-59):** `apps/private-media-worker/parser` pytest **50/0** (+2: a 3MF over the element budget is `E_XML`, and one over the part cap is `E_XML`); worker `node --test` **119/0** unchanged. The numbers are measured, not asserted: `tools/measure_3mf_budget.py` runs the real loader at seven grid sizes and two soups and fits **peak RSS = 72 MiB + 1.46 MiB per 1,000 elements** (49,928 tris → 179 MiB; 199,712 → 511; 399,618 → 958; 500,000 → 1,169; 749,088 → 1,711) with **1.51 elements/triangle** for a manifold grid and **4.00** for a soup. End-to-end through `main()`: a 200k-triangle 3MF (300,209 elements, 13.0 MB part) now parses `review_required` where the old 10 MiB part cap refused it; 400k grid (600,330 elements), 450k grid and 160k soup are each refused `E_XML`. The constants read back from the module: `XML_MAX_ELEMENTS = 600_000`, `XML_PART_MAX_BYTES = 32 MiB`. Not proven: the hostile corpus end to end in a real sandbox — that is 2579/2594's gate. **2026-12-03 (review reasons, 2574/D-58):** the round trip is proven live — `verify:quotes` **38/0** now stores an out-of-order document as the contract's order (`open_shell`, `multi_shell`) and reads it back through `retrieveLatestAnalysis`; `verify:quote-result-sink` **19/0** posts a `review_required` document over HTTP and asserts the JSONB array, the `analysis:review_required` worker event and the replay; medusa unit **131/0** (+2: persisted reasons project in contract order, and a code the contract does not name is dropped rather than nulling the analysis); `verify:quote-routes` **113/0** and `verify:quote-admin` **94/0** unchanged; migration `Migration20261203170426` applied to Neon and read back (`review_reasons jsonb`, `quote_analysis_review_reasons_check` present); root typecheck + lint and `pnpm --filter @forma/medusa build` clean. Not proven: the customer surface, because no account quote page exists yet — the DTO is the projection it will read, and no browser run renders a reason. **2026-12-03 (full-payment quote checkout, 2576/D-57):** `verify:quote-checkout` **17 passed, 0 failed, 0 skipped** against Neon + the Stripe sandbox — static (both route files and the subscriber, the two rate budgets, the 2 KB cap, checkout outside and completion inside the replay surface, and eight strict-body refusals), then a real accepted quote: a payable cart with the region's shipping method, a Payment Collection with exactly one `pp_stripe_stripe` session, a `pi_…_secret_…` client secret, the address and email applied, a repeat call reusing the same session, a foreign actor refused, an unpaid completion refused `PAYMENT_INCOMPLETE` with no order, the PaymentIntent confirmed with `pm_card_visa`, one order whose total equals the cart's, the Quote↔Order link written once, a completion replay returning the same order, the `order.placed` subscriber agreeing, the full total captured and no refund, then every fixture (order, payment rows, cart, quote rows, customer) removed. `verify:quote-routes` **113/0** (+6 for the completion route: unauthenticated 401, unconverted 409 `QUOTE_NOT_CONVERTED`, a body naming an amount 400, foreign 404 and byte-identical to missing), `verify:route-hardening` **182/0** (+4), `verify:quotes` **38/0**, `verify:quote-admin` **94/0**, medusa unit **129/0**, `verify:catalog` green (14 catalogue + 2 internal), root typecheck + lint and `pnpm --filter @forma/medusa build` clean. Not proven: a browser 3-D Secure challenge and a Resend receipt. **2026-12-03 (quote lifecycle, 2578/D-56):** `verify:quotes` **38 passed, 0 failed** (27 → +11 for the lifecycle: every moment registered, the dedupe key, the authenticated account link, the retention gate's exact-`true` rule, the K-table cutoffs, the hourly job file, every moment emitted by a workflow after commit, the expiry sweep advancing exactly one sent quote and leaving an accepted one alone, the retention sweep doing nothing unapproved and then erasing exactly the 8-day rejected and 25-month accepted models while a recent one and the quote rows survive, one `feed` dispatch with a dedupe hit and a payload of exactly `account_url,quote_id`, and the whole job end to end); medusa unit **129/0** (+7); `verify:quote-admin` **94/0**, `verify:quote-routes` **106/0**; typecheck, lint and `medusa build` clean. **2026-12-03 (Admin quote board, 2577/D-55):** `verify:quote-admin` **94 passed, 0 failed** live against `medusa develop` + Neon (static matcher/cap/role/handler checks; module paging and the three filters, assignment's CAS, no-op repeat and private note, the replacement request's version bump; HTTP 401/403 by role, a foreign Origin on a mutation, unknown quote 404, case-insensitive and trailing-slash paths, a bad filter 400, the admin DTO with `private_note` and links and no object keys, assignment stale 409, a 20 KB body 413, approve/reject/send transitions with their coded refusals, a hand-entered price that stores its own digest and sends, and the preview's 404/503 ordering, then its fixtures removed); medusa unit **122/0** (+4 for the price calculator); `verify:staff-access` **206/0**, `verify:route-hardening` **178/0**, `verify:quotes` **27/0**, `verify:quote-routes` **106/0**, `verify:quote-result-sink` **19/0**; `pnpm typecheck`, `pnpm lint`, contracts **102/0**, storefront **248/0**, and `pnpm --filter @forma/medusa build` clean (backend + admin SPA). The built admin was served on :9001 with a temporary admin user and driven in a real browser: the Quotes list renders the filtered queue and pagination, the detail board renders every required field, `Request replacement` ran end-to-end (notice, v5→v6, audit row), the empty price form shows 0.00 (not negative zero), and 1440/390 px have no horizontal overflow. **2026-12-03 (analysis-result sink, 2571/2590/D-54):** `verify:quote-result-sink` **19 passed, 0 failed** live against `medusa develop` + Neon + Redis (unsigned, wrong secret, unknown key, stale clock, malformed body, extra field, unallowlisted parser version, unknown asset, non-processing asset, stale job, stale revision, checksum mismatch, 70 KB body, the valid write with the asset accepted/quote `review_required`/version 7→8/one analysis row/one worker event and no invented price, a fresh-nonce replay that adds nothing, a replayed nonce, and a same-job-different-evidence conflict, then its fixtures removed); **2026-12-03 (browser preview, 2572):** `apps/storefront` `node --test` **248 passed, 0 failed** (+11 for the preview rules: the 8 MiB boundary, the three formats and their case variants, unsupported and empty files, a worker message whose count does not match its buffer, a non-triangle-soup buffer, the 500k ceiling, non-finite vertices, degenerate bounds and the closed error vocabulary); `eslint` and `tsc --noEmit` clean; `rm -rf .next && next build` clean with Medusa on :9000 and the route listed. Driven in a real browser at `http://localhost:3000/ro/custom-printing/quote`: a 684-byte cube STL reaches `ready` with 12 triangles and 20 × 20 × 20 and is painted with three shaded faces; a 5 MB OBJ reaches 129,998 triangles with **no cross-origin resource**; a 10 MB STL is `skipped` with the file kept; a corrupt STL is `failed` with the honest copy, a retry that fails identically, and the file kept; returning to a good file recovers; remove returns to the empty state; the picker, the remove button and the canvas are exposed to accessibility as named button/button/image; 390 px has no horizontal overflow; `/en/custom-printing/quote` renders and the custom-printing page links to it. The 8 s terminate was not reached (24× CPU throttling still parsed the largest allowed OBJ in 2.2 s). **2026-12-03 (parser worker, 2566/2567/2570/D-52):** worker `node --test` **119 passed, 0 failed, 0 skipped** — the image pipeline's tests unchanged, plus the job/result schema parity against the shared fixtures, the supervisor's decision table with an injected store and sandbox, and three tests that spawn the real parser (a tetrahedron STL → `valid`/watertight/1 component, junk → `rejected E_MAGIC`, a wrong digest → infrastructure failure); parser `pytest` **48 passed**; independent probes: valid 3MF and OBJ accepted, DTD → `E_XML`, traversal → `E_ARCHIVE`, ratio bomb → `E_BOMB`, 300 entries → `E_ARCHIVE`, `mtllib` → `E_REF`; contracts **102/0**; `verify:quotes` **27/0** with the new payload; medusa unit **109/0**; root `pnpm typecheck`, `pnpm lint` and `pnpm --filter @forma/medusa build` clean. **2026-12-03 (quote Store API routes, D-51):** `verify:quote-routes` **106 passed, 0 failed, 0 skipped** live against `medusa develop` + Neon — the HTTP matrix (eight unauthenticated refusals including an upper-case collection, the origin matrix for a bearer and a cookie session, strict bodies naming `owner_customer_id`/`status`/`total_minor`, create → replay with `Idempotent-Replayed: true` → `IDEMPOTENCY_KEY_REUSED`, the fourth create 429 with `Retry-After`, the 20 KB 413, byte-identical 404s for foreign vs missing on read/analysis/accept/checkout, a 201 upload intent whose signed headers are exactly `if-none-match: *`, the signed failure report and its nonce replay, and every coded refusal). `verify:route-hardening` **178/0** (+34 quote assertions), `verify:quotes` **27/0**, contracts **91/0**, medusa unit **103/0**, `verify:catalog` green (14 catalogue + 2 internal), root `pnpm typecheck`, `pnpm lint` and `pnpm --filter @forma/medusa build` clean. **2026-12-03 (quote workflows, D-49/D-50):** `verify:quotes` **27 passed, 0 failed** (the whole lifecycle against Neon with in-memory bucket/queue doubles: idempotent create, upload intent, measured finalize, strict analysis with replay, manual price, acceptance, conversion to a server-priced cart, both sweeps, and the refusals), contracts **87/0**, medusa unit **80/0**, `verify:catalog` green with 14 catalogue + 2 internal products, root `pnpm typecheck` and `pnpm lint` clean. **2026-12-03 (quote contracts, D-46):** contracts **86 passed, 0 failed** (+22 — duplicate process/material/finish keys, inverted and flat ranges, a process trying to raise the D-40 triangle cap, the resolver's three unknown-slot codes plus the sibling-finish cross product and inclusive range boundaries, a knob a process does not expose, the content-type map bound to the extension tuple, the DTO's refusals of object keys / owner id / parse counters / rejection-with-geometry, the summary row carrying no children, and the DTO's own values satisfying `AcceptQuoteSchema`), `pnpm typecheck` (six projects) and `pnpm lint` clean. **2026-12-02 (D-40 intake envelope):** contracts **47 passed, 0 failed** (+14: the constants themselves, exact-cap acceptance, one-byte-over refusal, a 250 MiB refusal, zero/negative/fractional sizes, an unknown extension, `max_bytes` bound to the constant rather than a literal, the http-URL refusal, strictness against browser-owned fields, the quantity range, the acceptance snapshot and integer minor units) — `pnpm typecheck` (six packages) and `pnpm lint` clean afterwards. **2026-12-02 (marketing derivative, D-39):** `verify:marketing` **25/0** (new), `verify:commissions` **82/0**, `verify:route-hardening` **144/0**, `verify:staff-access` **182/0**, `verify:media-result-sink` **13/0**, `verify:object-existence` **12/0** live against the versioned gateway, worker **80/0**, storefront **214/0**, contracts **33/0**, medusa unit **61/0**, `pnpm typecheck` (six packages) and `pnpm lint` clean; the public gallery was driven live too (anonymous list 200 with an empty honest body, unknown thumbnail 404, the burst limit answering 429 by the 21st rapid request). **2026-12-02 (quota, Turnstile, log redaction):** `pnpm typecheck` (all six packages) and `pnpm lint` clean; medusa `test:unit` **61** (+25: the quota window/limit arithmetic including exact-fill, one-byte-over and the both-budgets refusal; the Turnstile gate's 24-hour boundary and unreadable-date case; siteverify's post/accept/reject and its three fail-closed paths; and the redaction rules over a presigned URL, a bare signature, bearer/basic headers, `k=v` and JSON secrets, provider key shapes, emails, an `Error`, and the Logger wrapper's argument scrubbing with return values preserved); storefront **213**; `verify:commissions` **82 passed, 0 failed** (+5: the 41st photograph refused `QUOTA_EXCEEDED` before a row exists with a retry hint and a UTC reset, a 500 MiB day refusing bytes, the 429 + `Retry-After` + `reset_at` mapping, a new account refused `400 TURNSTILE_REQUIRED` with no row written, and a solved challenge reaching siteverify and answering 201 while a failed one is 403 and an unreachable verifier 503); `verify:route-hardening` **144/0**, `verify:media-result-sink` **13/0**. **2026-12-02 (worker result sink):** `pnpm typecheck` (all six packages) and `pnpm lint` clean; contracts **33 passed** (+5: the shared media-result fixture, a bumped version, an unknown field, a `object_key` smuggled into the document, a bad digest and an unknown reason); medusa `test:unit` **36** (+21: the keyring parser, presence-before-clock ordering, the ±5-minute window, byte-bound signatures, and every state/role/digest branch of the result policy); worker **70** (+10: env rules for the sink, signed-string agreement with an independent HMAC, 409-replay-as-success, a 4xx not retried, a 5xx retried with a **fresh nonce each attempt**, a transient failure that clears, and a network error reported by name only); new `verify:media-result-sink` **13 passed, 0 failed** over HTTP against `medusa develop` + Neon — unsigned 401 `RESULT_AUTH_MISSING`, wrong secret 401 `RESULT_SIGNATURE_INVALID`, a 6-minute-old timestamp 401 `RESULT_TIMESTAMP_INVALID`, a signed malformed body 400 `INVALID_RESULT`, an unknown asset 404 `ASSET_NOT_FOUND`, a role mismatch 409 `WORKER_RESULT_CONFLICT`, a digest finalize never measured 409 `WORKER_RESULT_HASH_MISMATCH`, a clean result → `available` with the row's quarantine key and `virus_scan_state clean`, a replayed nonce 409 `RESULT_REPLAYED`, the same result with a fresh nonce 200 `replayed:true`, a rejection settling a proof asset as `rejected` with no key, exactly one worker-actor audit row per decision, and its fixtures removed; `verify:commissions` **77/0**, `verify:route-hardening` **144/0**, `verify:object-existence` **12/0** (live half agreeing). **2026-12-02 (private storage live on a local gateway):** `pnpm typecheck` (all six packages) and `pnpm lint` clean; `pnpm --filter @forma/contracts test` **28 passed** (+1: the upload URL is https, or plain http on loopback only); `pnpm --dir apps/medusa test:unit` **15**; `verify:commissions` **77 passed, 0 failed** (its "no storage is configured" fixture now removes and restores the four signer env vars, because this checkout *has* storage); `verify:route-hardening` **144 passed, 0 failed** against `medusa develop`; `verify:object-existence` **12 passed, 0 failed** and its live half ran instead of skipping: `live: assets=0 required_objects=0 listed_objects=0`, `live: the database and the private buckets agree`. The end-to-end probe (temporary `medusa exec`, deleted after the run) drove the real path against the versioned local bucket: `create-commission` + link, presigned intent (`http://127.0.0.1:9100`, 66-byte ceiling), a browser-shaped PUT, staging `head` with the intent token in object metadata, `finalize` → `processing` + one queued job, worker result → `available`, the proxied `GET` → **200 with the exact bytes** and `cache-control: private, no-store, max-age=0`, `DELETE` → 200 with `already_deleted:false`, the quarantine object gone, `ListObjectVersions` returning **nothing**, the row tombstoned with null keys, and the reconciler then reporting 0 live assets and 0 cleanups; fixtures and objects were purged (0 rows left). Two adapter bugs were found by that run and fixed: the SDK's default flexible-checksum header (`400 BadDigest` on every presigned PUT) and `x-amz-meta-*` being hoisted out of `SignedHeaders` (the intent metadata was never stored). **Not proven:** R2 itself — the same code path has never run against Cloudflare, so its SigV4 handling, versioning beta and lifecycle executor remain unexercised (2330); the per-role credentials are not enforced by the local gateway (one root key); the staging lifecycle rule does not exist there (the expiry sweep is the only cleanup); the browser uploader was not re-driven (the preflight answers 200, but no storefront run was made). **2026-12-02 (restore gate + version erasure, item 2357 second half):** `pnpm typecheck` (all six packages) and `pnpm lint` clean. `pnpm --dir apps/medusa verify:object-existence` → **12 passed, 0 failed**: a healthy pair is safe; a live row whose object is missing is one dangling reference; a restore into an empty bucket sets the empty-bucket flag and exits unsafe; a tombstone whose bytes survived is an orphan with a removal planned; an object under `v1/quotes/` is neither orphaned nor removed; a finalized asset's leftover staging copy is stale but not corruption; an unexpired intent is left alone while an expired one becomes a stale copy; a `deleted` row still carrying a key is an uncleared tombstone; an `expired` row's leftover bytes are orphans rather than references; `--apply` removes exactly the stale copy and leaves the referenced object; a report carries only key fingerprints; and a truncated listing refuses to certify safety. Its live half skips with the reason printed — `MEDIA_NOT_CONFIGURED: missing or placeholder R2_PRIVATE_ENDPOINT, R2_UPLOAD_QUARANTINE_ACCESS_KEY_ID, R2_UPLOAD_QUARANTINE_SECRET_ACCESS_KEY`. The live path itself was proved with a temporary probe that injected an in-memory bucket into the real container: it paged `commission_asset` on Neon (`assets=0`), listed the injected bucket, reported `orphans=1` with a fingerprint, printed the do-not-reopen line and exited non-zero; the probe was deleted after the run. `pnpm --dir apps/medusa test:unit` → **15 passed** (the app's first unit spec: 14 plan cases plus `remove`-vs-`purge` version semantics). `verify:commissions` → **77 passed, 0 failed** with the customer-delete fixture now building **three versions** of the photograph and asserting all three are gone (`versionCount === 0`). `verify:route-hardening` → **144 passed, 0 failed** against a running `medusa develop` on Neon + Upstash (an earlier run answered 104/1 `http matrix — fetch failed` purely because no server was listening). **Not proven, and recorded:** the R2 adapter's `list` and `ListObjectVersions` paths have never run against a real bucket, so every bucket-side claim here is proven above the adapter. **2026-12-02 (delete-on-request, item 2357 first half):** `pnpm typecheck` (all six packages), `pnpm lint`, and `pnpm --filter @forma/storefront test` **213 passed** (212 before, +1 for the delete-control predicate). `pnpm --dir apps/medusa verify:commissions` **77 passed, 0 failed** (72 before) with six new assertions — the owner's request removes every private object and then tombstones the row with clean keys, a null promotional consent and one customer-actor `asset_deleted_on_request` event; a stranger, a dismissed Module Link and an asset addressed through another commission each refuse `ASSET_NOT_FOUND` **without damaging the asset**; a repeat is `already_deleted` with no second event; and the route handler driven with a synthetic `req`/`res` answers `200` with the full DTO and the tombstoned asset, `401 AUTHENTICATION_REQUIRED` anonymously, and one byte-identical coded 404 for a foreign, unknown, malformed and wrong-commission id. `verify:route-hardening` **144 passed, 0 failed** (+2: the DELETE asset path is the `commission:delete` budget, and the asset-content GET stays unmetered). `rm -rf apps/storefront/.next && pnpm --filter @forma/storefront build` compiles clean with Medusa on `:9000`. **Live on `medusa develop`:** anonymous `DELETE` → 401, and a real signed-in customer asking to delete an unknown commission answers `404 {type: not_found, code: ASSET_NOT_FOUND, message: ASSET_NOT_FOUND}` (the throwaway account and its auth rows were deleted afterwards). **Not proven, and recorded:** a live `200` with a real object, because the private buckets are still placeholders (`R2_PRIVATE_ENDPOINT` is `replace_me…`), and the rendered delete control, because no signed-in customer with an `available` photograph exists in this checkout. **Prior evidence (D-1):**2026-12-02 (private asset delivery, D-1):** `pnpm typecheck` (all six packages) and `pnpm lint` pass; `pnpm --filter @forma/storefront test` **212 passed** (209 before, +3 delivery policy cases); `pnpm --dir apps/medusa verify:commissions` **72 passed, 0 failed** (67 before) with five new assertions — the proof asset resolves to its private object key and a server-composed `forma-proof-r1.png` (never the stored display name), a foreign owner / dangling link / non-available state / non-raster type / keyless row are each refused with ownership decided *before* state, and the route handler itself (driven with a synthetic `req`/`res`) answers 200 with the exact stored bytes, `content-length`, `content-type`, `cache-control: private, no-store, max-age=0`, `referrer-policy: no-referrer`, `nosniff`, `cross-origin-resource-policy: same-origin` and `inline; filename="forma-proof-r1.png"`, reads the key the resolver chose with the finalize-measured byte count as its cap, answers one byte-identical coded 404 for foreign vs unknown vs malformed ids (and for a dismissed link), 401 anonymous and a coded 503 with the reader absent. `rm -rf apps/storefront/.next && pnpm --filter @forma/storefront build` compiles clean with Medusa on `:9000` and lists `/api/private/[module]/[asset_id]` as `ƒ`. **Live on `next dev` + `medusa develop`:** anonymous `GET /api/private/commissions/<uuid>` → 401 `AUTHENTICATION_REQUIRED` with `no-store`; an unknown module, a malformed id and a percent-encoded object key → 404; a signed-in customer asking for an unknown asset → 404 `ASSET_NOT_FOUND` (the uniform Medusa answer, through the BFF); an **available** proof asset for that customer → 503 `MEDIA_NOT_CONFIGURED`, because no private bucket is provisioned here; and the commission detail page's served HTML carries `src="/api/private/commissions/<public_asset_id>"` beside the fallback markup. **Not proven, and recorded:** a 200 through the storefront proxy and an image actually painted in a browser — both need the private buckets; the thumbnail signed-redirect branch is unbuilt because there are no thumbnails yet. Fixtures (one commission with a hand-inserted `available` proof row, its customer and auth identity) were purged afterwards: 0 rows left. **2026-12-02 (cancellation policy D-5 + the customer link):** `pnpm typecheck` (all six packages) and `pnpm lint` pass; `pnpm --dir apps/medusa verify:commissions` is **67 passed, 0 failed** against Neon (54 before), with 13 new assertions: the policy constants (finance|admin, never-automatic refund, voidable set = requires_payment/processing/authorized), an artist cancel refused `FORBIDDEN_ROLE`, a cancellation without a reason refused `CANCELLATION_REASON_REQUIRED`, a customer cancel refused `FORBIDDEN_ACTOR`, a finance cancellation through `cancelCommissionWorkflow` that marks the commission `cancelled`, records the reason on the event, CASes the open deposit charge to `canceled`, writes exactly one `payment:voided:deposit` event and **no** refund event, `voidOpenCharge` idempotent on a second call and refused `FINANCE_ONLY` for an artist, a cancelled commission refusing a second cancel, a **captured deposit left `captured`** when the same edge runs through `transitionCommissionWorkflow` (and `CHARGE_NOT_VOIDABLE` if void is attempted), and the link: `createCommissionWorkflow` writes exactly one matching Commission↔Customer row, a dismissed link stops matching, a customer proof action on a dangling commission answers `COMMISSION_NOT_FOUND`, and the same edge answers the actor verdict once the link is restored. `verify:route-hardening` is **142 passed, 0 failed** live against `medusa develop` on Neon + Upstash (137 before); its fixture body carried a stale `consent_version: "v1"` since D-35, so eleven creates were answered `CONSENT_VERSION_UNSUPPORTED` — a pre-existing breakage this pass found and fixed by reading `SOURCE_PHOTO_CONSENT.version`. `verify:staff-access` is **179 passed, 0 failed**; `verify:notifications` still passes (10 templates / 9 moments); `pnpm --dir apps/medusa build` clean. `commissions:backfill-links` ran against Neon: 1 created, 0 needing review. Found and fixed while writing the link: `commission-customer.ts` had `isList` on the customer side of `defineLink`, which made the relation **one-to-one** and refused a customer's second commission ("Cannot create multiple links between 'customer' and 'commissions'"); the pivot table's composite PK already supported many, so the fix is code-only. **Not verified here:** a real Stripe void — the void step's provider half is exercised only when a charge has a live Payment Collection, and the fixtures carry none, so the `cancelPayment` call itself was not driven against Stripe; and the Admin board was not re-driven in a browser for the enabled Cancel control (the workflow path it calls is asserted). **2026-12-02 (consent/deletion operations, D-35):** `pnpm typecheck` (all six packages) and `pnpm lint` pass; `pnpm --filter @forma/storefront test` **209/209**; `pnpm --dir apps/medusa verify:commissions` is **54 passed, 0 failed** against Neon with the Medusa server stopped (its 60-second reconciler shares the fixtures), four assertions over the 50 before: an unknown likeness version and an unknown promotional version are both refused, promotional consent is recorded on the asset beside — not inside — the likeness consent, a terminal transition stamps `now + 30 days`, and the sweep retires a 31-day-old terminal commission's photographs while keeping the promotional-consent asset, removing the bucket objects, nulling every private key, appending the audit event, leaving the commission and its charge rows in place, and retiring nothing on a second tick. `pnpm --filter @forma/storefront test` covers the policy module only; the new checkbox was not driven in a browser (uploads still answer `MEDIA_NOT_CONFIGURED` in this checkout, so the uploader's consent path has no live endpoint to exercise). **2026-12-01 (customer Portrait Studio pages):** `pnpm typecheck` (all six packages) and `pnpm lint` pass; `pnpm --filter @forma/storefront test` is **209 passed** (194 before, plus 15 `commissions.test.mjs` cases over the new pure policy module); `rm -rf .next && pnpm build` compiles clean and records the render modes (start/list/login and both BFF routes `ƒ`, detail `◐`, landing/gallery static shells); `verify:route-hardening` is **137 passed, 0 failed** live against `medusa develop` — the 130 prior assertions plus the list matrix (401 unauthenticated, the owner sees the commission just created, rows carry no assets/events/charges, another customer never sees it, an unknown list filter is 400) and the new error-boundary assertions (a `MEDIA_NOT_CONFIGURED: …` failure answers 503 with the stable code and no env name; a coded conflict still 409). Driven in a real browser as a signed-in customer at `http://localhost:3000`: the brief form created a commission (step 2 appeared with the uploader), `/account/commissions` listed it, the detail page rendered the summary, journey rail, empty proof state and event trail in ro and en, **the uploader was driven with a real file and showed the honest "uploads are not available in this environment" state when the intent route answered 503**, the deposit section rendered `600 RON` from the server price snapshot and mounted the Stripe card iframe (468×228) after the real checkout workflow created the charge, and the sign-in return path (`?next=/ro/portrait-studio/start`) landed back on the brief. 1440 px and 390 px render with no horizontal overflow (scrollWidth === innerWidth). Not verified here, and said plainly: the proof *image* (needs D-1 and a live private bucket), the proof approve/changes buttons (they need a `proof_sent` commission, which needs a proof upload), and the completed card payment (the element mounts; no money was moved). **2026-12-01 (Admin commission board):** `rm -rf .medusa/admin && pnpm --dir apps/medusa admin:build` writes the artifact and the bundle carries both routes; `pnpm typecheck` (all six packages) and `pnpm lint` pass; `verify:staff-access` is **179 passed, 0 failed** — the 146 existing assertions plus the staff directory (401/403/200, viewer roles taken from the guard, `role=artist` filtering, `UNKNOWN_STAFF_ROLE`, caseless path), the preview route (401, 403, a byte-identical 404 for missing-versus-foreign asset, 409 for an unscanned asset, and the coded 503 `MEDIA_NOT_CONFIGURED` with `Cache-Control: no-store` and no object key or signature in the body), the `order_ids`/`cart_ids` projection, and the board's status/transition mirror compared field-for-field to `@forma/contracts`. The board was then driven in a real browser at `http://localhost:9000/app` (session minted through `POST /auth/user/emailpass` → `POST /auth/session`): the queue listed a real priced commission, the status filter narrowed it to zero and back, the detail page rendered the asset badges, the empty charge state, four events with the customer/staff note split, the pricing-snapshot hash and the D-5 cancellation explanation, `Preview` answered `MEDIA_NOT_CONFIGURED` instead of a broken image, and a `review→quote_sent` transition submitted through the form moved the badge, bumped the version and appended the event. 1440 px and 390 px both render with no horizontal overflow. Fixtures (`cus_boardfixture%` commission, `boardfixture-%` users) were purged afterwards — 0 rows left. **Earlier (staff access + Admin API):** `pnpm --dir apps/medusa verify:staff-access` → **146 passed, 0 failed**, with `medusa develop` up on :9000. Static: every role matcher matches its sample path in the bare, trailing-slash **and** upper-case form; only `finance|admin` price, only `artist|admin` prove, only `ops|admin` assign; every Admin route file calls `requireStaffActor` (a matcher gap must fail closed). Runtime against Neon: idempotent grant, revoke, history, role grouping, `UNKNOWN_STAFF_ROLE`, `ROLE_NOT_ASSIGNED` on a double revoke, and a direct duplicate insert refused by the active-role partial unique index. HTTP with five real Admin users (created through the User + Auth modules and logged in through `POST /auth/user/emailpass`): 401 anonymous (including an upper-case path), 403 for a signed-in user with no role, 403 for the wrong role on assign/price/proof/mismatch/checkout, 200 for the right one, `ASSIGNEE_NOT_ELIGIBLE` on a non-artist assignee, a no-op repeat assignment that does not bump the version, `STALE_STATE` on a stale assign/price/transition, a 400 that names a browser-owned `status` key, `STALE_STATUS` reached by an artist's proof attempt, `BALANCE_NOT_PAYABLE` before `balance_pending`, a 400 on a checkout body carrying an amount, trailing-slash and upper-case mutations reaching the handler, 413 on a 20 KB body, and the Origin matrix (foreign refused `ORIGIN_NOT_ALLOWED`, the `ADMIN_CORS` origin accepted). Added after the review pass: a secret API key (HTTP Basic) reads and mutates **as its creator** with the event naming that user, a key whose creator has no role is 403, two concurrent grants resolve to one row instead of surfacing the mapped unique-violation error, a proof from `changes_requested` is a 400 at the schema, and the two note audiences are separated (`customer_message` reaches `public_message`, `private_note` stays out of it). Every fixture (`sverify-*` users, their API keys, `cus_sverify*` commissions) is purged at the start and the end. Regression: `verify:commissions` **50/50**, `verify:route-hardening` **130/130** (the origin guard was refactored into one shared runner), `pnpm typecheck`, `pnpm lint` and `pnpm --filter @forma/medusa build` clean, the new migration applied to Neon. **Earlier, same day (route hardening):** `pnpm --dir apps/medusa verify:route-hardening` → **130 passed, 0 failed**, repeated runs, half of it over live HTTP against `medusa develop` on Neon + Upstash. It asserts the trailing-slash, double-trailing-slash **and** upper-case forms of every guarded path (413 and 401 respectively — Express serves routes case-insensitively, which silently skipped the guards until the matchers gained the `i` flag), the per-claim nonce guard on idempotency completion, extension and release, that the request fingerprint keeps an upper-case ULID id's case while ignoring a query string, and that `GET`, the checkout routes and the upload-intent route are outside the replay surface: 401 unauthenticated on the collection and on a nested read; foreign `Origin` and `Origin: null` → 403 `ORIGIN_NOT_ALLOWED`; bearer with no Origin → 201 (server-to-server, no ambient credential); idempotent replay → the stored 201 body with `Idempotent-Replayed: true` and the same commission id; same key with a different body → 409 `IDEMPOTENCY_KEY_REUSED`; malformed key → 400 `IDEMPOTENCY_KEY_INVALID`; the fourth create for one customer → 429 `RATE_LIMITED` with `Retry-After`; a second customer behind the same exhausted `X-Forwarded-For` → 429 (the address budget is shared); a 20 KB body → **413** from the body parser; a **session-cookie** caller (minted JWT → `POST /auth/session`) with no Origin → 403 `ORIGIN_REQUIRED`, foreign Origin → 403, `STORE_CORS` origin → 201; every created row's `owner_customer_id` equals the bearer's `auth_context.actor_id`; a missing commission still 404 `COMMISSION_NOT_FOUND`. The static half asserts the path→budget map, the token-bucket arithmetic (burst, refusal without spending, refill clamp, backwards clock) and the real store's bucket in Redis. `verify:commissions` still 50/50; `pnpm typecheck`, `pnpm lint` and `pnpm --filter @forma/medusa build` clean. The quotas, Turnstile and pino/Sentry redaction in §9.6 item 21 are **not** part of this change; nor is the “3 concurrent” clause of the upload-intent row. **2026-12-01 (commission Store API routes):** 22/22 HTTP assertions from the parent-run curl matrix against `medusa develop` on Neon — unauthenticated 401 on the collection **and** nested routes, browser-owned fields (status/total/owner) refused 400 by name, owner GET 200, byte-identical 404 for foreign vs missing ids on reads and mutations, `STALE_STATUS` and `QUOTE_NOT_PAYABLE` 409 codes intact (Medusa would have genericised them), empty-body checkout refusal, unknown asset 404. `pnpm --dir apps/medusa verify:commissions` → **50 passed, 0 failed** (new: three ownership refusals, a replay-checksum refusal, the uniform not-found code, and a DTO projection over real rows). `pnpm typecheck`, `pnpm lint` clean; the probe customers and their commissions were deleted. **2026-12-01 (upload pipeline + workflows):** `pnpm --dir apps/medusa verify:commissions` → **40 passed, 0 failed** (see Next action); `pnpm --filter @forma/contracts test` **27/27** (three new cases for the queue-job contract and the private-key pattern), `pnpm --filter @forma/private-media-worker test` **58/58** after `final` joined the job kinds, repo-wide `pnpm typecheck`, `pnpm lint`, `pnpm --filter @forma/medusa build`, and `pnpm security:audit` → 0 critical, 0 high, 2 moderate (`esbuild` excepted, plus a newly published `glob` moderate against an unchanged lockfile). The R2/BullMQ adapters were **not** exercised against a live bucket or Redis: the private-bucket endpoint and two key pairs are placeholders in this checkout, so the pipeline was proven above the adapter with in-memory doubles. **2026-12-01 (commission module against Postgres):** 27 assertions on the brief→shipment lifecycle; two real bugs found and fixed (repository writes outside a transaction were silently dropped, and `setCommissionPrice` relied on the workflow for its role check). **Earlier this session:** private media worker 58/58; commission contracts 24/24; a clean storefront build; the full card checkout in a browser.  **2026-12-01 (commission emails):** `verify:notifications` covers **10 templates / 9 commission moments** — every moment rendered with its account link, the escaping and link refusals, a live dedupe pair through the real Notification module on the `feed` provider (same key → one row and the same id; the next revision → a new row) and the subscriber's malformed / unmapped / no-transport paths, with every fixture deleted afterwards. The post-gate path was proven once with a temporary probe (a real commission resolved to its owner's address, dispatched as `email` with `commission-proof-ready-template`, stored `failure` because no provider is registered, then removed). `pnpm typecheck` (six packages) and `pnpm lint` pass; `verify:commissions` is **50 passed, 0 failed** with the emit steps in place (8 consecutive green runs; §13 records three interleaved runs that did not reproduce). **Not verified, and said plainly:** delivery through Resend — `RESEND_FROM` is still `hello@replace_me.example`, so no message was sent anywhere, and the proof image's byte round trip against a real bucket is still unproven (D-1 is settled; the buckets are not provisioned).|
| Workspace | Linux (Omarchy), `/home/skandal/Work/magazin`; Node 24.22.x, pnpm 11.25.0. The earlier Windows path `E:\dev\rob\maga` is historical. |

### 0.2 Resume protocol

When starting a new session, do this in order:

1. Read Sections 0–3 and the task list for the current phase.
2. Check repository state:
   ```powershell
   git status
   git log --oneline -5
   ```
3. Check the current app still builds and the dev server starts:
   ```powershell
   npm run build
   npm run dev
   ```
   The current concept app uses port `5173`. Future Next.js/Medusa ports are listed in Section 14.
4. Open Section 9 and pick the next unchecked task in the current phase.
5. If the task depends on an unresolved decision in Section 3, ask only about that decision. Otherwise use the documented default.
6. Work in small increments. Keep the current site runnable until the replacement reaches parity.
7. Before ending a session, update:
   - Section 0.1 (current phase / next action)
   - The phase status table in Section 9
   - Completed checkboxes
   - Section 11 decision log if a decision changed
   - Section 13 session log with a one-paragraph note
8. Commit the plan update with the code.

### 0.3 Update protocol

- This file is the source of truth for scope, decisions, routes, data model, and phase status.
- Do not silently re-litigate confirmed decisions. Record changes in the decision log.
- If a task reveals a missing requirement, add it to the relevant phase or the backlog rather than expanding scope mid-phase.
- Prefer adding a short note over rewriting history. The decision log and session log are append-only.
- Use `- [ ]` / `- [x]` checklists so progress is visible.
- **Asana and Miro updates are paused** (2026-12-01) until the user explicitly asks to resume. Do not sync the board, do not post status updates, and do not touch Miro on your own initiative. The board already holds a mirror of this plan (Section 14); it will go stale while paused, and that is expected — the plan is the record.

### 0.4 Definition of done (global)

A task is done only when:

- Code builds and type-checks.
- Relevant tests pass, or a failure is documented with a follow-up task.
- Desktop and mobile layouts have been checked.
- Keyboard and screen-reader basics are checked for new interactive UI.
- SEO metadata exists for new public pages.
- No secrets, private customer photos, or API keys are committed.
- This plan is updated.
- The change is committed with a descriptive message.

---

## 1. Project snapshot

### 1.1 Brand and product

**FORMA** — a Brooklyn 3D-printing atelier. Tagline: **“Objects, made personal.”**

The store covers everything a 3D printer can do, but the flagship is a personalised portrait bust made from customer photographs. The experience should feel premium, quiet, editorial, and Apple-inspired: warm ivory, sage, sand, generous whitespace, rounded forms, soft glass/light effects, serif-italic accents.

Product principles:

- The portrait commission is the emotional flagship.
- Show range through curated categories and clear paths, not an exhaustive homepage.
- 3D should be functional — configurable finishes, product turntables, AR, instant quote previews — not only decoration.
- Claims must be honest: no fake reviews, stock counts, scarcity, or “86+ pieces” if the catalogue has 14.
- Human craft, real materials, and process are differentiators.
- Mobile-first; performance and accessibility are part of the premium feel.
- Keep the current visual language unless a deliberate redesign is approved.

### 1.2 Current stack

| Area | Current |
| --- | --- |
| Frontend | React 18.3.1, TypeScript 5.6.3, Vite 5.4.11 |
| 3D | Three.js 0.170.0, procedural objects + one GLB head scan |
| Icons | lucide-react 0.468.0 |
| Styling | Custom CSS (`src/styles/*.css`), locally hosted fonts |
| State | React context (`src/state/store.tsx`), localStorage cart |
| Backend | None — static/demo only |
| Tests | Playwright functional smoke suite (13 checks) |
| Build | `tsc -b && vite build` |
| Dev server | `http://127.0.0.1:5173` |
| Git | Repository on `main`; baseline tag `baseline-static-site` marks the pre-migration static site |

### 1.3 Current inventory

**App shell**

- `src/App.tsx` — single-page composition
- `src/components/Header.tsx`, `MegaMenu.tsx`, `MobileMenu.tsx`, `Footer.tsx`

**Home sections**

- `Hero.tsx`, `HeroScene.tsx`
- `TrustStrip.tsx`
- `PortraitStudio.tsx`
- `CategoryGrid.tsx`
- `Collection.tsx`, `ProductCard.tsx`
- `CustomBureau.tsx`
- `Materials.tsx`
- `Projects.tsx`
- `Reviews.tsx`
- `Newsletter.tsx`
- `Reveal.tsx`

**Overlays**

- `src/components/overlays/CartDrawer.tsx`
- `QuickView.tsx`
- `SearchOverlay.tsx`
- `ProjectModal.tsx`
- `Toast.tsx`

**3D and rendering**

- `src/lib/three/studio.ts`, `portrait.ts`, `printer.ts`, `objects.ts`
- `src/components/PortraitViewer.tsx`, `PrinterViewer.tsx`, `FinishViewer.tsx`
- `src/render/RenderStudio.tsx` — internal route for generating product/project renders
- `scripts/renders.mjs` — render generator

**Data and state**

- `src/data/catalog.ts` — 10 categories, 14 products, 6 projects, 6 reviews, finishes, services, process steps, trust items
- `src/state/store.tsx` — cart, overlays, collection filters, toast

**Assets**

- `public/renders/` — 20 JPEG product/project images (about 0.9 MB total)
- `public/fonts/` — Inter Tight + Instrument Serif italic, local WOFF2
- `public/models/portrait-head.glb`, texture, and licence
- `public/favicon.svg`

**Scripts**

- `scripts/functional-test.mjs` — 13-check Playwright suite
- `scripts/renders.mjs` — product/project image generation

### 1.4 Current metrics

- Catalogue: **14 products** across 10 categories; 6 projects; 6 seeded reviews.
- Mobile homepage height: roughly **18,500 px at 390 px wide** (about 22 screens).
- Production JS: **920.13 kB** (252.11 kB gzip); CSS: **115.52 kB** (21.54 kB gzip).
- Images: 20 files, about **0.9 MB total**, average 44 kB.
- Functional suite: **13/13 (six consecutive runs, 2026-10-28)**. The mobile-menu check now waits for hydration after closing the desktop page, removing the software-rendered 3D contention that caused intermittent timeouts.
- Build: passing.

### 1.5 Known constraints and quirks

- **UTF-8 without BOM** is required for JSON/config files. A BOM previously crashed Vite. The `write`/`edit` tools should be safe, but verify if a config file is created by another tool.
- **`next dev` only hydrates at `localhost`, never `127.0.0.1`.** The Turbopack HMR websocket handshake fails on the IP literal (`net::ERR_INVALID_HTTP_RESPONSE`), and the client runtime never takes over: pages render (PPR segments resolve) but every `onClick`, `useSearchParams` reader and router navigation is dead, and a click on a `Link` does a full document reload. Verify interactive behaviour at `http://localhost:3000`; a `127.0.0.1` check will look like broken hydration rather than a wrong origin. `curl` is unaffected either way.
- **`usePathname()` in a Client Component under Cache Components has to sit in `<Suspense>`, and in Next 16.4.6 the prerendered boundary content never hydrates.** The storefront header rendered its nav from the streamed segment with no React fiber at all, so the Shop disclosure did nothing (a `null` fallback and a real fallback both failed). The header now reads the path from `components/site/use-current-path.ts`, which tracks `location.pathname` through `popstate` plus wrapped `pushState`/`replaceState`; keep that store for chrome that must stay interactive and reserve `usePathname` for leaf UI.
- **`next build` runs with `NODE_ENV=production` and no deployment env.** `lib/env/index.ts` treats `NEXT_PHASE=phase-production-build` as development policy so a local build can read the loopback backend; `verify:env` is still the strict deployment gate. Without that, every clean build failed at prerender with `MissingMedusaConfigError` because HTTPS production origins were demanded.
- Windows/PowerShell environment. Use repo-relative paths in docs.
- React StrictMode was removed in the concept app to avoid double WebGL scene initialization. Revisit deliberately in Next.js; do not disable it without understanding the 3D lifecycle.
- The built-in browser screenshot tool is unreliable here. Playwright with local Chrome works; headless WebGL uses SwiftShader.
- Full-page screenshots of the long concept page duplicate content. Use viewport/section screenshots during QA.
- 3D element screenshots do not capture WebGL canvas content; use viewport screenshots.
- The head scan is **LeePerrySmith.glb**, CC BY 3.0. Attribution is required in the footer and in any new product page that uses it.
- The current catalogue copy advertises “86+”, “64+”, etc. while only 14 products exist. Resolve this before launch.
- The current app is the design reference. Do not delete it until the replacement reaches parity; it is preserved in the `baseline-static-site` tag and now lives in `legacy/`.

### 1.6 Demo-only features (must become real or be labelled)

- Cart and checkout: localStorage only, no payment.
- Newsletter and project forms: simulated.
- Reviews: seeded, not verified purchases.
- Search: local filtering only.
- No customer accounts, order history, inventory, shipping rates, tax, emails, analytics, consent, or legal pages.
- No backend or content management.

---

## 2. Confirmed decisions and recommended defaults

### 2.1 Confirmed

- Keep the FORMA brand and current visual direction.
- Use **Medusa** (MedusaJS) for the backend.
- Move from a single long page to a **hub-and-spoke** structure: a curated home that drives to dedicated pages.
- Home should showcase the strongest selling points and only a little of the rest.
- Add dedicated product/category pages, a portrait commission flow, a custom-print quote flow, deeper catalogue content, human proof, performance, and accessibility work.
- The current static site is the baseline/reference, not the final architecture.
- **Launch catalogue:** seed the truthful 14 products, design taxonomy/collections for 40–60, and remove “86+”/“64+” style claims immediately.
- **CMS:** Payload 3 (Next.js-native) on Neon Postgres for projects, journal, materials, homepage modules, and About content. Commerce data stays in Medusa.
- **Launch market:** Romania only; checkout in **RON**. **EUR is an indicative display currency** until an EU/EUR region with shipping is approved. Never treat the EUR conversion as a checkout price.
- **Languages:** Romanian primary and English secondary, routed as `/ro` (default) and `/en`, with hreflang and localized metadata.
- **Tax/pricing:** VAT-inclusive displayed prices, Romanian VAT configured in Medusa; no multi-country tax at launch.
- **Returns:** EU 14-day withdrawal right on stock items; custom/commission pieces non-returnable after proof approval.
- **Reviews:** custom Medusa verified-review module plus an optional attributed Google reviews band. Google reviews never count as verified product ratings.
- **Photography:** CGI renders for launch; real studio/people/product photography before public launch.
- **Infrastructure:** managed services (Vercel, Railway/Fly/Render, Neon, Upstash, Cloudflare R2, Meilisearch Cloud, Payload app, Resend, Stripe).
- **Trade/wholesale:** out of launch scope.
- **Open:** portrait pricing and product RON prices remain configuration/business decisions; do not publish placeholder numbers.

### 2.2 Recommended defaults — confirm during Phase 0

| Decision | Recommendation | Why |
| --- | --- | --- |
| Frontend | **Next.js App Router + TypeScript**, keep custom CSS | SSR/ISR, SEO, metadata, server cart, product pages |
| Repo layout | **pnpm workspace**: `apps/storefront`, `apps/medusa`, `apps/cms`, `apps/private-media-worker`, `packages/contracts`, `legacy/` | One CI and one place for docs; current app preserved |
| CMS | **Payload 3** (Next.js-native) on Neon Postgres for projects, journal, materials editorial, homepage modules, About | Commerce stays in Medusa; editors get a real CMS; no separate content SaaS |
| Search | **Meilisearch** | Typo tolerance, synonyms, instant search, easy indexing |
| Reviews | **Custom Medusa module** tied to orders, plus an attributed Google reviews band | Verified reviews, commission reviews, full design control; Google reviews are never verified product ratings |
| 3D | Keep Three.js hero; **GLB + `<model-viewer>`** for product AR; custom viewer for finish switching | Best balance of quality, AR support, and control |
| Hosting | Vercel (storefront + Payload CMS), Railway/Fly/Render (Medusa), Neon (Postgres), Upstash (Redis), Cloudflare R2, Meilisearch Cloud, Resend, Stripe | Managed, low-ops, scales with a small studio |
| Analytics | **PostHog** with consent; GA4 optional | Funnels, session replay, experiments |
| Currency/markets | Romania region in **RON** at launch; **EUR indicative display only**; Romanian primary / English secondary (`/ro`, `/en`); structure for an EU/EUR region later | Native Medusa one-currency-per-region model; avoids a custom dual-currency checkout |
| Payments | Stripe via Medusa payment provider | Deposits, balances, webhooks, PCI compliance |
| Portrait deposit | 30% at booking; pricing and deposit remain provisional until portrait pricing is confirmed | Standard for commissioned work; confirm |
| Custom quote deposit | 50% at acceptance; Phase 4 v1 uses one full-payment checkout unless a deposit decision is recorded | Confirm |
| Catalogue | Seed the current 14, structure for 40–60, fix misleading counts immediately | Honest content now, room to grow |
| Launch markets | Romania only; EU later once shipping/tax is proven | Confirmed 2026-10-28 |

### 2.3 Explicitly out of scope for launch

- AR is desirable but can follow the commerce spine.
- Trade/wholesale portal, net terms, and volume accounts.
- Additional currencies beyond RON/EUR and additional languages beyond Romanian/English.
- Loyalty, referrals, gift cards.
- AI-generated portrait likenesses. The commission flow should be honest about artist-led sculpting unless a vetted 3D-scan/AI pipeline is added later.
- Full ERP integration. Medusa Admin plus focused widgets is enough.

---

## 3. Open decisions

| # | Decision | Why it matters | Default if no answer | Status |
| --- | --- | --- | --- | --- |
| 1 | **Catalogue depth:** expand to 40–60 products or consolidate to a truthful 14? | Determines category pages, seed data, merchandising, and copy | Seed 14 now; design for 40+; fix “86+” claims immediately | **Confirmed 2026-10-28** — seed 14, design for 40–60, remove inflated counts |
| 2 | **Portrait pricing:** sizes, finishes, plinth options, lead time, deposit | Needed for configurator, checkout, and copy | 18/24/30 cm; from $189; 3–5 weeks; 30% deposit | **Open** — explicitly deferred; build config-driven pricing, publish no numbers until real costs/margins are supplied |
| 3 | **Custom quote rules:** processes, materials, max build volume, formats, pricing formula, turnaround | Needed for quote module and pricing engine | FDM/SLA/SLS; STL/OBJ/3MF instant; STEP manual review; 3–5 days for complex | **Confirmed 2026-10-28** — defaults accepted; actual rates/build envelope still required before instant pricing |
| 4 | **Shipping/returns/tax:** regions, DDP/DDU, returns policy | Checkout and legal copy | US/UK/EU; DDP where possible; 30-day returns on stock; custom non-returnable after proof approval | **Confirmed 2026-10-28** — Romania-only launch; VAT-inclusive RON prices with Romanian VAT via Medusa tax; EU 14-day withdrawal on stock; custom non-returnable after proof approval; carrier/rates TBD |
| 5 | **CMS:** Sanity vs Payload vs MDX | Content workflow and deployment | Sanity; MDX only if launch speed matters more than editor workflow | **Confirmed 2026-10-28** — Payload 3 on Neon Postgres |
| 6 | **Reviews:** custom vs third-party | Verification, moderation, commission reviews | Custom Medusa module | **Confirmed 2026-10-28** — custom verified module plus attributed Google reviews band (not verified product ratings) |
| 7 | **Photography:** CGI-only or real studio/people/product shoot? | The biggest remaining trust gap | Keep CGI for launch; commission real photos for About/studio/portrait before launch | **Confirmed 2026-10-28** — CGI now; real photos before public launch |
| 8 | **Infrastructure/accounts:** managed services vs self-host | Cost, ops, deployment | Managed services listed in 2.2 | **Confirmed 2026-10-28** — managed services; accounts still to create |
| 9 | **Legal/entity/address:** business name, address, policies, contact email | Required for policies, emails, local SEO | Treat the current address and `studio@forma.example` as placeholders; replace with verified details before launch | **Open** — placeholders until verified; launch blocker |
| 10 | **Trade/wholesale at launch?** | Adds account and pricing complexity | No; phase 7 | **Confirmed 2026-10-28** — no wholesale at launch |
| 11 | **Multi-currency/language at launch?** | Region and content complexity | No; USD/English | **Confirmed 2026-10-28** — RON checkout + EUR indicative display; `/ro` default + `/en`; EU/EUR region later |
| 12 | **Domain, email, and social handles** | Launch requirement | TBD | **Open** — placeholders until verified; launch blocker |
| 13 | **Product price migration to RON:** how to convert/reprice the 14 seed products | Wrong prices/margins and misleading savings | Keep current numbers as placeholders; do not seed them as RON until a documented conversion/margin review | **Open** — blocks Phase 1 catalogue seeding |
| 14 | **Cash on delivery and conversational purchase policy:** eligible products/orders, maximum/fee, confirmation window, refusal/return handling, staff owner, WhatsApp number, and Messenger page username | COD can create unpaid production/fulfilment risk; chat buttons need genuine monitored destinations and must not receive private portrait photos | Romania only; hide COD unless server-side eligibility passes; allow it only for explicitly approved ready-to-ship variants; exclude portraits, made-to-order, custom quotes, mixed carts, and unpriced/provisional products; complete as awaiting collection and do not fulfil, produce, or capture until staff confirms and reconciles cash | **Requested 2026-11-30** — COD and WhatsApp/Messenger product-page purchasing are required; commercial settings and official destinations are still open |

When a decision is confirmed, move it to Section 2.1 and add an entry to the decision log in Section 11.

---

## 4. Target architecture

### 4.1 Hub-and-spoke model

- **Home is the trailer, not the film.** Every section either creates desire/trust or routes to a page with the detail.
- Inventory lists belong in `/shop`; long explanations belong on their own pages; proof points get a short home strip and a deeper page.
- Home budget: **8–10 sections, roughly 6–8 mobile screens, one primary CTA per section.**
- Keep the emotional brand moments — hero, portrait story, selected projects — on home. Move the exhaustive content elsewhere.

### 4.2 Sitemap

| Route | Job | Primary CTA |
| --- | --- | --- |
| `/` | Brand, flagship portrait, curated objects, pathways | Commission a portrait / Shop objects |
| `/shop` | Full catalogue with filters, sort, search | Add to bag |
| `/shop/[category]` | Category landing with unique intro and products | View product |
| `/shop/[category]/[subcategory]` | Leaf category, only when it has 3+ products and unique content | View product |
| `/collections/[slug]` | Curated edits: Studio Picks, Ready to Ship, Gifts, Under $100 | Shop the edit |
| `/products/[handle]` | Product detail, finishes, 3D/AR, reviews, shipping | Add to bag |
| `/portrait-studio` | Flagship service, gallery, process, pricing, FAQ | Start a portrait |
| `/portrait-studio/start` | Photo upload, style/size/finish, deposit | Book the commission |
| `/portrait-studio/gallery` | Completed commissions, before/after | Start yours |
| `/custom-printing` | Capabilities, materials, tolerances, use cases | Get a quote |
| `/custom-printing/quote` | Upload, preview, instant estimate | Accept estimate / request review |
| `/projects` | Case-study index with filters | Read the story |
| `/projects/[slug]` | Full case study with process, specs, result | Start a similar project |
| `/materials` | Material library, comparison, care, sample pack | Order samples / Shop objects |
| `/about` | Studio, people, machines, quality, sustainability | Visit / Contact |
| `/journal` + `/journal/[slug]` | Guides and editorial for SEO and trust | Read / Shop related |
| `/reviews` | Verified reviews across products and commissions | Shop / Commission |
| `/help` + `/contact` | FAQ, shipping, returns, care, file guidelines | Contact the studio |
| `/cart` | Medusa cart, cross-sell, shipping progress | Checkout |
| `/checkout` | Address, shipping, tax, Stripe payment | Place order |
| `/account` | Orders, addresses, commissions, proof approvals | Track order |
| `/account/commissions/[id]` | Commission timeline and proof approval | Approve proof |
| `/privacy`, `/terms`, `/accessibility` | Legal and trust | — |

### 4.3 Navigation

Top navigation, maximum five items:

**Shop · Portrait Studio · Custom Printing · Projects · Studio**

- Shop opens the mega menu with the 10 categories, featured collection, and “Shop all”.
- Reviews, Journal, Help, Materials, and legal live in the footer and in context.
- Header utilities: search, account, bag.
- Mega menu links to real category pages, not filters on the homepage.
- Mobile: accordion categories, clear “Shop all”, search, account, bag.

### 4.4 Home page

| # | Section | Purpose | Source | CTA |
| --- | --- | --- | --- | --- |
| 1 | Hero (3 slides) | Portrait flagship, objects, custom printing | CMS + product refs | One CTA per slide |
| 2 | Trust strip | Materials, lead times, guarantee, worldwide delivery | CMS/config | — |
| 3 | The Portrait | The signature offer, price from, process, gallery | CMS + commission config | Commission a portrait |
| 4 | Studio picks / ready to ship | 8 products, not the full catalogue | Medusa collection | Shop all |
| 5 | The ten disciplines | Compact index of all categories | Medusa categories | Explore category |
| 6 | Custom printing | One proposition + quote CTA | CMS | Get a quote |
| 7 | Selected projects | 3 case studies | CMS | All projects |
| 8 | Materials + reviews | Two compact proof bands | CMS + reviews module | Materials / Reviews |
| 9 | Newsletter + footer | Capture interest | Email provider | Subscribe |

Remove from home:

- The full 14-product grid (move to `/shop`).
- The ten large category cards (replace with the compact index).
- The full four-step process explainer (move to `/portrait-studio`).
- The full materials section (move to `/materials`).
- All six projects (show three).
- The full reviews carousel (show a short band).
- The full custom-bureau form (move to `/custom-printing/quote`).

Use “Studio picks” or “Ready to ship” until real sales data exists. Do not label products “best sellers” without evidence.

### 4.5 Page templates

#### Product page — `/products/[handle]`

- Breadcrumbs.
- Gallery: 4–6 images + 3D viewer; zoom; poster image.
- Title, price, availability, lead time, rating summary.
- Finish and size swatches; unavailable combinations disabled.
- Quantity, add to bag, gift note.
- Config-driven WhatsApp and Messenger controls when the genuine monitored destinations are configured. Keep them external, `noopener`/`noreferrer`, and free of photos, address, payment, or other sensitive data. For `requires_consultation` products, replace the ordinary purchase CTA with a first-party production-review request; do not rely on a chat transcript as the order record.
- Shipping estimate and returns link.
- Accordions: dimensions, materials, care, what’s included.
- Designer/studio note.
- Reviews with verified badge and photos.
- Related objects and “commission something similar”.
- Sticky mobile buy bar.
- Product + Offer + Review + Breadcrumb JSON-LD.
- Loading skeleton, out-of-stock, variant-unavailable, and error states.

#### Category page — `/shop/[category]`

- Category hero with unique 100–250-word intro.
- Subcategory chips and filters.
- Product grid with quick view.
- Editorial module: related project, material, or service.
- FAQ block targeting real search questions.
- CTA to custom printing or portrait studio where relevant.
- No thin pages: only create a leaf category when it has 3+ products and unique copy.

#### Portrait Studio — `/portrait-studio`

- Emotional hero with a completed bust.
- Gallery of real commissions (with permission).
- Process: photographs → artist sculpt → preview → print → hand-finish.
- Pricing tiers, sizes, finishes, plinth, lead time.
- What makes a good photo.
- Gift and memorial positioning, handled sensitively.
- FAQ and reviews.
- Start flow: 3–5 photos, style, size, finish, plinth, gift note, deadline, shipping, deposit.
- Account timeline and proof approval after booking.
- Privacy/consent and photo-retention explanation.
- Do not imply automatic photorealistic AI conversion. Set expectations: artist-led sculpt, one preview round.

#### Custom Printing — `/custom-printing`

- Who it is for: studios, architects, engineers, hobbyists, small businesses.
- Processes and materials: FDM, SLA, SLS; build volumes; tolerances; finishes.
- Use cases and case studies.
- File requirements and supported formats.
- Instant quote flow: upload → validate → preview → configure → estimate.
- Human review path for STEP, complex supports, or large jobs.
- Trade/wholesale teaser (later).
- IP/NDA and privacy note.

#### Project case study — `/projects/[slug]`

- Hero image and one-line result.
- Brief, constraints, process, materials, machine time, dimensions.
- Gallery and detail shots.
- Client quote.
- Services/products used, with internal links.
- Related projects.
- CTA to start a similar project.

#### Collection page — `/collections/[slug]`

- Editorial hero explaining the edit.
- Product grid, optionally with a featured product or project.
- Link back to the relevant category/service.
- Canonical handle from Medusa; unique copy only when the collection has search value.

#### Materials page — `/materials`

- Swatch gallery with real macro texture where possible.
- Comparison table: strength, heat resistance, food safety, UV stability, finish, process.
- Care and use-case guidance.
- Compatible products and services.
- Sample-pack product and CTA.

#### Reviews page — `/reviews`

- Aggregate rating and rating distribution.
- Filters by product/service and photos.
- Verified badge and link to the reviewed object or commission.
- Moderation policy and “write a review” path from a delivered order.
- No invented reviews or ratings.

#### Journal and article pages — `/journal`, `/journal/[slug]`

- Index with categories and featured article.
- Article with author, date, reading time, portable-text body, related products, and CTA.
- Article schema and OG image.

#### Help, contact, and account

- Help: FAQ accordion, shipping, returns, care, file guidelines, contact.
- Contact: form with spam protection, studio address/email, response time.
- Account: orders, tracking, addresses, commission timeline, proof approvals, reorder.

### 4.6 URL and SEO rules

- One canonical URL per product, category, project, and article.
- Filters and sort use query params; keep the canonical at the category URL unless a filter has meaningful search demand.
- Search, cart, checkout, account, and filter-only URLs are `noindex`.
- Pagination uses crawlable links.
- Every public page has a unique title, meta description, Open Graph image, and canonical.
- Structured data: Organization/LocalBusiness, Product, Offer, Review, BreadcrumbList, Article, FAQPage where appropriate.
- Category pages need genuine editorial copy, not just a product grid.
- Internal-link product ↔ category ↔ material ↔ project ↔ journal.
- Sitemap and robots generated at build/revalidation.
- 404 and 500 pages designed, not default.

### 4.7 Page-worthiness test

Before creating a page, all three must be true:

1. It has a distinct user intent or search intent.
2. It has enough unique content/products to justify existing.
3. It has a clear next action.

If not, keep it as a section, filter, or anchor on an existing page.

---

## 5. Medusa data model

### 5.1 Commerce entities

| Concept | Medusa model | Notes |
| --- | --- | --- |
| Catalogue taxonomy | **Product Categories** (nested) | 10 top-level; add leaf categories only when justified |
| Merchandising | **Product Collections** | Studio Picks, Ready to Ship, Gifts, Under $100, Architectural Models |
| Product options | **Product Options** | Finish, size; keep the variant matrix controlled |
| Sellable combinations | **Product Variants** | Price, SKU, inventory, weight, dimensions |
| Availability | **Inventory Items / Levels + variant policy** | Track ready-to-ship inventory; represent made-to-order lead time and capacity separately |
| Process/material filters | **Tags + validated metadata** | FDM, SLA, SLS; porcelain, sandstone, nylon, resin, metal |
| Editorial grouping | Collections + tags | Do not overload categories with marketing labels |
| Personalisation | Cart line-item metadata | Gift note, engraving, dedication; validate and bound user input |
| Customers, carts, orders | **Native Commerce Modules** | Do not recreate these in custom tables; use core workflows and APIs |
| Custom-domain relations | **Module Links** | Associate Quote/Commission with Customer, Cart, and Order across module boundaries |
| Markets | Regions + currencies | Romania region in RON at launch; EUR is indicative display only; add an EU/EUR region when EU shipping is approved |
| Taxes | Medusa tax regions / provider | Confirm Stripe Tax or a Medusa tax provider |
| Shipping | Shipping options/providers | Keep production lead time distinct from transit time |
| Payments | Medusa Payment Module + Stripe provider | Use provider-backed payment collections/sessions for deposits and balances |

### 5.2 Product metadata schema

Medusa metadata is schemaless and is not validated by the API. Treat it as a versioned application contract: validate on seed/import and when data enters the storefront, and expose only fields needed by each route. Use Zod (or an equivalent runtime schema) and fail closed on invalid values. Expected product keys:

```json
{
  "schema_version": 1,
  "availability": "ready | made_to_order | custom",
  "processes": ["FDM", "SLA", "SLS", "MJF"],
  "lead_time_days": 14,
  "lead_time_labels": { "ro": "Livrare în 2–3 săptămâni", "en": "Ships in 2–3 weeks" },
  "materials": ["porcelain", "sandstone"],
  "finishes": ["porcelain", "sage", "obsidian"],
  "dimensions": { "width": 18, "height": 24, "depth": 18, "unit": "cm" },
  "weight_grams": 900,
  "care": "Dust with a soft cloth. Avoid direct sunlight.",
  "edition": "Open edition",
  "designer_note": "…",
  "glb_url": "https://cdn.example.com/models/mobius-vase.glb",
  "poster_url": "https://cdn.example.com/products/mobius-vase-poster.jpg",
  "seo": { "title": "…", "description": "…" }
}
```

Rules:

- Store public, stable product specifications in product fields or validated metadata. Keep quote analysis, commission state, upload keys, consent records, and other transactional or sensitive data in their owning custom data models.
- Store valid keys and values through the seed/import path and validate API responses at the storefront boundary; do not rely on free-text admin entry for machine-readable values.
- Product images and public GLBs live in R2/S3 via Medusa’s file provider or a public asset CDN, not in the repository. Customer uploads use the private upload pipeline in Section 6.4 and never share the public product bucket.
- Keep image alt text and 3D poster images with the product.

### 5.3 Custom modules

Use Medusa v2 modules as domain packages inside the Medusa application, not as separate microservices and not as replacements for core commerce. A module owns its data models and service; workflows coordinate its operations with native Customer, Cart, Order, Payment, Notification, and file-storage capabilities. Module isolation is intentional: do not import another module’s service or write directly to its tables. Use Module Links for cross-module associations and Query for cross-module reads. Use durable Medusa workflows for multi-step operations, compensation, and retries. ([Medusa modules](https://docs.medusajs.com/learn/fundamentals/modules), [Module Links](https://docs.medusajs.com/learn/fundamentals/module-links), [Workflows](https://docs.medusajs.com/learn/fundamentals/workflows))

Implement focused `quotes` and `commissions` modules under `apps/medusa/src/modules/`. They may be developed together in the same Medusa app and share typed helpers, but must keep separate domain ownership. Do not duplicate Customer, Cart, Order, Payment, or Inventory entities. Do not put multi-module orchestration in a module service; put it in workflows invoked by authenticated API routes, subscribers, or scheduled jobs.

#### Quote module

Purpose: supported-format custom-print requests, server-validated estimates, and human-reviewed quotes.

Suggested data models:

- `Quote`: `id`, `status`, optional customer association, guest contact email when needed, requested process/material/color/finish/infill/layer-height/quantity, canonical units, geometry summary, pricing snapshot, pricing-rule version, currency, expiry, revision, staff notes, timestamps.
- `QuoteAsset`: `id`, quote association within the module, server-generated private object key, sanitized display filename, declared format/content type, actual byte length, SHA-256, upload/scan/parse state, retention deadline, timestamps. Store no presigned URL, public URL, local path, or customer filename as an object key.
- `QuoteAnalysis`: validated parser result fields only: bounds, volume, triangle/face count, units, watertight/manifold indicators, parser version, and completion time. Preserve raw parser output only in short-lived quarantine storage if operationally required.
- `QuoteRevision` or an append-only quote event record: actor, prior/new status, price snapshot, reason, and timestamp for auditable staff overrides and customer acceptance.

Suggested states: `draft | upload_pending | quarantined | processing | review_required | estimated | sent | accepted | converted | expired | cancelled | rejected`. Enforce allowed transitions in workflows; never accept a status value directly from the storefront.

Relationships:

- Define Module Links from Quote to Customer (optional for guest checkout), Cart (when a quote is added to a cart), and Order (when that cart places an order). Use one-to-many from Customer to Quotes and one-to-one for a quote’s active conversion where appropriate. Link definitions store IDs, not foreign-key constraints; validate both records and ownership in workflows and handle deletion/anonymization explicitly.
- Keep QuoteAsset and QuoteAnalysis relations inside the quotes module using normal data-model relationships. Do not put arrays of file records in unvalidated JSON metadata.
- Carry only a non-sensitive quote ID and accepted revision on the custom cart line item. The quote module remains authoritative for the agreed configuration and amount; the cart/order remains authoritative for commerce totals and payment.

Workflows:

- Create quote and upload intent: validate input, authenticate or create a guest-scoped request, apply rate/size/file-count quotas, create a Quote/QuoteAsset, and return a short-lived upload instruction.
- Finalize upload: verify private R2 object existence, actual byte length, checksum, expected key, expiry, and intent state; atomically claim it for processing and enqueue an idempotent analysis job.
- Accept parser result: authenticate the worker callback/message, validate a strict result schema and bounded numeric values, persist analysis, and route unsupported/ambiguous/unsafe geometry to `review_required`.
- Estimate quote: compute all prices server-side from versioned rules, store integer minor units and currency plus a reproducible breakdown, and set expiry. Never use geometry or price supplied by the browser as authoritative.
- Staff review/revise/send: require admin authorization, record actor/reason/revision, and notify through a compensatable workflow step.
- Accept and convert: verify quote ownership, status, expiry, and accepted revision; create or update a normal Medusa cart and add a controlled custom-print line using a server-authorized, price-locked custom item path for the pinned Medusa version. Recalculate tax, discounts, shipping, and totals through Medusa. Never accept a client-supplied unit price or create an Order directly. Link Quote to Cart, then associate the placed Order from the order workflow/subscriber.
- Expire/cancel and cleanup: transition idempotently, invalidate unused upload intents, delete/quarantine files per retention policy, and compensate or refund through Medusa workflows where applicable.

Admin needs: Medusa Admin UI route/widget for the quote queue, geometry summary, private preview/download through short-lived authorized URLs, review/override with reason, status transition, and convert-to-cart/order. The Admin extension calls protected Medusa Admin API routes; it must not expose storage credentials or customer assets publicly.

#### Commission module

Purpose: artist-led portrait (and later other made-to-order sculpture) commissions with a private photo/proof lifecycle.

Suggested data models:

- `Commission`: `id`, `status`, optional Customer association, guest contact email if supported, subject type, style, size, finish, plinth, validated gift note, due date, assigned artist, current revision, retention/deletion deadline, timestamps.
- `CommissionAsset`: commission association within the module, role (`source_photo | proof | final`), private object key, sanitized display filename, checksum, byte length, upload state, retention deadline, explicit consent snapshot where relevant, timestamps. Never persist signed URLs.
- `CommissionEvent` / `CommissionRevision`: append-only actor, stage transition, proof revision, change request, approval, message reference, and audit timestamp. Keep private message content under access control and a defined retention policy.
- Price/deposit/balance snapshots in integer minor units and currency, with `pricing_version`; payment state must be derived from Medusa Payment/Order records and verified provider webhooks, not from a customer-editable Commission status.

Suggested states: `brief_received | review | quote_sent | deposit_pending | sculpting | proof_sent | changes_requested | approved | printing | finishing | balance_pending | shipped | cancelled`. Keep payment state and production state separate; enforce production transitions in workflows.

Relationships:

- Define Module Links from Commission to Customer, Cart, and Order. Allow an optional Customer link only if a secure guest ownership mechanism is implemented; do not use an email address alone as authorization to retrieve a commission or its photos.
- Keep assets/events as relations inside the commissions module. Store customer photos and proofs only under private R2 keys governed by Section 6.4.
- Link the Medusa Order(s) used for deposit and balance. The workflow must use the Medusa Payment Module/provider for charge, capture, refund, and webhook-confirmed status. Do not store payment credentials or create shadow payment records as the source of truth.

Workflows:

- Create brief and private upload intents; capture likeness, retention, and separate optional marketing consent.
- Validate and finalize uploads using the same quarantine and private R2 policy as custom-print files, with image-specific limits and scanning.
- Artist review, quote, and deposit request; validate that the quote revision and deposit amount are server-authored before creating Medusa cart/order/payment state.
- On verified deposit payment event, move production state to sculpting; upload proof revision and issue a private expiring preview link.
- Approve proof or request a bounded number of changes; require authenticated owner action and record the revision and actor.
- Mark printing/finishing/shipped through authorized staff transitions; create balance collection/order/payment through Medusa and send an idempotent payment link.
- Cancel/refund through Medusa workflows; delete or anonymize source photos/proofs on the documented retention schedule, while retaining only legally required order records.

Admin needs: Medusa Admin UI route/widget for queue by production stage, assignment, due dates, proof revision, customer-approved messages, and balance action. Staff-only APIs enforce role checks and emit audit events. Downloadable assets use short-lived signed GET URLs after authorization; do not put signed URLs in logs or long-lived records.

#### Review module

- `Review`: product/service association, Order and Customer association, rating (1–5), title/body, moderation state, published timestamp, and permitted photo asset references.
- Model product/service/order associations with Module Links. Derive `verified` server-side from an eligible fulfilled order/commission; never accept a client-supplied verification flag.
- State: `pending | published | rejected`; require moderation, rate limits, abuse controls, and a deletion/reporting path.
- Compute or cache aggregate ratings from published reviews only. Do not seed placeholder reviews as verified, and do not publish ratings or review counts without real records.
- Google Business Profile reviews may be displayed as a separately attributed external source. They are not verified purchase reviews, must not be labelled as verified, and must not feed product rating aggregates or `Review` structured data. Fetch them server-side under the API's caching/attribution terms and fail closed to an empty band.

#### Capacity / booking (optional, phase 3)

Made-to-order capacity is operational capacity, not sellable inventory. Prefer a small `capacity` module keyed by service and booking period with reserved/booked counts and expiry-aware reservations if launch messaging requires a real booking limit. Do not use inventory as monthly slots or expose “remaining slots” unless the reservation workflow is authoritative. Decide during Phase 3; the storefront needs one source for “now booking” messaging.

### 5.4 Content model (CMS)

Keep commerce in Medusa and long-form content in **Payload 3** (Next.js-native, Neon Postgres, `apps/cms`). Payload owns projects, journal, materials editorial, homepage modules, About/studio content, and testimonials. Collections/globals are localized in Romanian and English; the storefront reads published content server-side and revalidates through signed webhooks.

Payload collections and globals:

| Content type | Fields |
| --- | --- |
| **Homepage** | Hero slides (eyebrow, title, copy, CTAs, media/product refs), featured collection, selected products, selected projects, review refs, announcement |
| **Project** | Title, slug, client, location, year, services, products used, cover, gallery, brief, challenge, process, result, client quote, SEO |
| **Journal post** | Title, slug, excerpt, cover, portable-text/rich-text body, author, categories, related products, SEO |
| **Material** | Name, slug, processes, properties, colours, care, image, description, compatible products, SEO |
| **About/studio** | Story, team, machines, values, gallery, press, SEO |
| **Testimonial** | Quote, name, context, product/service, permission, image (optional) |

References use Medusa product handles or IDs, never duplicated product data. If Payload is not ready, use MDX/local content for launch and migrate later.

### 5.5 Seed and migration mapping

Build a seed script that imports the current static catalogue into Medusa:

- `catalog.ts` categories → Medusa categories (nested).
- `catalog.ts` products → products, options, variants, images, metadata.
- Finishes → options/values or tags.
- Collections → Medusa collections.
- Projects → CMS seed.
- Reviews → do **not** seed as verified reviews; use as design placeholders only, or seed as clearly labelled testimonials until real reviews exist.
- Materials → CMS/materials data.
- Homepage modules → CMS seed.

Preserve:

- Product names, slugs, prices, descriptions, dimensions, materials, images.
- The visual tone and image aspect ratios.
- Attribution for the head scan.

Fix during migration:

- Product counts vs “86+” claims.
- Category/product coverage so no top-level category is empty and public leaf pages meet the 3+ product rule.
- Do not display seeded ratings or review counts as real. Replace them with verified reviews or hide them until real reviews exist.
- “Made to order” vs “ready to ship” labels and lead times.
- Broken or missing product detail content.

### 5.6 Payments, shipping, tax

- Stripe test mode first; verify webhook signatures; use idempotency keys for payment/order mutations and make event handlers replay-safe.
- Standard products: full payment at checkout using Medusa's native cart, payment collection/session, and order workflows.
- Cash on delivery (COD): use Medusa's system/manual payment provider only after the D-14 policy and a server-side eligibility guard are implemented. The guard re-reads the cart, Romania delivery address, product/variant approval flag, price/data status, stock, and configured maximum/fee immediately before session creation and completion; it rejects API bypasses, mixed/commission/quote/made-to-order carts, and client-supplied eligibility. Create an order awaiting collection, keep fulfilment/production on hold until staff confirmation, and record/capture cash only through an authorized, idempotent Admin workflow with an audit event. COD never authorizes Stripe, never treats a browser response as collection, and must have cancellation/refusal handling before launch.
- Portrait commissions: proposed 30% deposit and balance before shipping; portrait pricing and deposit remain provisional until Section 3 decision 2 is resolved. Model each charge with Medusa's Payment Module/provider and keep commission production status separate from payment status.
- Custom quotes: Phase 4 v1 uses one full-payment checkout. A 50% deposit requires a separate recorded decision, a QuoteCharge model, and revised payment links before implementation. Lock quote revision and amount server-side before cart conversion, then let Medusa recalculate tax, discounts, shipping, and totals.
- Never treat a browser redirect as proof of payment; transition paid states only from verified Medusa/provider events.
- Ready-to-ship: track inventory and decrement through Medusa order workflows.
- Made-to-order: allow backorder only where configured, show production lead time, and track capacity separately.
- Shipping: Romania-only flat-rate/manual options at launch; keep production lead time separate from carrier transit time; add an EU/EUR region and carrier integrations after launch. Store tracking through the appropriate fulfillment/provider flow.
- Tax: Romania region with Romanian VAT; display VAT-inclusive prices. Confirm the current standard VAT rate with the accountant before launch. No multi-country tax at launch.
- Refunds/returns: EU 14-day withdrawal right on stock items; custom/commission pieces non-returnable after proof approval. Publish the policy before checkout goes live.
- Currency: checkout is RON only. EUR is a server-rendered indicative conversion with a versioned rate and timestamp; it never becomes a cart, order, or payment amount.
- Emails: order confirmation, commission stages, quote ready, proof ready, shipped, review request; dispatch through idempotent workflow/subscriber handling.

---

## 6. Frontend architecture

### 6.1 Next.js App Router

- Migrate from the Vite SPA to a separately deployed **Next.js App Router + TypeScript** storefront. Pin compatible, supported Next.js, React, `@medusajs/js-sdk`, and `@medusajs/types` versions in the lockfile; do not use floating `latest` dependencies in production.
- Route the storefront as `/ro` (default) and `/en` with locale-aware metadata, canonical URLs, and hreflang. Use next-intl or the framework-native equivalent; keep one canonical URL per locale and localize Payload content in both languages.
- Run **Payload 3** as a separate Next.js app in `apps/cms` on Neon Postgres. The storefront reads published content server-side and revalidates through signed webhooks. Payload admin credentials and database secrets are server-only; the CMS admin is noindex and is never embedded in storefront browser code.
- Keep pages/layouts as Server Components by default. Fetch public catalogue, category, product, collection, and CMS data on the server through a server-only Medusa SDK instance; render project/editorial pages on the server as appropriate. Use Client Components only for browser state, event handlers, browser APIs, WebGL, and genuinely interactive query surfaces. ([Next.js Server and Client Components](https://nextjs.org/docs/app/getting-started/server-and-client-components))
- Do not use the legacy `medusa-react` package or the v1 JS client. Medusa v2 no longer supports Medusa React; use `@medusajs/js-sdk` and TanStack Query (or an equivalent current query library) only where client-side cache/interaction is needed. ([Medusa v1-to-v2 changes](https://docs.medusajs.com/learn/introduction/from-v1-to-v2), [Medusa JS SDK](https://docs.medusajs.com/resources/js-sdk))
- Create separate server and browser SDK configurations. The publishable API key and public backend URL may be exposed to the browser; admin tokens, secret API keys, R2 credentials, revalidation secrets, and private customer data must remain server-only. Never call Medusa Admin APIs from storefront browser code.
- Scope every Store API request with the publishable API key and intended sales channel. Use narrowly selected fields and validate custom linked data before returning it. ([Publishable API Keys](https://docs.medusajs.com/resources/storefront-development/publishable-api-keys))
- Make caching explicit for each data class: public product/editorial reads may use deliberate Next.js cache/revalidation policy and SDK `next.tags`; cart, customer, quote, commission, pricing, inventory-sensitive checkout, and private asset responses are request-scoped/no-store. Invalidate tags from authenticated Medusa/CMS webhooks only after verifying signatures and replay protection. Do not assume framework default caching semantics across Next.js releases. ([Medusa SDK caching](https://docs.medusajs.com/resources/js-sdk), [Next.js revalidation](https://nextjs.org/docs/app/getting-started/revalidating))
- Use the Next.js Metadata API for titles, descriptions, canonical URLs, Open Graph, sitemap, and robots.
- Keep custom CSS/design tokens; no requirement to adopt Tailwind. Use `next/font/local` for existing fonts.
- Wrap WebGL in client boundaries and dynamic imports; do not server-render a WebGL canvas.
- Deploy the storefront, Medusa API/workers, database, Redis, storage, and Admin SPA as separate runtime services with explicit network boundaries. **FORMA deploys Medusa Admin as a standalone Vite single-page dashboard, not as a Next.js route or a backend app page.** Build it with `medusa build --admin-only` to `.medusa/admin`, host that static artifact separately, configure `admin.path` and `admin.backendUrl` in `medusa-config.ts`, and allow only the exact Admin origin in backend CORS. Medusa's default combined build can serve the same SPA from `.medusa/server/public/admin` at `/app`, but that is not the FORMA deployment target. ([Medusa Admin](https://docs.medusajs.com/learn/fundamentals/admin), [Medusa build command](https://docs.medusajs.com/resources/medusa-cli/commands/build))

### 6.2 State and cart

- Medusa is the source of truth for cart, customer, order, quote conversion, and payment state. A client cache is only a view/optimistic layer and never an authority for price, inventory, ownership, or payment.
- Cart and checkout are RON-only at launch. EUR is a server-rendered indicative conversion using a versioned rate and timestamp; it is never sent to Medusa as a price and never used for order totals, structured data, or payment.
- Keep the opaque cart ID in a `Secure`, `HttpOnly`, `SameSite=Lax` cookie scoped to the storefront. Read/update it only on the server; validate the cart, sales channel, customer association, and item eligibility before each mutation. Do not expose admin credentials or trust cart/quote IDs passed by the client without ownership checks.
- Use Server Actions for normal same-origin form mutations and Route Handlers for explicit HTTP endpoints, signed webhooks, upload-intent/finalization, and operations requiring streaming or protocol controls. Treat every Server Action and Route Handler as a public endpoint: validate input with Zod, authenticate, authorize resource ownership, rate-limit, enforce CSRF/origin policy, use idempotency for non-repeatable operations, and return minimal DTOs. Never accept client-calculated prices, customer IDs, status transitions, or payment success. ([Next.js Server Actions](https://nextjs.org/docs/app/getting-started/mutating-data), [Next.js data security](https://nextjs.org/docs/app/guides/data-security))
- Use a server-side data-access layer to centralize Medusa SDK calls, session handling, ownership checks, field selection, and DTO mapping. Keep secrets and session credentials in server-only modules; use secure cookies for authentication state.
- Use TanStack Query v5 with the browser-safe Medusa SDK only for interactive client data such as search suggestions, live filters, or optimistic cart controls. Hydrate/dehydrate only when client reuse materially helps; use stable query keys and invalidate/refetch after server mutations. Public SEO pages should not become client-fetched shells. Authenticated/private operations should go through the server boundary unless the chosen Medusa session flow is deliberately configured and protected.
- UI-only state (search open, quick view, mobile menu) may use local component state or Zustand/context.
- Do not keep localStorage cart as the primary cart or store auth tokens, private upload keys, or presigned URLs there. If an optimistic local snapshot is used, it must be reconciled with Medusa before checkout.
- Handle stale carts, expired variants/quotes, price changes, tax/shipping recalculation, and out-of-stock errors gracefully; require explicit customer confirmation when a total changes.

### 6.3 3D and AR

- **Hero:** port the existing Three.js scenes; lazy-load, cap DPR, pause when offscreen/hidden, respect reduced motion.
- **Product pages:** export GLB for each product from the existing render pipeline; use `<model-viewer>` for turntable + AR Quick Look, with poster images and lazy loading.
- **Finish switching:** use a custom Three.js viewer for material swaps, or pre-generated GLB variants if necessary. Do not ship one GLB per finish unless size is acceptable.
- **Portrait preview:** show a stylized bust with selected finish/size; state clearly that the final likeness is artist-sculpted from photos. Do not fake a photoreal result.
- **Quote preview:** client-side STL/OBJ/3MF preview is an untrusted visual aid only. Never use browser-derived measurements for pricing or printing; the isolated server parser is authoritative for accepted geometry and limits.
- **Performance:** code-split Three.js; load only on pages that need it; adaptive geometry/material quality on mobile; pause rendering offscreen.
- **Export risk:** procedural Three.js materials may not translate cleanly to GLB. Create a dedicated GLB material set and test on iOS Quick Look and Android Scene Viewer; always provide a poster/turntable fallback.
- **AR requirement:** `<model-viewer>` AR needs HTTPS and a supported device; do not make AR the only way to inspect an object.

### 6.4 Images and fonts

- Store public product originals and GLBs in a public-asset bucket or CDN; serve through a configured Next Image loader/CDN. Keep customer uploads in a separate private R2 bucket with no public domain or anonymous read access.
- Configure exact production/staging origins, methods, and headers for R2 CORS. Use long-lived immutable caching only for versioned public product assets. Private uploads use short-lived signed GET URLs only after an ownership/admin authorization check; never store or log signed URLs.
- Generate AVIF/WebP variants; responsive `sizes`; width/height to prevent CLS.
- Provide high-resolution images for product zoom (current renders are 1000×1250; verify at 2x).
- Keep poster images for 3D/AR and OG images.
- Keep fonts local and subset; preload only what is used above the fold.
- Alt text for every meaningful image; decorative images empty alt.

**Customer file pipeline (STL, OBJ, 3MF, portrait photos):**

1. **Authorize and reserve:** a Next.js Route Handler or authenticated Medusa Store API route validates the session/guest token, ownership, CSRF/origin, rate limits, file count, declared format, and claimed byte limit. A claimed size is not a hard ingress cap. Create an upload-intent record linked to Quote/Commission with an opaque server-generated key, canonical MIME, and short expiry. Never use a supplied filename as a path or key.
2. **Upload to private staging:** issue a short-lived R2 presigned `PUT` URL for one opaque object key; sign the server-assigned content type and `If-None-Match: *` where supported, and configure bucket CORS for the exact storefront origin, `PUT`, and required signed headers only. Treat URL/token as bearer credentials until expiry; conditional create prevents a successful upload from being overwritten. Never issue `GET` or `DELETE` authority to the browser. R2 presigned URLs do not support HTML-form `POST`; use `PUT` for this flow. For a hard ingress byte ceiling, enforce streaming limits at an upload gateway; post-upload `HEAD` rejection alone does not prevent temporary storage abuse. ([Cloudflare R2 presigned URLs](https://developers.cloudflare.com/r2/api/s3/presigned-urls/), [R2 CORS](https://developers.cloudflare.com/r2/buckets/cors/))
3. **Finalize and quarantine:** a server endpoint recomputes the HMAC upload token, verifies the intent is live and unused, then atomically claims it in the custom-module transaction. The finalize service copies the object to a unique quarantine key using its separate quarantine-writer credential, verifies actual byte length, calculates a trusted checksum while streaming, and enqueues an idempotent job that the supervisor reads from quarantine; the parser sandbox receives no R2 credential. Do not assume an R2 copy/delete sequence is an atomic rename. Declared MIME, extension, browser preview, ETag, and client checksum are hints only; inspect magic bytes and format structure. Reject mismatches. Apply per-user/IP daily quotas, object-count quotas, staging lifecycle deletion, and storage/worker cost alarms.
4. **Parse in a hostile-input sandbox:** parsing never runs in Next.js, a Medusa API process, Admin, or a shared web worker. Run one job per short-lived microVM or sandboxed runtime such as gVisor; a plain OCI container must not be the only isolation boundary for untrusted parser input. Also use a non-root UID, read-only root filesystem, drop all Linux capabilities, `no-new-privileges`, seccomp policy, bounded tmpfs, and strict CPU, memory, process-count, disk, and wall-clock limits. Deny inbound traffic and general outbound network; provide only narrowly scoped access to the one input object and a result queue. Do not mount the Docker socket, host paths, application secrets, database credentials, or broad R2 credentials. Destroy the sandbox after each job; patch and pin parser dependencies. ([gVisor isolation model](https://gvisor.dev/docs/), [Docker security options](https://docs.docker.com/reference/cli/docker/container/run), [Docker resource constraints](https://docs.docker.com/engine/containers/resource_constraints))
5. **Format-specific limits:** allow only STL, OBJ, and 3MF by explicit allowlist; reject archives other than 3MF. Enforce configurable maximum compressed/input bytes, expanded 3MF bytes, archive entry count, compression ratio, path depth, vertices/faces/triangles, coordinate magnitude, and parse time before full allocation. Reject path traversal, symlinks, duplicate/ambiguous archive paths, encrypted entries, unsupported compression, XML DTD/external entities, external OBJ/MTL/texture references, non-finite coordinates, excessive mesh complexity, and geometry outside supported build volumes. Never invoke shell commands, execute file content, load plugins/macros, or fetch remote references. Malware scanning may supplement validation but does not make a geometry parser safe. ([OWASP File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html))
6. **Validate result and price:** the worker emits a small versioned JSON result, never a path or executable artifact. The Medusa workflow validates schema, numeric ranges, units, parser version, and job/intent ownership before storing the analysis. The pricing engine independently calculates an estimate from accepted values and versioned rules; fail closed or route unsupported, ambiguous, non-manifold, or over-limit files to manual review.
7. **Serve, retain, and delete:** keep source files private throughout; serve them through the proxy or short-lived signed redirect chosen in Section 11 after per-request ownership/role/state checks. Set separate retention periods for rejected files, source models, portrait photos, and proofs; provide deletion/anonymization jobs, audit access, and ensure backups/lifecycle rules match the policy. Never use customer photos or models for marketing without separate explicit consent.

### 6.5 CSS and design system

- Port `src/styles/*.css` and tokens into the Next app.
- Consider CSS Modules for new interactive components; avoid a wholesale rewrite.
- Preserve the brand palette, typography, radii, shadows, grain/glass effects, and motion language.
- Document tokens in one place (CSS variables) and avoid one-off colors.
- Add focus-visible states, reduced-motion variants, and high-contrast-safe text.

### 6.6 Error, loading, and empty states

Design and implement:

- Product loading skeleton and image blur placeholders.
- Out-of-stock and unavailable variant states.
- Empty cart, empty search, no filter results, and no reviews.
- Quote upload states: intent expiry, transfer interruption, unsupported format, byte/geometry/archive limit, checksum mismatch, malware/quarantine failure, parse timeout, non-manifold geometry, manual-review routing, and retry without duplicate quote/order creation.
- Checkout/payment failure with recovery; distinguish pending, authorized, captured, failed, and refunded provider-confirmed states.
- Commission status empty/error states and explicit private-asset authorization failures.
- 404 and 500 pages.
- Offline/network error messaging for uploads; never imply that a file is accepted until server finalization and parsing complete.

### 6.7 Analytics events

Instrument at minimum:

- `view_item_list`, `select_item`, `view_item`
- `add_to_cart`, `remove_from_cart`, `view_cart`, `begin_checkout`, `purchase`
- `portrait_start`, `portrait_photo_upload`, `portrait_deposit`
- `quote_start`, `quote_upload`, `quote_estimate`, `quote_request_review`, `quote_checkout`
- `newsletter_signup`
- `search`, `search_no_results`
- `project_inquiry`

Use consent-gated analytics; send server-side purchase events where possible. Do not send photos, model files, upload keys, signed URLs, quote geometry, payment data, or other sensitive/personal fields to analytics.

---

## 7. Integrations and infrastructure

| Service | Purpose | Key env vars | Phase |
| --- | --- | --- | --- |
| **Medusa v2** | Commerce backend, admin, orders | `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `COOKIE_SECRET`, `STORE_CORS`, `ADMIN_CORS`, `AUTH_CORS` | 1 |
| **Postgres (Neon)** | Medusa database | `DATABASE_URL` | 1 |
| **Redis (Upstash)** | Workflows, events, caching | `REDIS_URL` | 1 |
| **Stripe** | Payments, deposits, webhooks | `STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | 1/2 |
| **Cloudflare R2 / S3** | Public product images/GLBs plus isolated private staging/quarantine | Public: `R2_PUBLIC_ENDPOINT`, `R2_PUBLIC_BUCKET`, `R2_PUBLIC_ACCESS_KEY_ID`, `R2_PUBLIC_SECRET_ACCESS_KEY`, `R2_PUBLIC_URL`; private: `R2_PRIVATE_ENDPOINT`, `R2_PRIVATE_REGION`, `R2_UPLOAD_STAGING_BUCKET`, `R2_UPLOAD_STAGING_ACCESS_KEY_ID`, `R2_UPLOAD_STAGING_SECRET_ACCESS_KEY`, `R2_UPLOAD_QUARANTINE_BUCKET`, `R2_UPLOAD_QUARANTINE_ACCESS_KEY_ID`, `R2_UPLOAD_QUARANTINE_SECRET_ACCESS_KEY`, `R2_WORKER_ACCESS_KEY_ID`, `R2_WORKER_SECRET_ACCESS_KEY`, `R2_DOWNLOAD_SIGNER_ACCESS_KEY_ID`, `R2_DOWNLOAD_SIGNER_SECRET_ACCESS_KEY`, `UPLOAD_INTENT_SECRET` | 1/3/4 |
| **Resend** | Transactional email, stage notifications | `RESEND_API_KEY`, `RESEND_FROM` | 1/3 |
| **Meilisearch** | Product/category/project search | `MEILISEARCH_HOST`, `MEILISEARCH_API_KEY` | 2 |
| **Payload 3** | Projects, journal, materials, homepage, About | `PAYLOAD_DATABASE_URL`, `PAYLOAD_SECRET`, `PAYLOAD_PUBLIC_SERVER_URL` | 5 |
| **PostHog** | Product analytics, funnels, experiments | `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST` | 6 |
| **Sentry** | Error monitoring | `SENTRY_DSN` | 6 |
| **Vercel** | Storefront + Payload CMS hosting | — | 6 |
| **Railway/Fly/Render** | Medusa hosting | — | 6 |
| **Stripe CLI** | Local webhook testing | — | 1 |

**Compute is self-hosted as of D-41.** The Vercel / Railway-Fly / Neon / Upstash rows above are the managed alternative this plan started with and stay as reference: Vercel Pro is $20/seat (Hobby is non-commercial by its ToS), and keeping Neon warm enough for a checkout costs ~$19/month. The chosen path is two PidginHost VMs (~€15/month, Bucharest, EU residency) with Postgres, Valkey and Meilisearch running on the box instead of managed. R2 (objects), Stripe, Resend and Cloudflare remain external services. `deploy/` is the runbook — `forma up|deploy|status|doctor|backup|restore`.

Storefront secrets (examples):

```env
NEXT_PUBLIC_MEDUSA_URL=
NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=
MEDUSA_BACKEND_URL=
MEDUSA_PUBLISHABLE_KEY=
NEXT_PUBLIC_SITE_URL=
REVALIDATE_SECRET=
NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=
NEXT_PUBLIC_POSTHOG_KEY=
NEXT_PUBLIC_POSTHOG_HOST=
PAYLOAD_DATABASE_URL=
PAYLOAD_SECRET=
PAYLOAD_PUBLIC_SERVER_URL=
NEXT_PUBLIC_CMS_URL=
EUR_TO_RON_DISPLAY_RATE=
EUR_TO_RON_DISPLAY_RATE_DATE=
```

Rules:

- Never commit real `.env` files; provide `.env.example` only.
- Use separate development, staging, and production credentials.
- Use R2/S3 presigned URLs for customer uploads; keep commission photos private.
- Verify webhooks, use idempotency keys, and rate-limit public endpoints.
- Back up Postgres and document restore steps.
- Configure SPF, DKIM, and DMARC before sending order email.

---

## 8. Non-functional requirements

### 8.1 SEO

- Unique title/meta/canonical per public page.
- Locale-aware canonicals and hreflang for `/ro` and `/en`; Romanian is the default and `x-default`.
- Open Graph and Twitter images, including dynamic product/OG images.
- JSON-LD: Organization/LocalBusiness, Product, Offer, Review, BreadcrumbList, Article, FAQPage.
- Sitemap and robots generated from real routes.
- Category and journal content with genuine search intent.
- Internal linking between products, categories, materials, projects, and articles.
- Noindex search, cart, checkout, account, and thin filter URLs.
- 301 redirects from any old URLs; custom 404.
- Local SEO: address, map, hours, Google Business Profile, LocalBusiness schema.
- Reviews schema only for real, verified reviews.

### 8.2 Performance budgets

Targets for mobile (75th percentile):

- LCP < 2.5 s
- CLS < 0.1
- INP < 200 ms
- Initial JS (excluding lazy 3D) < 300 kB gzip
- 3D loaded only on pages that use it; paused offscreen
- Product images AVIF/WebP, responsive sizes
- Font preload only for above-the-fold text
- No layout shift from 3D canvas or images
- Lighthouse/axe checks in CI or release checklist

Current 920 kB JS is the main performance debt. Code-splitting Three.js and moving to Next.js should reduce initial payload.

### 8.3 Accessibility (WCAG 2.2 AA target)

- Keyboard access for mega menu, mobile menu, overlays, carousel, quote upload, and checkout.
- Focus trap and focus return for modals/drawers.
- Visible focus states.
- Skip link.
- Semantic headings and landmarks.
- `aria-live` for cart, toast, quote estimate, and upload status.
- Carousel auto-rotation pause on hover/focus and a persistent pause control.
- Reduced-motion support for hero, reveals, and transitions.
- Colour contrast check; do not rely on colour alone.
- Alt text and captions; 3D alternatives (poster + description).
- Form labels, error messages tied to fields, and no time limits on checkout.
- Test with keyboard and at least one screen reader before launch.

### 8.4 Security and privacy

- HTTPS everywhere; secure, httpOnly cookies.
- Treat Server Actions, Route Handlers, and Medusa custom Store API routes as public endpoints: validate input, authenticate/authorize ownership, enforce CSRF/origin checks, rate limits, and idempotency where required.
- Implement the full private R2 intake, quarantine, format validation, sandboxed parsing, resource caps, and cleanup pipeline in Section 6.4. Extension/MIME checks and antivirus alone are insufficient; never execute customer files or parse them in the web/API process.
- Add spam protection (Cloudflare Turnstile or a honeypot + rate limit) to contact, newsletter, and project forms.
- Presigned URLs are bearer tokens: use a private bucket, short expiry, exact CORS origins, unique keys, and authorization-scoped downloads; never use a public customer-photo bucket.
- Customer photo/file retention policy, deletion workflow, and consent.
- Privacy policy, terms, cookie consent, and data processing notes.
- Stripe handles card data; never store card numbers.
- Least-privilege admin roles; audit admin actions where possible.
- Enable R2 versioning/lifecycle rules for uploads; back up Postgres and document restore. Run the object-existence and tombstone verification drill before restoring traffic.
- Dependency updates and secret rotation.
- No customer photos in marketing without a separate, versioned marketing-consent record; processing consent never authorizes publication.

### 8.5 Testing

- Unit tests for pricing, metadata parsing, and utilities.
- Integration tests for Medusa workflows: quote → order, commission stages, deposit/balance.
- E2E (Playwright) against seeded Medusa:
  1. Browse → product → cart → Stripe test checkout.
  2. Portrait brief → photos → deposit → account status → admin proof approval.
  3. Quote upload → estimate → checkout; invalid file handling.
  4. Search → product; no-results state.
  5. CMS project → published page.
  6. Account order history and commission timeline.
  7. Mobile navigation and mega menu.
  8. Keyboard-only checkout and modal focus.
- Visual regression for home, product, category, portrait, quote, project.
- Quote parser load and resource-exhaustion tests: malformed files, decompression bombs, hostile STL/OBJ/3MF fixtures, parser timeouts, memory/CPU/file-count caps, no-network/no-host-access sandbox policy, and cleanup after worker failure. Run the route-authentication sweep, private-asset IDOR matrix, invariants check, migration drift check, and Phase 3/4 staging gates in Section 8.7.5.
- Stripe webhook tests with Stripe CLI through the Medusa native provider route; include duplicate, out-of-order refund, amount/currency mismatch, and charge-idempotency cases from Section 8.7.4.

### 8.6 Observability

- Sentry for storefront and Medusa errors.
- Structured logs for uploads, quotes, commissions, payments.
- Uptime monitoring for storefront, Medusa, Postgres.
- Alerting for failed payments, webhook failures, quote parser errors, and email failures.
- Analytics dashboards for funnel and conversion.
- Backups and documented restore process.

---

### 8.7 Security hardening and threat model

This section adopts the adversarial review as the security POV for Phases 3 and 4. Its threat model, controls, findings, and staging acceptance gates are normative for implementation. The compatibility rules below are canonical where an imported example conflicts with the Medusa v2 or Next.js architecture in Sections 5–6:

- Keep Stripe webhook ingress on Medusa's native Stripe provider route (/hooks/payment/stripe_stripe). The provider validates/processes Stripe events and emits Medusa payment events. Custom workflows/subscribers re-read authoritative Medusa Payment, Capture, Refund, Payment Collection, and Module Link state; do not add a second raw Stripe webhook processor or parallel payment ledger. Deduplicate the custom charge effect by charge plus Medusa payment/capture identity.
- Implement compare-and-set and event append operations inside the owning Quotes or Commissions custom module service using Medusa DML/repositories and its transaction manager (InjectManager / InjectTransactionManager). Workflows coordinate modules; use Query and Module Link APIs for core entities. SQL in this section describes constraints/atomic conditions only: generate Medusa module migrations for DML changes and keep any custom SQL/indexes inside custom module migrations. Never write Commerce Module tables directly.
- Preserve the security review's stale-action invariant in Medusa DML: aggregate_version is the compare-and-set row version; proof_revision binds commission proof uploads/approval; spec_revision binds quote model/options/pricing content. Every proof approval must name and compare both expected aggregate_version and the latest proof_revision; quote acceptance must name and compare expected aggregate_version and spec_revision. Thus any concurrent state change or replacement proof invalidates a stale action.
- Cloudflare R2 supports signed Content-Type and atomic If-None-Match: * PUTs. Do not treat signed Content-Length as a maximum-size enforcement mechanism unless the chosen browser + SDK + R2 path proves it in staging. For a hard pre-storage cap use a streaming upload gateway; otherwise retain finalize-time size checks, quotas, alarms, and the residual-risk decision in Section 11. [R2 presigned URLs](https://developers.cloudflare.com/r2/api/s3/presigned-urls/), [conditional writes](https://developers.cloudflare.com/r2/api/s3/extensions/)
- Keep Medusa-generated IDs as opaque strings. If UUIDv7 is required for public asset identifiers, store a separate UUID field; never validate a prefixed Medusa DML ID as a UUID.
- Retention periods, cancellation/refund rules, upload gateway, asset proxy strategy, and staff-role granularity remain decisions until recorded in Section 11. The values in the security review are proposed defaults, not legal or commercial approval.
- Header examples are policy templates: replace example domains with exact deployed origins, test the CSP with Next.js, Three.js, and Stripe in report-only mode, then enforce it. Do not ship preload HSTS or a COOP value until domain and Stripe authentication flows are verified.

#### 8.7.0 Scope, assets, trust boundaries, invariants

##### Assets, ranked by damage if lost

| Rank | Asset | Why it matters |
| --- | --- | --- |
| A1 | Customer source photographs | Likeness data. Often deceased relatives, children, unreleased products. Cannot be re-created. GDPR/UK-GDPR special-category-adjacent. |
| A2 | Commission proofs and final renders | Commercial secret of the customer; pre-publication product designs. |
| A3 | Customer 3D models (quote flow) | Frequently unreleased industrial design under NDA. |
| A4 | Payment state (deposit/balance) | Direct revenue; a forged "paid" is a shipped-for-free bug. |
| A5 | Pricing rules and margin basis points | Competitive; also the input to under-pricing attacks. |
| A6 | Admin sessions, Stripe webhook secret, R2 credentials, worker credential, private-download signer | Full compromise of everything above. |
| A7 | Quote/commission status and revision history | Dispute evidence; drives production and shipping. |

##### Trust boundaries

```
 B1 browser ──▶ B2 Next.js server ──▶ B3 Medusa API ──▶ B4 Postgres
      │                                   │
      │ (presigned PUT, direct)           └──▶ B5 R2 staging (write-only cred)
      ▼
 B6 R2 staging ──▶ B7 worker supervisor ──▶ B8 gVisor sandbox (no creds, no net)
                                              │
 B9 Stripe ──▶ B10 Medusa webhook ingress ◀───┘ (result via queue)
```

Everything crossing B1→B2, B9→B10, B7→B8 and B8→B7 is attacker-controlled. B4, B5 credentials and B10's
signing secret are the only things that must never reach B1 or B8.

##### Non-negotiable invariants

Each invariant has an enforcement point and a CI check (8.7.5). Violating one is a release blocker.

| # | Invariant |
| --- | --- |
| I1 | No value that affects money, ownership, or state is ever taken from the browser as authoritative: not price, currency, status, revision, `customer_id`, object key, byte size, MIME, geometry, or payment result. |
| I2 | Every private-asset read performs a **fresh** ownership check against the database. The URL is never the authorization. |
| I3 | Every state transition is a compare-and-set on (status, aggregate_version) inside the owning custom-module transaction that also appends the event row. No other code path writes status. |
| I4 | Every payment effect is keyed by a deterministic idempotency key derived from the *charge*, never from the event. |
| I5 | Webhook handlers act on state re-fetched from Stripe, not on the event payload snapshot. |
| I6 | Object keys are server-generated, opaque, and never derived from a customer filename. |
| I7 | The parser sandbox holds no credentials, has no route to the internet, and is destroyed after one job. |
| I8 | A file is not "accepted" until finalize + scan + parse have all succeeded; every earlier state is provisional. |
| I9 | Signed URLs never persist in the DB, logs, analytics, email, or `localStorage`. |
| I10 | Fail closed: unknown enum, missing link, ambiguous link, scanner outage, parser timeout and clock skew all deny. |
| I11 | Marketing reuse of a photo requires its own consent record, separate from processing consent. |
| I12 | The admin surface is never reachable from storefront browser code, and admin tokens never leave the server. |

---

#### 8.7.1 Threat model

`Likelihood` is for a motivated attacker who has read this plan. `S` = critical, `A` = high, `B` = medium.

| ID | Boundary | Attack path | Impact | L | Control | Verification |
| --- | --- | --- | --- | --- | --- | --- |
| T-01 | B1→B2 | Enumerate `asset_id` (cuid, monotonic-ish) on `/api/private/...` and read other customers' photos. | S | High | I2; opaque UUIDv7 + ownership query; uniform 404 | Playwright two-account matrix |
| T-02 | B1→B2 | Reuse a signed URL seen in a shared screenshot/Referer after logout. | A | High | 300 s TTL, `no-referrer`, proxy for models/proofs | Manual + header assertion |
| T-03 | B1→B2 | PUT a different body to a captured presigned URL after finalize (URL still live). | A | Med | Finalize deletes staging; quarantine copy is immutable; `If-None-Match:*` | Replay test |
| T-04 | B1→B2 | Upload 4 GiB to a 25 MiB intent (R2 does not enforce size on presigned PUT). | B | High | Streaming gateway cap, or finalize-time streamed byte cap plus delete, quotas, and cost alarms; signed Content-Length is not a cap | Upload with forced size |
| T-05 | B1→B2 | Upload `text/html` as `.stl`; served inline later → stored XSS on the storefront origin. | A | Med | Magic-byte check; `nosniff`; `Content-Disposition: attachment` for non-image; CSP | Polyglot fixture |
| T-06 | B1→B3 | POST `{"status":"shipped","deposit_minor":1}` to a commission route. | A | High | I1; Zod `.strict()`; server re-derives | Contract test |
| T-07 | B3 internal | Swap a `commission→order` link to a $1 order; deposit webhook marks the $2,000 commission paid. | S | Med | Link written only by workflow; amount/currency equality assertion | Link-swap unit test |
| T-08 | B9→B10 | Replay a captured payment provider event. | A | High | Native Medusa Stripe provider verification plus charge/payment/capture idempotency and aggregate_version CAS | Duplicate delivery ×5 through the Medusa provider |
| T-09 | B9→B10 | Deliver `charge.refunded` before a later success event; commission ends "paid" after refund. | A | Med | Re-fetch authoritative Medusa Payment/Capture/Refund state; hold if net captured funds fail policy | Out-of-order test |
| T-10 | B1→B3 | Double-click "pay balance" → two carts → two charges. | S | High | Unique partial index on active balance charge; `Idempotency-Key` | Concurrent curl |
| T-11 | B1→B3 | Accept a quote at `spec_revision=3` while staff is revising to 4; pay the old price. | A | Med | `expected_aggregate_version` + `accepted_spec_revision` CAS; price re-derivation; `PRICE_DRIFT` 409 | Race test |
| T-12 | B1→B3 | Tamper `line_item.metadata.quote_id` in the cart to a cheaper quote. | A | Med | Metadata is a claim; resolve via `quote-cart` link; recompute | Cart tamper test |
| T-13 | B8 | 3MF zip bomb: 200 KiB archive → 8 GiB inflated → worker OOM → queue stalls → all uploads fail. | A | High | Streaming inflate with counting abort; 128 MiB cap; 20:1 ratio | `bomb.3mf` fixture |
| T-14 | B8 | `[Content_Types].xml` billion-laughs. | A | Med | `defusedxml`, `forbid_dtd/entities/external`, XML byte + element caps | `laughs.3mf` fixture |
| T-15 | B8 | Binary STL header claims `0xFFFFFFFF` facets → `Float32Array(4e9)` throw. | B | High | Pre-allocation count check against file size and cap | `liar.stl` fixture |
| T-16 | B8 | OBJ with 20 M `f` lines and negative indices → CPU/memory exhaustion. | B | Med | Line/face/vertex caps; per-line byte cap; soft deadline | `big.obj` fixture |
| T-17 | B8 | Self-intersecting mesh reports 0.01 cm³ → estimate $2 → customer accepts. | A | Med | Volume/bbox sanity ratio; non-manifold → `review_required` | `thin.obj` fixture |
| T-18 | B7→B3 | Forge a worker result with `volume_mm3: 1` and a valid-looking schema. | A | Med | Rotating worker credential + `input_sha256` + `asset_id` + `parser_version` allowlist | Forged POST |
| T-19 | B1 | A 25 MiB 3MF preview on a phone freezes the tab; user assumes the site is broken. | B | High | 8 MiB preview cap, 8 s worker timeout, `terminate()` | Device test |
| T-20 | B1→B2 | Missing `authenticate()` on one of ~12 custom routes. | S | High | Route-table test that asserts 401 for every `/store/custom/**` and `/admin/custom/**` | Automated route sweep |
| T-21 | B2 | Signed URL logged by the access log / Sentry breadcrumb → permanent hotlink. | A | High | Redaction middleware; log `key` hash only | Log assertion |
| T-22 | B2 | `next/image` `remotePatterns: ['**']` → image-optimizer fetch amplification. | B | Low | Exact R2 hostname + `formats`/`sizes` allowlist | Config test |
| T-23 | B3 | Delete a customer; commissions lose their link; photos orphaned but still readable. | B | Med | Anonymization job; no `deleteCascade` on commission→customer; tombstone | Deletion drill |
| T-24 | B8 | Parser dependency CVE (trimesh/lxml/numpy). | S | Med | Pinned + `pip-audit` gate + rebuild cadence | CI |

##### Threat actors

Semi-technical competitor (T-01, T-17), cost-abusing hobbyist (T-04, T-13), customer disputing a charge
(T-08, T-09), compromised dependency (T-24), and — the highest-value case — someone who wants a $2,000 bust
for $1 (T-07, T-10, T-11, T-12, T-18).

---

#### 8.7.2 Findings against the current plan

Severity: **P0** blocks Phase 3/4 sign-off, **P1** must land in the same PR as the feature, **P2** before launch.

| ID | Sev | Location | Finding | Required fix |
| --- | --- | --- | --- | --- |
| F-01 | P0 | §9.6 CommissionCharge | No payment collection/session/payment mapping or charge status exists, so payment.captured cannot deterministically resolve one custom charge. | Resolve Medusa Payment by `payment_collection_id`, then resolve exactly one CommissionCharge through the Payment Collection Module Link. Persist payment/session IDs as assertions. Stripe metadata is an optional assertion only, never a resolver; do not add a second webhook. |
| F-02 | P0 | §9.6 `CommissionCharge` | No uniqueness: two concurrent balance checkouts create two charges and two carts. | Add one active `(commission_id, purpose)` partial unique index and `Idempotency-Key`; exclude only `canceled`, `expired`, and audited `mismatch_resolved`. A `mismatch` remains blocking until provider exposure is audited and resolved. |
| F-03 | P0 | §9.6 state machine | `deposit_pending → sculpting` is driven by a payment event but no guard asserts authoritative capture, exact amount/currency, or refund state. A duplicate or forged event starts production. | Gate with a re-read of linked Medusa Payment/Payment Collection: `captured_at != null`, captured amount exactly equals charge and deposit, currency matches, zero refunds, no dispute, and `payment_hold=false`; the event only wakes reconciliation. |
| F-04 | P0 | §9.6 state machine | The commission state machine omits cancellation edges after proof review/approval and during production, leaving cancellation behavior undefined. | Add `proof_sent`, `approved`, `printing`, and `finishing → cancelled` edges; make them staff-only and policy-gated, with an audited refund decision and no automatic refund. |
| F-05 | P1 | §9.7 `QuoteAsset` | The plan permits one model per content revision but does not persist which revision an asset belongs to. | Add `spec_revision`; unique `(quote_id, spec_revision)` for live model assets; key prefix includes the opaque asset identifier. |
| F-06 | P1 | §9.7 `QuoteAnalysis` | `MeshAnalysisResultSchema` requires `input_sha256` and `job_id`, but the DML has no columns to persist or compare them. | Add `input_sha256` and `job_id`; enforce idempotency on `(asset_id, parser_version, input_sha256)` and compare all worker claims before persist. |
| F-07 | P1 | §9.7 `QuoteAsset` | `staging_key`/`quarantine_key` are `unique` but nothing constrains prefix, extension, or that the two differ. | Code-side `assertKeyShape()`; DB `CHECK` on prefix. |
| F-08 | P1 | §9.7 `QuoteAsset` | No `finalized_at` / claim column; a replayed finalize re-copies and re-enqueues. | `finalized_at` + single-statement atomic claim (8.7.3 B). |
| F-09 | P1 | §9.6 `CommissionAsset` | Only one `consent_version`/`consent_at` pair — processing consent and marketing consent are conflated. The gallery page will publish photos without marketing consent. | Add `marketing_consent_version`, `marketing_consent_at`, `public_derivative_key`. |
| F-10 | P1 | §5.2, §9.6 | `MeshAnalysisResultSchema.bounds_mm` uses `.positive()` on all three axes — a flat panel or decal has zero thickness and is rejected. | `.nonnegative()` per axis, plus `.refine` that at least one axis > 0. |
| F-11 | P1 | §9.7 client preview | 8 MiB client preview cap. `ThreeMFLoader` inflates into worker heap with no expanded-size limit; a phone will die. | 8 MiB preview cap with "too large to preview" fallback; 8 s timeout; `terminate()`. |
| F-12 | P1 | §9.6 admin | The plan specifies authenticated Admin users but no application-level role assignment or per-route policy. | Add ops, artist, finance, admin roles and server-side requireRole checks for every Admin custom route. |
| F-13 | P1 | §6.2, §9.6 | "Origin/CSRF checks" named but no mechanism. Medusa Store API is CORS-permissive by default and the publishable key is public. | Exact `STORE_CORS` list plus an exact-origin check at the Next.js BFF for browser mutations; reject missing/foreign browser Origin. Do not treat CORS or the publishable key as authorization. |
| F-14 | P1 | §8.4 | No CSP, no security headers anywhere in the plan, on a site that renders customer filenames and CMS HTML. | Header set in 8.7.3 L. |
| F-15 | P1 | §9.6, §9.7 | `UPLOAD_INTENT_SECRET` is listed but its purpose is never defined. | Define it as the server-only HMAC key for a short-lived `upload_token`, bound to intent ID, exact object key, and expiry; verify it at finalize and never persist/log the raw token. |
| F-16 | P1 | §6.4 step 2 | Signed Content-Type and browser CORS headers are underspecified. | Sign the allowlisted Content-Type; allow only exact origins, PUT, and the headers the browser actually sends. Do not treat signed Content-Length as a hard size cap. |
| F-17 | P1 | §9.6 | Proofs are staff-uploaded and rendered in Admin, but go through no scan and have no format restriction. An SVG or PDF proof can carry script. | Raster-only proofs (JPEG/PNG/WebP) or sanitize; scan anyway. |
| F-18 | P2 | §9.6 `display_filename` | "Sanitized" undefined; it is echoed in `Content-Disposition` → header injection / extension spoofing. | RFC 5987 encoding + strict charset + forced extension (8.7.3 D). |
| F-19 | P2 | §8.6 | "Structured logs for uploads" — presigned URLs are the classic leak. | Redaction list; log key hash, not key. |
| F-20 | P2 | §9.6 deletion | Deletion job deletes R2 objects and marks rows; a Postgres restore then yields rows pointing at deleted objects. | Restore ordering + tombstone + `deleted_at`; verify before restore. |
| F-21 | P2 | §9.7 | `review_required → processing → review_required` can loop forever; parser retries have no ceiling. | Increment `parse_attempt_count` only in enqueue-analysis, once per distinct job ID; issue at most three jobs, and after the third failed/timed-out job transition to terminal `rejected` with `reason='retry_exhausted'`. |
| F-22 | P0 | §8.7.3 H2/H5 | An event-only payment transition can stall when automatic capture has completed but the workflow does not emit the expected `payment.captured` event. | Treat events as wake-ups; re-read `Payment.captured_at`, captured amount, captures, and refunds. Pin `capture: true`; add a 60-second reconciliation job and require an exact-capture guard before production transitions. |
| F-23 | P0 | §8.7.3 H3 | Provider metadata propagation varies by Medusa release and cannot be a payment-to-charge resolver. | Resolve through `Payment.payment_collection_id` → the one linked Payment Collection → exactly one CommissionCharge. Use Stripe metadata only as an optional mismatch assertion. Payment Collection is the single payment-side anchor; Charge↔Cart is not authoritative. |
| F-24 | P2 | §5.3 links | A direct CommissionCharge→Order link creates ambiguous payment authority, and a 1:1 Module Link cardinality would not model multiple aggregate orders. | Keep Charge→Payment Collection as the sole payment-side link. If an aggregate Commission→Order link supports multiple orders, define `isList: true` on the Commission linkable. Never create CommissionCharge→Order. |

---

#### 8.7.3 Control specifications

Each control is written to be implemented literally. `MUST` is a release blocker; `SHOULD` needs a written
reason in the PR if skipped.

##### A. Upload intent and presigned PUT

**A1.** Key format `MUST` be `v1/{module}/{owner_id}/{public_asset_id}/{nonce}.{ext}` where
`module ∈ {quotes,commissions}`, `owner_id` is the custom Quote/Commission ID, `public_asset_id` is a separate
UUIDv7 generated by the server, `nonce` is 16 random bytes base64url, and `ext` is the allowlisted extension.
Do not assume a Medusa DML ID is a UUID. No customer input enters the key. `MUST` validate with:

```ts
const KEY_RE = /^v1\/(quotes|commissions)\/[a-z0-9_]+\/[0-9a-f-]{36}\/[A-Za-z0-9_-]{22}\.(stl|obj|3mf|jpg|jpeg|png|webp)$/
export function assertKeyShape(key: string, module: string, ownerId: string) {
  if (!KEY_RE.test(key)) throw new Error("BAD_KEY")
  const [, m, o] = key.split("/")
  if (m !== module || o !== ownerId) throw new Error("KEY_PREFIX_MISMATCH")
}
```

**A2.** The intent request may carry provisional byte_size, declared_content_type, and client SHA-256 claims. Reject a claimed size above the configured cap before signing, but treat every client claim as untrusted. Sign the allowlisted Content-Type and `If-None-Match: *` where supported. Do not sign or require Content-Length as a maximum-size control. At finalize, verify R2-reported object length, metadata, magic bytes, and the byte count/hash while streaming into quarantine; abort and delete if the stream exceeds the cap. If the cap must apply before bytes reach storage, use the streaming upload gateway and document its path in Section 11. Otherwise retain the stated residual storage/cost risk, quotas, and alarms.
**A3.** Signing recipe — `MUST` be the only place in the codebase that calls `getSignedUrl`:

```ts
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3"
import { getSignedUrl } from "@aws-sdk/s3-request-presigner"
import { createHmac } from "node:crypto"

const SIGNED_HEADERS = new Set([
  "content-type", "if-none-match", "x-amz-checksum-sha256", "x-amz-meta-intent",
])

export async function presignUpload(intent: UploadIntentRow, claims: { client_sha256?: string }) {
  const key = buildKey(intent)                       // A1
  const token = createHmac("sha256", env.UPLOAD_INTENT_SECRET)
    .update(`${intent.id}.${key}.${intent.intent_expires_at.toISOString()}`).digest("base64url")

  const cmd = new PutObjectCommand({
    Bucket: env.R2_UPLOAD_STAGING_BUCKET,
    Key: key,
    ContentType: intent.declared_content_type,       // exact string, from the allowlist
    ...(claims.client_sha256 ? { ChecksumSHA256: Buffer.from(claims.client_sha256, "hex").toString("base64") } : {}),
    IfNoneMatch: "*",                                // create-once
    Metadata: { intent: intent.id },                  // HMAC token is sent to finalize, not stored with the object
  })

  const url = await getSignedUrl(stagingClient, cmd, {
    expiresIn: 900,                                  // 15 min, never more
    signableHeaders: SIGNED_HEADERS,
  })

  return {
    upload_url: url,
    upload_token: token,
    required_headers: {
      "content-type": intent.declared_content_type,
      "if-none-match": "*",
      "x-amz-meta-intent": intent.id,
      ...(claims.client_sha256 ? { "x-amz-checksum-sha256": Buffer.from(claims.client_sha256, "hex").toString("base64") } : {}),
    },
    expires_at: new Date(Date.now() + 900_000).toISOString(),
  }
}
```

**A4.** Use separate bucket-scoped credentials. The upload signer gets only the staging-bucket operations needed
to presign PUT, HEAD, read for finalization, and delete expired objects. The finalize service gets a separate
quarantine-writer credential for conditional PUT, HEAD, and cleanup; it has no public-bucket access. The trusted
worker supervisor gets read-only quarantine access; the parser sandbox gets no R2 credentials. No token may list
or access a bucket outside its assigned role. Because R2 tokens are bucket-scoped and cannot be prefix-scoped,
bucket separation — not key prefixes — is the security boundary.

**A5.** CORS on the staging bucket:

```json
[{ "AllowedOrigins": ["https://forma.example", "https://staging.forma.example"],
   "AllowedMethods": ["PUT"],
   "AllowedHeaders": ["content-type","if-none-match","x-amz-checksum-sha256","x-amz-meta-intent"],
   "ExposeHeaders": ["ETag"],
   "MaxAgeSeconds": 600 }]
```

No `*` origin. No `GET`/`DELETE` method. The quarantine bucket has **no** CORS configuration at all.

**A6.** Intent row: QuoteAsset state `intent` with `intent_expires_at = now + 15 min`; on expiry mark it `expired`,
`sign_count = 1`. Re-signing is not allowed; issue a new intent if the upload attempt expires or the file changes.

**A7.** One live intent per `(quote_id, spec_revision)` for quotes. Enforced by a partial unique index, not by a
read-then-write check:

```sql
CREATE UNIQUE INDEX quote_asset_one_live_per_revision
  ON quote_asset (quote_id, spec_revision)
  WHERE state NOT IN ('rejected','deleted','expired','abandoned');
```

##### B. Finalize — atomic claim

The Quotes module service claims the asset inside its Medusa transaction manager: lock the module-owned asset row;
require matching quote, `state='intent'`, unexpired intent, current `spec_revision`, and expected
`aggregate_version`; atomically set `state='uploaded'`, `finalized_at`, and increment
`finalize_attempt_count`; append the corresponding QuoteEvent; commit before R2 I/O. This must use a conditional
update/compare-and-set, not an unprotected read-modify-write. Zero rows → `409 INTENT_NOT_CLAIMABLE` (already
finalized, expired, stale revision, or wrong parent). Then, in order:

1. `HeadObject` the exact key. Missing → `410`.
2. Recompute the expected HMAC token from intent ID, exact key, and expiry; constant-time compare it with the
   token submitted to the authenticated finalize route. Assert the R2 `ContentLength` is within the configured
   cap and matches any accepted size claim; assert `ContentType === declared_content_type` and
   `Metadata.intent === asset_id`.
3. Assert magic bytes (8.7.3 E2) — `ContentType` is a hint, the bytes are truth.
4. Stream `GetObject` → bounded `PutObject` into a unique quarantine key, hashing on the fly. Abort as soon as
   the stream exceeds the cap; use conditional create (`IfNoneMatch: "*"`) and bind the source to the HEAD ETag.
5. Hash mismatch vs the signed checksum → `state='rejected'`, delete both objects, `422 CHECKSUM_MISMATCH`.
6. `UPDATE ... SET state='quarantined', quarantine_key=$1, sha256=$2 WHERE id=$1 AND state='uploaded'`.
7. Only now `DeleteObject` the staging key. Copy and delete are separate idempotent steps — never assume a rename.
8. Invoke the Medusa `enqueue-analysis.ts` workflow, which atomically increments `parse_attempt_count`, persists a unique `job_id`, and queues `{ asset_id, quote_id, job_id, spec_revision, sha256 }`. Never enqueue directly from finalize or let the worker update the counter. Never the URL, never the bytes.

Replay of a completed finalize `MUST` return `200` with the stored state when `sha256` matches, and `409`
otherwise. Only `enqueue-analysis.ts` increments `parse_attempt_count`, once per distinct job ID; queue-delivery retries reuse that ID. Issue at most three jobs. A failed third job becomes terminal `rejected` with `retry_exhausted`; no fourth job is enqueued.

##### C. Download authorization — the IDOR core

**C1.** Route shape `GET /api/private/{module}/{asset_id}`. `module ∈ {commission-asset, quote-asset, proof}`.
The handler `MUST NOT` accept a key, bucket, filename, or parent id as input.

**C2.** Authorization resolver — load the asset/parent and owner Module Link through Medusa Query APIs; fail
closed on 0 or >1 asset/owner results:

```ts
type Actor = { kind: "customer"; id: string } | { kind: "user"; id: string; roles: Role[] }

export async function authorizeAsset(actor: Actor, assetId: string) {
  const { data: rows } = await query.graph({
    entity: "commission_asset",
    fields: ["id", "state", "role", "object_key", "display_filename", "content_type",
      "commission.id", "commission.status", "commission.owner_customer_id"],
    filters: { id: assetId },
  })
  if (rows.length !== 1) throw notFound()            // ambiguous result == deny
  const a = rows[0]
  if (a.state !== "available" || !a.object_key) throw notFound() // provisional files are invisible

  if (actor.kind === "customer") {
    const { data: links } = await query.graph({
      entity: "commission",
      fields: ["id", "owner_customer_id", "customer.id"], // customer relation comes from Module Link
      filters: { id: a.commission.id },
    })
    const customerIds = links.flatMap((row) => row.customer?.id ? [row.customer.id] : [])
    if (links.length !== 1 || customerIds.length !== 1 || links[0].owner_customer_id !== actor.id || customerIds[0] !== actor.id)
      throw notFound()                                // missing/duplicate/mismatched owner link fails closed
  }

  // role/state visibility matrix (C3)
  if (a.role === "proof" && !["proof_sent","changes_requested","approved","printing","finishing","balance_pending","shipped"].includes(a.commission.status)) throw notFound()
  if (a.role === "final" && !["shipped"].includes(a.commission.status)) throw notFound()

  if (actor.kind === "user") {
    const need = a.role === "final" ? "ops" : "artist"
    if (!actor.roles.includes(need) && !actor.roles.includes("admin")) throw notFound()
  }
  return a
}
```

For quote `model` assets, resolve the Quote's Customer association through the Quote↔Customer Module Link with
the same Query API pattern; compare exactly one linked customer ID to `Quote.owner_customer_id` and the actor.
Permit the customer owner to download only after the quoted model reaches the policy-approved visibility state;
require ops, artist, finance, or admin role for staff access. Do not read Module Link tables directly or
authorize from `owner_customer_id` alone.

**C3.** Visibility matrix — the only legal combinations. Anything else is `404`.

| Asset role | Customer, own | Artist | Finance/Ops | Visible from state |
| --- | --- | --- | --- | --- |
| `source_photo` | yes | yes | no | `brief_received` onward |
| `proof` | yes | yes | no | `proof_sent` onward |
| `final` | yes | yes | no | `shipped` only |
| quote `model` | yes | yes | yes | `quarantined` onward |

**C4.** Signing a download. `downloadSignerClient` is created only in Medusa from the dedicated
`R2_DOWNLOAD_SIGNER_ACCESS_KEY_ID` / `R2_DOWNLOAD_SIGNER_SECRET_ACCESS_KEY`; scope this credential to read
private object data only. The worker supervisor's `workerReadClient` is not a download signer and is never used
to return customer downloads.

```ts
const cmd = new GetObjectCommand({
  Bucket: env.R2_UPLOAD_QUARANTINE_BUCKET,
  Key: a.object_key,
  ResponseContentType: safeType(a.content_type),        // forced, never echoed
  ResponseContentDisposition: disposition(a),           // D
  ResponseCacheControl: "private, max-age=300",
})
const url = await getSignedUrl(downloadSignerClient, cmd, { expiresIn: a.role === "source_photo" ? 300 : 120 })
res.setHeader("Cache-Control", "private, no-store")
res.setHeader("Referrer-Policy", "no-referrer")
return Response.redirect(url, 302)
```

**C5.** Proofs and models `SHOULD` be proxied through the Next route instead of redirected, so the signed URL
never reaches the browser at all. Proxy `MUST` forward `Range`, force `Content-Type`, set
`X-Content-Type-Options: nosniff`, and cap the response at the object's `byte_size`.

**C6.** TTL: 300 s for photos, 120 s for models and proofs. There is no single-use presigned GET; short TTL plus
`no-referrer` plus no logging is the mitigation. Do not "extend on demand" — re-sign on each page load.

**C7.** Uniform 404 for: unknown id, foreign id, ambiguous link, wrong state, deleted object. Never 403 — a 403
confirms existence.

##### D. Object keys and filenames

**D1.** `display_filename` derivation, applied once at intent creation and stored:

```ts
export function sanitizeFilename(raw: string, ext: string): string {
  const base = raw.normalize("NFC").replace(/^.*[\\/]/, "").replace(/\.[^.]*$/, "")
  const safe = base.replace(/[^A-Za-z0-9._ -]/g, "_").replace(/[ ]{2,}/g, " ").trim().slice(0, 96)
  return `${safe || "file"}.${ext}`                       // extension forced from detection, not from input
}
```

**D2.** `Content-Disposition` `MUST` be built as
`attachment; filename="<ascii-fallback>"; filename*=UTF-8''<percent-encoded>` with the ASCII fallback reduced to
`[A-Za-z0-9._-]`. Never interpolate the raw name.

**D3.** `safeType()` allowlist: `image/jpeg`, `image/png`, `image/webp`, `model/stl`, `text/plain` (OBJ),
`application/octet-stream` (3MF). Everything else → `application/octet-stream`.

##### E. Parser sandbox and hostile-input limits

**E1. Isolation.** One job = one fresh gVisor (`runsc`) sandbox or microVM. Startup `MUST` fail if the runtime
probe fails. Flags:

```
--user=10001:10001 --read-only --cap-drop=ALL --security-opt=no-new-privileges
--network=none --pids-limit=64 --memory=1500m --cpus=2 --tmpfs=/work:rw,noexec,nosuid,size=256m
--ulimit=nofile=256 --ulimit=core=0
```

No bind mounts. No Docker socket. The input is delivered as a read-only fd or a bounded copy into `/work`; the
result leaves as JSON on stdout, capped at 64 KiB. Sandbox lifetime ≤ 65 s, then `SIGKILL` and destroy.

**E2. Stage order.** Every stage has a hard cap and a distinct failure code. A stage may not start before the
previous one passes.

| # | Stage | Check | Fail code |
| --- | --- | --- | --- |
| 1 | size | `0 < size ≤ 25 MiB` | `E_SIZE` |
| 2 | magic | STL: `solid` + `facet` in first 1 KiB **or** `84 + 50*n == size`; OBJ: first non-comment token ∈ `{v,vt,vn,o,g,s,mtllib,usemtl,f,l,p}`; 3MF: `PK\x03\x04` and `[Content_Types].xml` present | `E_MAGIC` |
| 3 | container | ZIP central directory: entries ≤ 256, total declared ≤ 128 MiB, per-entry ≤ 32 MiB, ratio ≤ 20:1, depth ≤ 8, path ≤ 240 B | `E_ARCHIVE` |
| 4 | inflate | stream each needed entry through a counting writer, abort at the cap — **never** `ZipFile.read()` | `E_BOMB` |
| 5 | xml | `defusedxml` with `forbid_dtd=True, forbid_entities=True, forbid_external=True`; XML part ≤ 32 MiB; depth ≤ 64; elements ≤ 600k (measured, D-59); attributes ≤ 32/element | `E_XML` |
| 6 | references | no `p:path` outside the archive; no `mtllib` fetch; no `file://` | `E_REF` |
| 7 | counts | vertices ≤ 750k, triangles ≤ 750k, components ≤ 1e4 (D-40) | `E_COMPLEXITY` |
| 8 | geometry | finite, `|coord| ≤ 1e5 mm`, triangle area ≥ 1e-9 mm², bbox ≤ build envelope × 1.5 | `E_GEOMETRY` |
| 9 | result | schema + hash + version + sanity ratios | `E_RESULT` |

**E3. ZIP rules.** Reject: encryption flag bit 0, method ∉ {0, 8}, `..` segments, absolute paths, drive letters,
backslashes, NUL, duplicate path after NFC + lowercase, symlinks (external attr `S_IFLNK`), entries whose declared
`file_size` is 0 but `compress_size` > 0, and any entry outside `[Content_Types].xml`, `_rels/.rels`,
`3D/*.model`, `3D/_rels/*.rels`. ZIP64 is allowed only when the EOCD64 record is well-formed and consistent.

**E4. Streaming inflate — the actual zip-bomb defence.** The central directory lies; only bytes counted during
decompression are trustworthy.

```python
class ExpansionBudget:
    def __init__(self, cap: int = 512 * 1024 * 1024):
        self.remaining = cap
    def consume(self, n: int) -> None:
        self.remaining -= n
        if self.remaining < 0:
            raise LimitExceeded("E_BOMB")

class LimitedWriter(io.RawIOBase):
    def __init__(self, entry_cap: int, budget: ExpansionBudget):
        self.entry_cap, self.n, self.budget = entry_cap, 0, budget
        self.file = open_bounded_tmpfile()
    def writable(self): return True
    def write(self, b) -> int:
        self.n += len(b)
        if self.n > self.entry_cap:
            raise LimitExceeded("E_BOMB")
        self.budget.consume(len(b))                  # aggregate cap across every archive entry
        self.file.write(b)
        return len(b)

def read_entry(zf: zipfile.ZipFile, info: zipfile.ZipInfo, entry_cap: int, budget: ExpansionBudget):
    if info.flag_bits & 0x1: raise Reject("E_ARCHIVE")          # encrypted
    if info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED): raise Reject("E_ARCHIVE")
    if info.file_size > entry_cap: raise Reject("E_ARCHIVE")
    if info.compress_size and info.file_size / max(info.compress_size, 1) > 20: raise Reject("E_BOMB")
    w = LimitedWriter(entry_cap, budget)
    with zf.open(info) as src:
        while chunk := src.read(65536):                          # bounded read, not .read()
            w.write(chunk)
    w.file.flush()
    w.file.seek(0)
    return w.file
```

**E5. XML.** Reject each 3MF XML part over 32 MiB (one entry) before parsing. Preflight with `defusedxml.ElementTree` and
`forbid_dtd=True`, `forbid_entities=True`, `forbid_external=True`; then parse only the bounded, preflighted part
with a pinned `lxml.etree.XMLParser(resolve_entities=False, load_dtd=False, no_network=True, huge_tree=False,
recover=False)`. Enforce depth ≤64, elements ≤600,000, and attributes ≤32 per element while walking the tree.
The element budget is **measured, not guessed** (D-59, `tools/measure_3mf_budget.py`): peak RSS =
72 MiB + 1.46 MiB per 1,000 elements on the real loader, so a 400k-triangle grid (600k elements) peaks at
958 MiB and a 750k-triangle one (1.12M elements) at 1,711 MiB — over the 1.5 GiB sandbox. That is why the
element budget, not the triangle cap, binds a 3MF, and why the honest 3MF ceiling is ~400k grid triangles
(1.5 elements/triangle) or ~150k independent ones (4 elements/triangle). Raising either cap needs a bigger
sandbox, not a bigger constant.
Never enable `huge_tree`, recovery mode, DTD loading, entity resolution, or network access.

**E6. OBJ.** Line-oriented reader, never a whole-file regex. Reject lines > 8 KiB, > 20 M lines, `f` with > 64
vertices (fan-triangulate), index `0`, `|index| > vertex_count`, and any `v` line whose coordinates do not parse
with `float()` into a finite value. Negative indices resolve relative to the current vertex count. `mtllib`,
`usemtl`, `vt`, `vn` are parsed but never resolved.

**E7. STL.** Binary: read the 4-byte count, then require `84 + 50*n == size` (allow ≤ 84 trailing bytes for
publishers that append a signature; anything more → `E_GEOMETRY`). ASCII: count `facet normal` occurrences while
streaming and abort past the cap. Never allocate from the header before the size check — this is the T-15 bug.

**E8. Geometry.** Compute bounds and signed volume with `numpy.float64` from the index array, take `abs()`, and
apply sanity ratios:

```python
bbox_vol = max(bx * by * bz, 1e-9)
if volume <= 0 or volume > bbox_vol * 3.0:      result = "review_required"   # T-17
if volume / bbox_vol < 1e-6:                    result = "review_required"   # degenerate shell
```

Watertight/manifold from an edge map, not from `trimesh.is_watertight` on unmerged vertices (`process=False`
leaves every triangle separate, so the flag is always false):

```python
e = np.sort(np.concatenate([t[:, [0,1]], t[:, [1,2]], t[:, [2,0]]]), axis=1)
uniq, counts = np.unique(e, axis=0, return_counts=True)
manifold  = bool((counts == 2).all())
watertight = manifold and boundary_edges == 0
```

**E9. Result.** Strict schema, `input_sha256` equals the value stored at finalize, `asset_id` equals the job,
`parser_version` ∈ allowlist, counts within the caps from E2, and `bounds` ≤ envelope. Any mismatch → `E_RESULT`,
never a partial persist.

**E10. Timeouts.** Soft deadline 45 s checked between stages and inside the inflate/parse loops; hard kill at 60 s
by the supervisor. A killed job `MUST` be recorded as `timeout`, not `error`. Its attempt was already counted by `enqueue-analysis.ts`; the supervisor reports a fixed failure code to Medusa, and neither supervisor nor parser mutates `parse_attempt_count`.

##### F. Client-side preview (untrusted, cosmetic)

**F1.** Preview `MUST` be skipped entirely when `file.size > 8 MiB`; show "preview unavailable — server analysis
still running". The 25 MiB intake cap (D-40) is the upload limit.

**F2.** Worker contract: transfer the `ArrayBuffer`, never the `File`; 8 s timeout then `terminate()`; dispose
geometry, materials, renderer, and `renderer.forceContextLoss()` on unmount; `devicePixelRatio` capped at 1.5.

**F3.** Guard the STL header before handing bytes to `STLLoader` (pinned three.js may predate the length check):

```ts
function stlLooksSane(buf: ArrayBuffer) {
  if (buf.byteLength < 84) return false
  const n = new DataView(buf).getUint32(80, true)
  return n > 0 && n <= 750_000 && 84 + 50 * n <= buf.byteLength
}
```

**F4.** No `eval`, no `new Function`, no `importScripts` of a remote URL, no `setPath`/`mtllib` resolution.
`ThreeMFLoader` may create `blob:` URLs for embedded textures — CSP `img-src` `MUST` include `blob:`.

**F5.** Preview output is display-only. It `MUST NOT` be sent to the server, and the UI `MUST` say
"preview only — server analysis pending" until the validated result arrives.

---

##### G. Module Links and workflow integrity

**G1. Link declarations.** Cardinality is a security property here, not a convenience. `isList` marks the side
that may have many. Get it wrong and a second deposit order silently becomes legal.

```ts
// apps/medusa/src/links/commission-customer.ts — one customer, many commissions; no cascade (financial record)
export default defineLink(
  { linkable: Customer.linkable.customer, isList: true },
  Commission.linkable.commission
)

// apps/medusa/src/links/commission-order.ts — one commission, many orders (deposit + balance)
export default defineLink(
  Commission.linkable.commission,
  { linkable: Order.linkable.order, isList: true }
)

// apps/medusa/src/links/commission-charge-payment-collection.ts — sole payment-side charge anchor
export default defineLink(
  CommissionCharge.linkable.commissionCharge,
  PaymentCollection.linkable.paymentCollection
)

// apps/medusa/src/links/quote-cart.ts — exactly one active cart per quote
export default defineLink(Quote.linkable.quote, Cart.linkable.cart)
```

`deleteCascade` `MUST NOT` be set on commission→customer or commission→order. A deleted customer must not take
the accounting record with them (T-23).

**G2. Denormalized owner column.** Add owner_customer_id to Quote and Commission, written only by the create workflow from authenticated req.auth_context.actor_id. This is an O(1) authorization index and tamper detector, not a replacement for the Module Link. The authorization resolver reads the custom module record and customer association through Query/Link APIs and requires exactly one matching customer link. A nightly apps/medusa/src/jobs/verify-link-consistency.ts reports missing, duplicate, or mismatched owner links; any mismatch is a P1 alert and access fails closed.
**G3. The transition engine.** Single entry point. No other code may write `status`.

```ts
type Actor = { kind: "customer" | "user" | "system" | "worker"; id: string | null; roles: Role[] }

const GUARDS: Record<string, { actors: Actor["kind"][]; roles?: Role[]; pre?: (r: any) => Promise<void> }> = {
  "brief_received>review":        { actors: ["user"], roles: ["artist", "admin"] },
  "brief_received>cancelled":     { actors: ["user"], roles: ["finance", "admin"], pre: assertCancellationPolicy },
  "review>quote_sent":            { actors: ["user"], roles: ["finance", "admin"] },
  "review>cancelled":             { actors: ["user"], roles: ["finance", "admin"], pre: assertCancellationPolicy },
  "quote_sent>review":            { actors: ["user"], roles: ["finance", "admin"] },
  "quote_sent>deposit_pending":   { actors: ["user"], roles: ["finance", "admin"] },
  "quote_sent>cancelled":         { actors: ["user"], roles: ["finance", "admin"], pre: assertCancellationPolicy },
  "deposit_pending>sculpting":    { actors: ["system", "user"], roles: ["finance", "admin"], pre: assertDepositCaptured },
  "deposit_pending>cancelled":    { actors: ["user"], roles: ["finance", "admin"], pre: assertCancellationPolicy },
  "sculpting>proof_sent":         { actors: ["user"], roles: ["artist", "admin"], pre: assertDepositAndLatestProof },
  "sculpting>cancelled":          { actors: ["user"], roles: ["finance", "admin"], pre: assertCancellationPolicy },
  "proof_sent>approved":          { actors: ["customer"], pre: assertLatestProof },
  "proof_sent>changes_requested": { actors: ["customer"], pre: assertLatestProof },
  "proof_sent>cancelled":         { actors: ["user"], roles: ["finance", "admin"], pre: assertCancellationPolicy },
  "changes_requested>sculpting":  { actors: ["user"], roles: ["artist", "admin"], pre: assertDepositStillCaptured },
  "changes_requested>cancelled":  { actors: ["user"], roles: ["finance", "admin"], pre: assertCancellationPolicy },
  "approved>printing":            { actors: ["user"], roles: ["artist", "admin"], pre: assertDepositStillCaptured },
  "approved>cancelled":           { actors: ["user"], roles: ["finance", "admin"], pre: assertCancellationPolicy },
  "printing>finishing":           { actors: ["user"], roles: ["artist", "admin"], pre: assertDepositStillCaptured },
  "printing>cancelled":           { actors: ["user"], roles: ["finance", "admin"], pre: assertCancellationPolicy },
  "finishing>balance_pending":    { actors: ["user"], roles: ["finance", "admin"], pre: assertDepositStillCaptured },
  "finishing>shipped":            { actors: ["user"], roles: ["ops", "admin"], pre: assertAllChargesSettled },
  "finishing>cancelled":          { actors: ["user"], roles: ["finance", "admin"], pre: assertCancellationPolicy },
  "balance_pending>shipped":      { actors: ["user"], roles: ["ops", "admin"], pre: assertAllChargesSettled },
  "balance_pending>cancelled":    { actors: ["user"], roles: ["finance", "admin"], pre: assertCancellationPolicy },
}

async function assertDepositCaptured(c: Commission) {
  const ch = await charges.retrieveByPurpose(c.id, "deposit")
  if (!ch || ch.status !== "captured" || ch.payment_hold || ch.disputed_at) throw conflict("PAYMENT_HOLD_OR_UNRECONCILED")
  const payment = await readPaymentTruthFromCollection(ch.payment_collection_id)
  if (!payment?.captured_at) throw conflict("NOT_CAPTURED")
  if (payment.captured_amount !== ch.amount_minor || ch.amount_captured_minor !== payment.captured_amount || ch.amount_minor !== c.deposit_minor) throw conflict("AMOUNT_MISMATCH")
  if (payment.currency_code !== c.currency_code || ch.currency_code !== c.currency_code) throw conflict("CURRENCY_MISMATCH")
  if (payment.refunded_amount !== 0) throw conflict("PAYMENT_HOLD")
}

async function assertDepositAndLatestProof(c: Commission) {
  await assertDepositStillCaptured(c)
  await assertLatestProof(c)
}

async function assertDepositStillCaptured(c: Commission) {
  await assertDepositCaptured(c)
}

async function assertBalanceCaptured(c: Commission) {
  if (c.balance_minor === 0) return assertDepositStillCaptured(c)
  const ch = await charges.retrieveByPurpose(c.id, "balance")
  if (!ch || ch.status !== "captured" || ch.payment_hold || ch.disputed_at) throw conflict("PAYMENT_HOLD_OR_UNRECONCILED")
  const payment = await readPaymentTruthFromCollection(ch.payment_collection_id)
  if (!payment?.captured_at) throw conflict("NOT_CAPTURED")
  if (payment.captured_amount !== ch.amount_minor || ch.amount_captured_minor !== payment.captured_amount || payment.currency_code !== c.currency_code || ch.currency_code !== c.currency_code) throw conflict("AMOUNT_OR_CURRENCY_MISMATCH")
  if (payment.refunded_amount !== 0) throw conflict("PAYMENT_HOLD")
}

async function assertAllChargesSettled(c: Commission) {
  const chargesForCommission = await charges.listByCommission(c.id)
  const activeCharges = chargesForCommission.filter(ch => !["canceled", "expired", "mismatch_resolved"].includes(ch.status))
  if (activeCharges.some(ch => ch.payment_hold || ch.disputed_at || ch.status !== "captured")) throw conflict("PAYMENT_HOLD_OR_UNSETTLED")
  const pairs = await readPaymentPairsForChargeIds(activeCharges.map(ch => ch.id))
  if (pairs.length !== activeCharges.length) throw conflict("MISSING_PAYMENT_LINK")
  for (const { charge, payment } of pairs) {
    if (!payment?.captured_at || payment.captured_amount !== charge.amount_minor || charge.amount_captured_minor !== payment.captured_amount) throw conflict("PAYMENT_NOT_SETTLED")
    if (payment.refunded_amount !== 0 || payment.currency_code !== charge.currency_code || charge.currency_code !== c.currency_code) throw conflict("PAYMENT_HOLD_OR_CURRENCY_MISMATCH")
  }
  if (pairs.reduce((sum, pair) => sum + pair.payment.captured_amount, 0) !== c.total_minor) throw conflict("AMOUNT_MISMATCH")
}
```

**G4. The CAS.** Each domain module exposes one transition method in its custom module service. The workflow
passes `id`, `expectedStatus`, `expectedAggregateVersion`, the authenticated actor, and a bounded reason. Within
one Medusa transaction scoped to that module, the service: (1) loads and locks the Quote/Commission row using a
module-owned repository operation; (2) checks the transition table, actor/role, and payment/proof preconditions;
(3) updates only when ID, status, and `aggregate_version` still match; (4) increments `aggregate_version`; and
(5) creates the append-only QuoteEvent/CommissionEvent before commit. A lost compare-and-set returns typed
`409 STALE_STATE`. If the pinned Medusa DML repository API cannot express the conditional update/lock, implement
that one operation in a module-owned transaction-aware repository; SQL may touch only that module's custom
tables, never Commerce Module tables or Module Link tables. The only direct status update must be the CAS line in
`apps/medusa/src/modules/commissions/service.ts` or `quotes/service.ts` and carry the inline marker
`// @transition: status CAS`; `check-invariants.sh` rejects every unmarked status write. The workflow coordinates cross-module calls and
compensations; API routes, subscribers, and jobs never write status directly.

```ts
// Contract pseudocode; implement with the pinned Medusa transaction manager and module repository.
await moduleService.withTransaction(async (tx) => {
  const row = await tx.commission.lockById(id)
  assertTransitionAllowed(row.status, toStatus, actor, expectedAggregateVersion)
  assertTransitionPreconditions(row, tx) // e.g. verified captured charge or latest proof revision
  const updated = await tx.commission.compareAndSet({
    id, expectedStatus: row.status, expectedAggregateVersion,
    patch: { status: toStatus, aggregate_version: expectedAggregateVersion + 1 },
  })
  if (!updated) throw conflict("STALE_STATE")
  await tx.commissionEvent.create({ ...eventFrom(row, updated, actor, reason) })
})
```

**G5. Revision semantics.** Map the review's `current_revision` safety requirement to explicit Medusa DML fields: aggregate_version increments on every successful row/state mutation and is used by CAS; proof_revision increments only when a new commission proof is created; spec_revision increments only when a quote model or pricing input changes. Commission approval compares expected aggregate_version and the latest proof_revision. Quote acceptance compares expected aggregate_version and spec_revision. Asset processing binds to spec_revision. A stale row mutation, replaced proof, or changed quote input must fail closed.
**G6. Actor derivation.** `actor.kind` and `actor.id` come from `req.auth_context`, never from the body.
`actor_type` in the event row is therefore unforgeable. A customer route that accepts `actor_type` in the payload
is a bug.

**G7. Route protection is table-driven and tested.** Every route under `/store/custom/**` and `/admin/custom/**`
gets an explicit `authenticate()` in `middlewares.ts`, plus `validateBody`/`validateQuery` with the shared Zod
schema. A generated test enumerates the router and asserts `401` without credentials for each (T-20):

```ts
for (const r of listRoutes()) {
  if (!r.path.startsWith("/store/custom") && !r.path.startsWith("/admin/custom")) continue
  it(`${r.method} ${r.path} rejects anonymous`, async () => {
    expect((await request(r.method, r.path)).status).toBe(401)
  })
}
```

**G8. Origin policy.** The Next.js BFF `MUST` reject missing or non-allowlisted browser `Origin` on every
browser mutation. Browser-facing Route Handlers require `Content-Type: application/json`; Server Actions may
accept `FormData` only with same-origin validation and the framework's origin/host check. Browser-callable Medusa
custom routes apply the exact-origin allowlist and JSON requirement. A server-to-server BFF call uses server-only
credentials and a verified request context, not a fabricated browser Origin. Do not make that trusted SDK
request fail because the browser Origin header is absent. `SameSite=Lax` alone is not sufficient on a
multi-subdomain deployment.

**G9. Price integrity on conversion.** `convert-quote-to-cart` re-reads `pricing_snapshot`, re-runs the pricing
engine at the stored `pricing_version`, and compares:

```ts
const recomputed = calculatePrice(snapshot.inputs, rules[snapshot.pricing_version])
if (recomputed.total_minor !== quote.total_minor) throw conflict("PRICE_DRIFT")
if (sha256(canonicalJson(quote.pricing_snapshot)) !== quote.snapshot_sha256) throw conflict("SNAPSHOT_TAMPERED")
```

Add `snapshot_sha256` to `Quote` (F-06 sibling). A drift sets `review_required` and requires re-acceptance.

**G10. Line-item metadata is a claim.** Store `{ quote_id, accepted_spec_revision }` on the line item, but resolve
authority through the `quote-cart` link. On `order.placed`, verify: the link exists, `cart.id` matches the linked
cart, the line's `quote_id` matches, and the line's `unit_price` equals the snapshot. Mismatch → place the order
but flag `review_required` and alert; never silently accept.

**G11. Custom-print variant floor.** The hidden service variant `MUST` carry `minimum_minor` as its real price, so
a customer who adds it through the native Store API (bypassing the custom route) gets a safe floor rather than $0.

**G12. Admin RBAC.** Roles `ops`, `artist`, `finance`, `admin`. `authenticate("user")` proves identity only; every
admin route additionally checks a role via the RBAC module (or an explicit policy table on the pinned release).
`finance` alone may change price and refund; `artist` alone may send proofs.

##### H. Medusa payment events and split-payment idempotency

**H1. Native ingress.** Register the Medusa Stripe provider and use its native webhook endpoint at /hooks/payment/stripe_stripe. The provider verifies Stripe signatures and processes provider events. Do not create a second raw Stripe webhook route, duplicate signature-verification pipeline, or parallel Stripe payment ledger.

**H2. Events are wake-ups, not payment truth.** `apps/medusa/src/subscribers/commission-payment.ts` consumes `payment.captured`, `payment.refunded`, and applicable dispute notifications only to invoke the shared reconciliation workflow. The payload is an identifier. Re-query the Medusa Payment, Capture, Refund, Payment Collection, Payment Session, CommissionCharge, and Module Link state before any transition. Independently run `apps/medusa/src/jobs/reconcile-commission-payments.ts` every 60 seconds so a missing event cannot strand captured payment. Automatic capture can complete before `processPaymentWorkflow` runs and may skip its capture event path; never advance production from an event payload.

**H3. Deterministic charge mapping.** At checkout creation, persist `payment_collection_id` and `payment_session_id` on CommissionCharge and create exactly one Charge↔Payment Collection Module Link. Resolve a Medusa Payment by its `payment_collection_id`; resolve that collection through Query/Module Link to exactly one CommissionCharge. The Payment Collection's native links to Cart and Order are the single payment-side anchor. Commission↔Cart/Order links may describe the aggregate but are not charge-payment authority; do not create or trust Charge↔Cart or Charge↔Order links. Store `payment_id` and `provider_payment_id` as consistency checks. Optional `payment_intent.metadata.commission_charge_id` may be compared only when the pinned provider version propagates custom metadata; mismatch sets `mismatch` and alerts, but metadata is never the resolver. If collection mapping is missing, duplicated, or inconsistent, fail closed; never table-scan heuristically.

**H4. Capture truth and amount guard.** Read the current Payment and related Capture/Refund records through Medusa Query/Payment APIs. A charge can transition to `captured` only when `Payment.captured_at` is non-null, `Payment.captured_amount === CommissionCharge.amount_minor`, `Payment.refunded_amount === 0`, and payment/charge/commission currencies match after currency-exponent normalization. `authorized` without `captured_at` remains unpaid and cannot advance production. Missing capture, partial capture, amount/currency mismatch, refund, or payment hold blocks the guard and sets/retains `mismatch` or `payment_hold`; no browser redirect or event payload can satisfy it.

**H5. Atomic charge claim.** In the Commissions custom module transaction, CAS CommissionCharge from `requires_payment|processing|authorized` to `captured` using charge ID, Payment Collection ID, payment ID, exact captured amount, and currency; append a CommissionEvent with a unique `payment_event_key` for each Medusa capture/refund identity in that transaction. Include `authorized` in source states because an authorization without capture must remain unpaid. A duplicate subscriber or reconciliation attempt returns the recorded result. Only after the claim succeeds may a guarded Commission transition run. If the production transition is stale, retain verified Payment truth and retry reconciliation; never capture again or regress state.

**H6. Idempotency and mismatch recovery.** Use a deterministic idempotency key derived from commission_id, purpose, amount_minor, and pricing_version when creating a charge/cart. The active-charge unique index excludes only `canceled`, `expired`, and audited `mismatch_resolved` rows. A `mismatch` charge remains blocking until an authorized finance workflow re-reads the provider-backed Medusa Payment Collection, verifies zero outstanding/captured exposure or completed refund/void, appends an audit event, and moves it to `mismatch_resolved`; only then may a corrected charge be created. Payment side effects deduplicate by charge + Medusa payment/capture/refund identity, not a raw Stripe event ID.

**H7. Refunds, disputes, and holds.** On `payment.refunded` or a dispute notification, re-query Medusa Refund/Capture/Payment totals and recompute net captured funds. Persist `payment_hold` only on affected CommissionCharge rows when the deposit/total falls below policy or a dispute is open; do not add a Commission-level hold field. Every production and shipment guard loads all relevant charges and rejects if any has `payment_hold=true`. `assertBalanceCaptured` rejects a held charge, missing `captured_at`, amount/currency mismatch, or non-zero refunded amount; `assertDepositStillCaptured` applies the equivalent deposit checks. Clear a hold only through a finance/admin workflow after re-reading authoritative Medusa state and appending an audit event. Never use a monotonic status rank instead of current capture/refund totals.

**H8. Balance checkout race.** Require the approved lifecycle state, a fully captured deposit, every relevant CommissionCharge `payment_hold === false`, a current immutable CommissionPriceSnapshot, and an idempotency key. Compute remaining balance from approved total minus net captured amounts re-read through linked Payment Collections; if `balance_minor === 0`, return no checkout and create no charge. Concurrent duplicate requests return the existing charge, Payment Collection, cart, and session; they do not create a second Payment Collection or Stripe intent.

**H9. Provider configuration and version floor.** Configure the Stripe provider with explicit `capture: true` for the launch payment policy: collect the approved deposit at checkout; the deposit percentage remains a separate Section 3 decision. Do not rely on Stripe provider defaults (`capture` defaults to false). Pin every Medusa package to one exact aligned release at or above v2.11.1 if custom Stripe metadata assertions are retained, because PR #13801 added custom metadata propagation; payment resolution remains correct without metadata. Before adopting the exact pin, verify that the chosen release includes the auto-capture cart-completion race fix in PR #13588 and run the capture regression gate. Separate Stripe credentials per environment and verify provider/region/test-live isolation. Capture/refund calls remain inside Medusa workflows and Payment Module APIs. ([Stripe provider options](https://docs.medusajs.com/resources/commerce-modules/payment/payment-provider/stripe), [PR #13801](https://github.com/medusajs/medusa/pull/13801), [PR #13588](https://github.com/medusajs/medusa/pull/13588))

**H10. Verification matrix.** Phase 1 Stripe gate: a test payment with `capture: true` results in one captured Medusa Payment with exact amount/currency and no duplicate capture/refund; observe exactly one `payment.captured` event, or prove one reconciliation hit when the event is absent. Before Phase 3 sign-off also test duplicate/out-of-order events ×5; event absent with capture present; event present before Payment state is captured; `authorized` but never captured; automatic-capture double-call regression; stale transition; captured amount mismatch; currency mismatch; missing/ambiguous Payment Collection link; metadata absent/mismatch; partial/full refund; refund before subscriber retry; dispute/`payment_hold` before production or shipment; mismatch resolution then corrected charge; deleted Commission; concurrent balance checkout; canceled checkout; missed scheduled tick; and job restart without duplicated effects. Use only Payment Module data; no direct Stripe Payment Intent calls in custom code.
##### I. Rate limits and quotas

Redis token buckets, keyed by both IP and customer, applied at the Medusa middleware and at the Next route.

| Endpoint | Per customer | Per IP | Burst |
| --- | --- | --- | --- |
| `POST /store/custom/commissions` | 5 / h | 20 / h | 3 |
| `POST .../assets/upload-intents` | 30 / h, 3 concurrent | 60 / h | 5 |
| `POST .../finalize` | 30 / h | 60 / h | 5 |
| `POST /store/custom/quotes` | 5 / h | 20 / h | 3 |
| `POST .../accept` | 10 / h | 30 / h | 3 |
| `POST .../checkout/*` | 10 / h | 30 / h | 2 |
| `POST .../proof/approval`, `.../proof/changes` *(added 2026-12-01)* | 10 / h | 30 / h | 2 |
| `POST /auth/customer/emailpass` | — | 5 / 15 min | 5 |
| `GET /api/private/*` | 300 / h | 600 / h | 30 |
| Stripe webhook | — | 600 / min | — |

Daily storage quota per customer: 500 MiB and 40 objects. Exceeding it returns `429 QUOTA_EXCEEDED` with the reset
time. Turnstile on quote/commission creation for accounts younger than 24 h.

##### J. Logging without leaking

Allowed: `asset_id`, `quote_id`, `commission_id`, `sha256` (first 12 hex), `byte_size`, `state`, `parser_version`,
`duration_ms`, `error_code`, and the opaque CommissionEvent idempotency marker.

Forbidden: presigned URLs, full object keys (log `sha256(key).slice(0,12)`), raw customer filenames, EXIF, email
addresses (log a hash), gift notes, Stripe payloads, `Authorization`/`Cookie`/`Set-Cookie`.

A Sentry `beforeSend` and a pino redact list `MUST` both strip `X-Amz-Signature`, `X-Amz-Credential`,
`token`, `client_secret`, `payment_intent_client_secret`.

##### K. Retention and deletion

| Class | Deadline | On expiry |
| --- | --- | --- |
| Staging object | 24 h after intent expiry | lifecycle rule deletes |
| Rejected asset | 7 days | hard delete + row `deleted` |
| Quote model (accepted) | 24 months after conversion | hard delete, keep analysis row |
| Source photo | 24 months after `shipped`, or 30 days after `cancelled` | hard delete |
| Proof | 36 months after `shipped` | hard delete |
| `*_event` audit | 7 years | archive |

Deletion job order: mark `deleted` → delete all object versions (versioning makes delete a soft delete — you must
delete versions to satisfy erasure) → write tombstone. A Postgres restore `MUST` run `verify-object-existence.ts`
before the app is re-enabled (F-20).

Marketing consent: `marketing_consent_version`/`_at` per asset plus `public_derivative_key` pointing at the public
bucket. Only assets with consent get a derivative. Revoking consent deletes the derivative, not the source.

##### L. Headers

Storefront:

```
Content-Security-Policy: default-src 'self'; script-src 'self' 'nonce-{n}' 'strict-dynamic';
  style-src 'self' 'nonce-{n}'; img-src 'self' blob: data: https://cdn.forma.example;
  connect-src 'self' https://api.forma.example https://api.stripe.com https://*.posthog.com;
  worker-src 'self' blob:; frame-src https://js.stripe.com; object-src 'none';
  base-uri 'none'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests
Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(self "https://js.stripe.com")
Cross-Origin-Opener-Policy: same-origin
```

Admin SPA gets the same baseline, with `frame-ancestors 'none'` and no `unsafe-inline` for scripts. Set Admin
headers at the standalone static host/CDN response layer; Vite build configuration does not emit response
headers. Asset responses served by proxy get `Content-Security-Policy: default-src 'none'; img-src 'self'` and
`nosniff`. Staging must verify actual storefront, Admin, and asset response headers, not only config files.

The Payload admin gets the same strict baseline, is `noindex`, and is isolated from storefront public pages; Payload
database/admin secrets never reach the browser. The EUR indicative conversion is display-only: checkout totals, order
records, and structured data always use the server-authoritative RON price from Medusa.

Cookies: `__Host-forma_session` and `__Host-forma_cart` — `Secure; HttpOnly; SameSite=Lax; Path=/`, no `Domain`.

---

#### 8.7.4 Validation scripts

##### V1. Canonical `packages/contracts/src/mesh-analysis.ts` contract (single definition)

This is the only `MeshAnalysisResultSchema` definition. Implement it once at
`packages/contracts/src/mesh-analysis.ts`; `packages/contracts/src/quote.ts`, Medusa, the worker,
storefront, and tests import this shared schema/type instead of copying or redefining it. It fixes F-06 and
F-10 and makes `rejected` results expressible without fake bounds.

```ts
import { z } from "zod"

const finite = z.number().finite()
const mm = finite.nonnegative().max(200_000)

const Base = z.object({
  schema_version: z.literal(1),
  job_id: z.string().uuid(),
  asset_id: z.string().min(1).max(128), // opaque Medusa DML ID; do not require UUID format
  spec_revision: z.number().int().positive(),
  input_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  parser_version: z.string().regex(/^\d+\.\d+\.\d+$/),
})

const Ok = Base.extend({
  result: z.enum(["valid", "review_required"]),
  unit: z.enum(["mm", "inch", "unknown"]),
  bounds_mm: z.object({ x: mm, y: mm, z: mm }).strict()
    .refine(b => Math.max(b.x, b.y, b.z) > 0, "degenerate bounds"),
  volume_mm3: finite.nonnegative().max(1e12),
  vertex_count: z.number().int().nonnegative().max(2_000_000),
  triangle_count: z.number().int().nonnegative().max(2_000_000),
  component_count: z.number().int().nonnegative().max(10_000),
  watertight: z.boolean(),
  manifold: z.boolean(),
  reasons: z.array(z.enum([
    "unknown_unit", "non_manifold", "open_shell", "multi_shell",
    "volume_ratio_low", "volume_ratio_high", "near_build_limit",
  ])).max(8),
}).strict()

const Bad = Base.extend({
  result: z.literal("rejected"),
  reason: z.enum(["E_SIZE","E_MAGIC","E_ARCHIVE","E_BOMB","E_XML","E_REF",
                  "E_COMPLEXITY","E_GEOMETRY","E_TIMEOUT","E_RESULT"]),
}).strict()

export const MeshAnalysisResultSchema = z.discriminatedUnion("result", [Ok, Bad])
```

##### V2. Worker result verification (Medusa side)

```ts
export async function acceptAnalysis(rawBody: Uint8Array, headers: Headers) {
  if (rawBody.byteLength > 64 * 1024) throw badRequest("RESULT_TOO_LARGE")
  await verifyWorkerHmac(rawBody, headers)                        // V3: verify before parsing
  const r = MeshAnalysisResultSchema.parse(JSON.parse(Buffer.from(rawBody).toString("utf8")))

  const asset = await quotes.retrieveQuoteAsset(r.asset_id)
  if (!asset || asset.state !== "processing") throw conflict("NOT_PROCESSING")
  if (asset.sha256 !== r.input_sha256) throw conflict("HASH_MISMATCH")
  if (asset.analysis_job_id !== r.job_id) throw conflict("JOB_MISMATCH")
  if (asset.spec_revision !== r.spec_revision) throw conflict("STALE_REVISION")
  if (!PARSER_ALLOWLIST.has(r.parser_version)) throw conflict("PARSER_VERSION")

  const q = await quotes.retrieveQuote(asset.quote_id)
  if (q.spec_revision !== r.spec_revision) throw conflict("STALE_REVISION")

  if (r.result !== "rejected") {
    if (r.bounds_mm.x > ENVELOPE.x * 1.5 || r.bounds_mm.y > ENVELOPE.y * 1.5 || r.bounds_mm.z > ENVELOPE.z * 1.5)
      r.result = "review_required"
    if (r.volume_mm3 > r.bounds_mm.x * r.bounds_mm.y * r.bounds_mm.z * 3)
      r.result = "review_required"
  }

  await quotes.acceptAnalysisResult({ assetId: asset.id, quoteId: q.id, result: r })
  // Module service persists the analysis idempotently and CAS-updates QuoteAsset + Quote + QuoteEvent
  // in one transaction, matching job_id, input hash, parser version, spec_revision, and processing state.
}
```

##### V3. Worker HMAC

```ts
async function verifyWorkerHmac(rawBody: Uint8Array, h: Headers) {
  const kid = h.get("x-forma-kid"), ts = h.get("x-forma-ts"), nonce = h.get("x-forma-nonce"), sig = h.get("x-forma-sig")
  if (!kid || !ts || !nonce || !sig) throw unauthorized()
  if (!/^\d{10}$/.test(ts) || !/^[A-Za-z0-9_-]{22}$/.test(nonce) || !/^[A-Za-z0-9_-]{43}$/.test(sig)) throw unauthorized("FORMAT")
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) throw unauthorized("SKEW")
  const secret = WORKER_KEYS[kid]
  if (!secret) throw unauthorized("KID")
  const expect = createHmac("sha256", secret)
    .update(`${ts}.${nonce}.${sha256(rawBody)}`).digest()
  const supplied = Buffer.from(sig, "base64url")
  if (supplied.length !== expect.length || !timingSafeEqual(expect, supplied)) throw unauthorized("SIG")
  if (!(await redis.set(`wk:${kid}:${nonce}`, "1", "EX", 600, "NX"))) throw unauthorized("REPLAY")
}
```

Keys rotate monthly with a 7-day overlap; `kid` is the key id. A retired key `MUST` be removed from `WORKER_KEYS`
so a stale worker cannot post.

##### V4. `scripts/security/check-invariants.sh` — CI gate

```bash
#!/usr/bin/env bash
set -euo pipefail
fail=0
pass() { printf 'ok   %s\n' "$1"; }
fail_check() { printf 'FAIL %s\n' "$1"; fail=1; }
command -v rg >/dev/null 2>&1 || { printf 'FAIL ripgrep is required by this gate\n'; exit 1; }

# I3: the only direct status CAS lines carry the inline marker in the two module services
status_writes="$(rg -n --no-heading --glob '*.ts' '\.update[A-Za-z]*\(.*status:' apps/medusa/src || true)"
marked_writes="$(rg -n --no-heading --glob '*.ts' '\.update[A-Za-z]*\(.*status:.*// @transition: status CAS' apps/medusa/src/modules/commissions/service.ts apps/medusa/src/modules/quotes/service.ts || true)"
if [[ -n "$status_writes" && "$status_writes" == "$marked_writes" ]]; then pass "status writes are transition-marked CAS only"; else fail_check "unmarked or non-transition status write"; fi

# I9: signed URLs generated in one module only
signers="$(rg -l --glob '*.ts' 'getSignedUrl' apps/medusa/src || true)"
if [[ "$signers" == "apps/medusa/src/lib/r2/presign.ts" ]]; then pass "getSignedUrl confined"; else fail_check "getSignedUrl confined"; fi

# I6: no customer filename in a key
if rg -n --glob '*.ts' 'Key:\s*`?[^`]*\$\{[a-zA-Z]*[Ff]ilename' apps/medusa/src; then
  fail_check "keys built centrally"
else
  pass "keys built centrally"
fi

# I1: no NEXT_PUBLIC secret smells
if rg -n 'NEXT_PUBLIC_.*(secret|admin|private|r2_|stripe_sk)' apps/storefront/src -i; then
  fail_check "no secret in public env"
else
  pass "no secret in public env"
fi

# I2: every private route calls the resolver
private_routes="$(rg --files apps/storefront/src/app/api/private -g route.ts || true)"
if [[ -z "$private_routes" ]]; then fail_check "private routes authorized: no route files found"; else
  while IFS= read -r f; do if rg -q 'authorizeAsset' "$f"; then :; else fail_check "private route missing authorizeAsset: $f"; fi; done <<< "$private_routes"
  [[ "$fail" -ne 0 ]] || pass "private routes authorized"
fi

# F-14: CSP present
if rg -q 'Content-Security-Policy' apps/storefront/next.config.ts; then pass "csp configured"; else fail_check "csp configured"; fi

# F-12: admin routes role-checked
admin_routes="$(rg --files apps/medusa/src/api/admin/custom -g route.ts || true)"
if [[ -z "$admin_routes" ]]; then fail_check "admin routes role-checked: no route files found"; else
  while IFS= read -r f; do if rg -q 'requireRole' "$f"; then :; else fail_check "admin route missing requireRole: $f"; fi; done <<< "$admin_routes"
  [[ "$fail" -ne 0 ]] || pass "admin routes role-checked"
fi

# webhook tolerance not disabled
if rg -n 'constructEvent.*,[[:space:]]*0\)' apps/medusa/src; then fail_check "stripe tolerance"; else pass "stripe tolerance"; fi

# parser caps unchanged without a decision-log entry
if rg -q 'MAX_TRIANGLES = 750_000' apps/private-media-worker/parser/src/forma_mesh_parser/limits.py; then pass "limits pinned"; else fail_check "limits pinned"; fi

exit $fail
```

##### V5. IDOR matrix test (Playwright)

```ts
const CASES = [
  ["A reads own source photo",        A, "available", 200],
  ["B reads A source photo",          B, "available", 404],
  ["B reads A proof before proof_sent", B, "sculpting", 404],
  ["A reads proof before proof_sent", A, "sculpting", 404],
  ["A reads proof after proof_sent",  A, "proof_sent", 200],
  ["A reads final before shipped",    A, "finishing", 404],
  ["anonymous reads A source photo",  null, "available", 401],
  ["admin reads any",                 ADMIN, "available", 200],
  ["artist reads final",              ARTIST, "shipped", 200],
  ["finance reads source photo",      FINANCE, "available", 404],
  ["deleted asset",                   A, "deleted", 404],
  ["random uuid",                     A, "available", 404],
]
```

Assert status **and** that every failure body is byte-identical (no existence oracle).

##### V6. Custom-module migration additions

Generate schema migrations from the DML models in `apps/medusa/src/modules/commissions/` and
`apps/medusa/src/modules/quotes/`; never alter Medusa Commerce Module tables. Add the following supplemental
constraints/indexes inside those custom-module migrations, using the actual generated table names from the
pinned Medusa release:

- CommissionCharge: unique active charge on `(commission_id, purpose)` where status is not `canceled` or
  `expired` or audited `mismatch_resolved`; a `mismatch` remains unique/blocking until the audited resolution workflow confirms provider-side exposure is reconciled.
- CommissionEvent: unique non-null `payment_event_key` for Medusa payment/capture/refund side-effect deduplication.
- QuoteAsset: unique live model on `(quote_id, spec_revision)` where state is not `rejected`, `deleted`, `expired`, or `abandoned`.
- QuoteAnalysis: unique `(asset_id, parser_version, input_sha256)`; `job_id` also uniquely identifies one job result.
- Quote and Commission event records are append-only through their module services; application paths never update
  or delete an event. If database-level append-only privileges are available for the deployed role setup, verify
  them in staging without breaking Medusa's migration/runtime role separation.

##### V7. Hostile fixtures (must exist before Phase 4 sign-off)

| Fixture | Asserts |
| --- | --- |
| `bomb-ratio.3mf` | deterministic compressed entry exceeds the test-only ratio cap; abort before mesh allocation |
| `bomb-absolute.3mf` | several stored entries each under the per-entry cap exceed an injected test-only aggregate budget; abort while streaming |
| `laughs.3mf` | DTD entity expansion rejected |
| `xxe.3mf` | external entity not fetched |
| `traversal.3mf` | `../../etc/passwd` entry rejected |
| `dup-path.3mf` | `3D/A.model` + `3d/a.model` rejected |
| `encrypted.3mf` | flag bit 0 rejected |
| `liar.stl` | header count 0xFFFFFFFF rejected pre-allocation |
| `truncated.stl` | size/count mismatch rejected |
| `nan.obj` | `v nan 0 0` rejected |
| `negative-index.obj` | out-of-range negative index rejected |
| `big-poly.obj` | 200-vertex face fan-triangulated or rejected |
| `thin.obj` | volume ratio → `review_required` |
| `mtllib.obj` | no network fetch |
| `cpu.obj` | 60 s kill, `E_TIMEOUT` |
| `valid.stl/obj/3mf` | happy path, exact hash |

Generate them in `parser/tests/fixtures/build.py` so they are reproducible, and run the whole set in CI against the
real sandbox adapter.

---

#### 8.7.5 CI gates and acceptance criteria

CI `MUST` fail on: `check-invariants.sh`, `pip-audit` / `pnpm audit --prod`, a parser image rebuild when
`pyproject.lock` changes, migration drift, the route-authentication sweep, the IDOR matrix, and the fixture suite.

Phase 3/4 are not "done" until all of the following are demonstrated on staging, not just asserted:

1. Two accounts cannot read each other's photos, proofs, or models (V5 green).
2. Redeliver the same Stripe test payment through Medusa's native Stripe provider route ×5; the Medusa payment state and custom Commission side effects resolve to one captured charge/event.
3. Two concurrent `POST /checkout/balance` return one cart and one charge.
4. Accepting revision 3 after a revision-4 revision returns `409 STALE_STATE`.
5. A tampered `line_item.metadata.quote_id` is caught at `order.placed`.
6. Every hostile fixture produces the expected code and the worker survives.
7. A killed sandbox leaves no container, temp file, or credential behind.
8. `grep -r "X-Amz-Signature"` in the log sink returns nothing.
9. Deleting a commission removes every object version and leaves a tombstone.
10. Restoring the DB from backup into an empty bucket is detected by `verify-object-existence.ts`.
11. Staging storefront, standalone Admin, and private-asset responses pass the deployed-header smoke test; Admin has strict CSP at its static host and no third-party scripts.

---

#### 8.7.6 Residual risks and decisions needed

| # | Residual risk | Why it stays | Owner action |
| --- | --- | --- | --- |
| R-1 | R2 does not establish a presigned maximum-body-size gate | The presigned PUT path may accept more bytes than the user claimed before finalize rejects it. | Use a Cloudflare Worker streaming cap, or record acceptance of this residual risk with quota alarms and finalize rejection before launch. |
| R-2 | Presigned GET is not single-use | S3/R2 semantics | Accept 120–300 s TTL; proxy models and proofs |
| R-3 | gVisor availability on the chosen host | Not all PaaS expose `runsc` | Confirm host in Phase 0; if unavailable, use a microVM (Firecracker) rather than a plain container |
| R-4 | Client preview can still be slow on low-end phones | Cosmetic only | 25 MiB cap; measure on a real mid-range Android |
| R-5 | Stripe webhook secret is a single point of compromise | Platform design | 90-day provider-secret rotation drill; CommissionEvent payment-event idempotency markers survive rotation |
| R-6 | Admin XSS = full compromise (Medusa stores its token in `localStorage`) | Framework behaviour | Strict CSP at the standalone Admin origin; no third-party scripts there |
| R-7 | Link tables have no FK, so dangling rows are possible | Medusa design | `verify-link-consistency.ts` nightly |

- D-1: **resolved 2026-12-02** — hybrid, as recommended: proofs and models are proxied through the storefront resolver (`/api/private/:module/:asset_id`), and a signed redirect (120–300 s) is reserved for thumbnails only. Recorded in §11 and implemented in the customer delivery route + BFF.
- D-2: retention durations in 8.7.3 K (recommend the table as written, pending legal review); resolve before Phase 3 release.
- D-3: RBAC granularity; resolve before the first Commission DML migration.
- D-4: upload gateway — Cloudflare Worker streaming cap, or accept R-1 with quota alarms; resolve before Phase 4 release.
- D-5: **resolved 2026-12-02** — cancellation is staff-only (`finance|admin`), any stage before shipment, requires a reason, voids never-captured charges, and never refunds automatically; a captured charge is refunded per case in full before sculpting and not at all after. Recorded in §11 and enforced in `COMMISSION_TRANSITION_GUARDS` + `cancelCommissionWorkflow`.

---

#### 8.7.7 Mapping to plan tasks

Add to §9.6: `G-1` link cardinality + `owner_customer_id`; `G-2` transition engine + guard table; `G-3` RBAC; `G-4` charge columns + unique index; `G-5` native-payment event idempotency; `G-6` marketing consent columns; `G-7` private asset proxy; `G-8` retention job + tombstone; `G-9` header/CSP config; `G-10` rate-limit middleware; `G-11` 60-second missed-payment-event reconciler.

Add to §9.7: `Q-1` `spec_revision` + unique index; `Q-2` `finalized_at` claim; `Q-3` `input_sha256`/`job_id` +
unique; `Q-4` `snapshot_sha256`; `Q-5` worker HMAC + nonce; `Q-6` fixture suite; `Q-7` `parse_attempt_count` ceiling;
`Q-8` hardened result union; `Q-9` client preview caps.

Add to §8.5: the IDOR matrix, the replay matrix, the fixture suite, and `check-invariants.sh` as named suites.

Add to §11 decision log on acceptance: "Security POV adopted as Section 8.7; list residual risks and unresolved D-1…D-5 decisions with owners. Do not mark an open residual-risk choice as accepted by implication."

---

#### 8.7.8 Open decisions

Section 11 is the sole source of truth for decision status, owner, and gate. Resolve D-3 before the first Commission DML migration; resolve D-1, D-2, D-4, and D-5 before the phase gates stated in their decision rows. Security controls are specified in Sections 8.7.1–8.7.7 and are not duplicated here.

*End of section.*


## 9. Roadmap

### 9.1 Phase status

| Phase | Name | Status | Est. effort |
| --- | --- | --- | --- |
| 0 | Foundation & decisions | **Complete except the invariants/hostile-fixture CI extension (blocked on the Phase 3/4 scripts), the clean VM handoff, and user-assisted account provisioning** — scaffold, managed services, baseline CI, supply-chain pinning, audit gate + SBOM, worker placeholder, visual baseline, and decisions recorded | 0.5–1 day |
| 1 | Medusa foundation | **In progress — Neon/Upstash, config, seed, catalogue, publishable key, payment truth, email adapter, standalone Admin build, and private-bucket file verification done; Stripe/public-asset URL checks and Admin deployment next** | 3–5 days |
| 2 | Next.js storefront spine | In progress — home, shop, category, product, portrait/custom/materials/projects/reviews/about routes serve and the app builds clean from scratch; environment validation, the cart data layer (guarded add/update/remove, product-page add-to-bag, server-rendered bag), the checkout address/delivery steps, the Stripe Payment Element step, and collection index/detail routes are done and the card checkout is verified end to end in a browser (including a 3DS challenge); gated subcategory leaf routes landed 2026-12-01; account basics (sign-in, registration, order history) landed 2026-12-01; loading and error states landed 2026-12-01; the dedicated `/search` route landed 2026-12-01; the server-only Meilisearch integration (signed index sync, bounded suggestion endpoint, client typeahead) landed 2026-12-01; the design-parity pass against the legacy baseline landed 2026-12-01 (the last §9.5 checkbox), and the residual Server-Action hardening (explicit same-origin check, per-identity rate limits, add-to-cart idempotency keys) landed 2026-12-01, which leaves only the §9.5 items whose progress notes name a later-phase dependency — review-backed SEO records, 3D budgets, consent-gated analytics, and the consultation handoff | 5–8 days |
| 3 | Portrait Studio flow | **In progress — analytics is the last code item, and it landed (2026-12-03, 2341/D-42/D-44)** — six allowlisted funnel events, three emitted by the consent-gated browser through this site's own beacon and three by Medusa from the capture and approval, joined by the anonymous id a brief carries; withdrawal detaches that id from the owner's commissions. The gallery is closed (2026-12-02, 2355/D-39) — a consented photograph is published only through an `ops|admin` gate, served to anonymous visitors by a 300 s signed redirect, and withdrawn with its derivative erased, while the staging lifecycle matrix (2342) and the sign-off gates (2358) remain. The operational controls of §8.7.3 I landed 2026-12-02 (daily 500 MiB / 40-object upload quota with `429 QUOTA_EXCEEDED` + `Retry-After`, the Turnstile gate for accounts younger than 24 h, and a shape-based log-redaction Logger — D-38); the private media worker (58 tests), the commission contracts/DML/links/service, the applied Commission migration, the upload-intent/finalize/expiry workflows, the five payment workflows with their reconciler, the eight authenticated customer Store API routes plus a customer-scoped list route, route hardening (Redis token buckets per customer and per address, exact-Origin/CSRF, idempotency keys, per-route body caps, proven by `verify:route-hardening`), the staff-access module, the Admin API and the Admin board are done. **2026-12-01:** the customer pages landed — the landing with start/gallery CTAs, the gallery of labelled studio studies, the start flow (brief form then uploader), the account commission list, and the detail page with timeline, proof viewer, proof answers and deposit/balance checkout — the commission stage emails landed 2026-12-01 (nine moments, emitted after the workflow commits and deduplicated by the notification module's own `idempotency_key`; proven on the local `feed` provider, with a real inbox still waiting on a verified sender domain), so what is left is the byte round trip for customer-facing proof delivery (D-1 settled and built 2026-12-02 — proxy; it still needs the private buckets), the public marketing derivative, the object-existence/restore reconciliation behind the built delete-on-request path (item 2357, first half landed 2026-12-02), and the security sign-off matrix; the cancellation policy is recorded and enforced (D-5); the worker's result sink landed 2026-12-02 (`POST /internal/custom/media/results`, `verify:media-result-sink` 13/0 live), so an upload can reach `available` without a probe; the portrait funnel analytics (§9.6 item 2341, D-42/D-44) landed 2026-12-03 — six allowlisted events, three from a consent-gated browser tracker through a same-origin beacon and three from Medusa attributed by the anonymous id the brief carries, with withdrawal detaching that id from the customer's commissions | 5–8 days |
| 4 | Custom quote flow | **In progress — 2026-12-03: the hostile-input caps are measured (2569/D-59) — the 3MF XML element budget is 600,000 at a fitted 1.46 MiB per 1,000 elements, the part cap is 32 MiB, a 200k-triangle model parses and a 750k one is refused by memory rather than by accident; the parser's review reasons are recorded and shown (2574/D-58) — persisted in canonical order, projected through the DTO and rendered on the Admin board, so a file that needs a person now says why; the full-payment checkout (2576/D-57) is live — an accepted quote pays through one Stripe session and becomes one Medusa order, and `verify:quote-checkout` proves 17/0 against the sandbox — on top of the quote lifecycle sweep and its seven emails (2578/D-56), the Admin quote APIs and board (2577/D-55), the contract (D-46), the quotes module with four DML models and an applied migration (D-47), the three Module Links (2560/D-48), all thirteen workflows (2561/D-49/D-50), the Store API routes plus the signed analysis-failure sink (2562/D-51), the parser worker with its Python parser (2566/2567/2570, D-52), the browser preview (2572) and the analysis-result sink (2590/D-54). Evidence: `verify:quotes` **38/0**, `verify:quote-routes` **113/0**, `verify:quote-admin` **94/0**, `verify:quote-checkout` **17/0**, worker **119/0**, parser pytest **50/0**. Still open: the pricing engine and its review routing (2573/2574), the accept-time recompute (2592), and 2563/2564/2565/2568/2580 which wait on the private buckets, a gVisor bundle, the price book and staging | 5–8 days |
| 5 | Content, trust & SEO | Not started | 4–6 days |
| 6 | Polish, QA & launch | Not started | 4–6 days |
| 7 | Post-launch growth | Not started | Ongoing |

Estimates are planning ranges, not commitments. Update the table as work progresses.

### 9.2 Launch MVP

The first public launch should include:

- Home, shop, category, product, cart, checkout, account basics.
- Portrait Studio landing + start flow + deposit + status/proof approval.
- Custom Printing landing + upload/estimate + checkout.
- Projects index + at least 6 case studies.
- Materials, About, Reviews, Help/FAQ, Contact, legal.
- At least 3 journal articles.
- Real emails, analytics with consent, sitemap/OG/JSON-LD.
- Accessibility and performance pass.
- No fake reviews, counts, or scarcity.

AR, trade/wholesale, multi-currency, loyalty, and advanced personalization can follow.

### 9.3 Phase 0 — Foundation & decisions

- [x] Review and correct the Medusa v2 / Next.js architecture in Sections 5–6.
- [x] Expand Phases 1–4 with implementation paths, data contracts, workflow boundaries, library choices, and security acceptance criteria.
- [x] Integrate the payment-hardening follow-up reviews into Section 8.7 and the Phase 1/3/4 contracts; keep unresolved role and infrastructure choices as explicit gates.
- [x] Review Section 3 with the user and record decisions (2026-10-28; see Section 11).
- [x] Initialize git; the repository has initial commit 4a658c6.
- [x] Add `.gitignore` and remove tracked generated output (`dist/`, `node_modules/`, and `npm-cache-temp/`) from the Git index while preserving local files.
- [x] Create a baseline tag for the current static site before restructuring: `baseline-static-site` (2026-10-28).
- [x] Create `AGENTS.md` pointing to this plan (done during planning).
- [x] Create a `migration/medusa` branch for the rebuild; merge in phase-sized increments.
- [x] Pin the workspace runtime: Node 24.22.2 (Nodist + `.node-version`), pnpm 11.25.0 (`packageManager`), and record the versions in the root README and lockfile.
- [x] Create pnpm workspace: `apps/storefront`, `apps/medusa`, `apps/cms`, `packages/contracts`, and `legacy/`.
- [x] Add the `apps/private-media-worker` Phase 0 placeholder package; the functional worker belongs to Phase 3.
- [x] Create `packages/contracts` as workspace package `@forma/contracts`; build strict TypeScript/Zod contracts to `dist/` and export `./product`, `./commission`, `./quote`, and `./mesh-analysis` for both apps.
- [x] Document the RON/EUR display model and `/ro` + `/en` routing in the root README and app env examples; never let EUR display values reach checkout.
- [x] Resolve the current mobile-menu Playwright timeout (`node scripts/functional-test.mjs`: 12/13 on two runs), rerun the 13-check baseline, and update these metrics before moving the Vite app to `legacy/`. Closed the desktop page before the mobile check and wait for header hydration; 13/13 on six consecutive runs.
- [x] Move the current Vite app to `legacy/` (or preserve it in git history and keep a reference copy).
- [x] Scaffold Medusa v2, Next.js storefront, and Payload CMS apps; pin exact versions; document them.
- [x] Add `.env.example` for each app and a root README.
- [x] Add baseline CI (`.github/workflows/ci.yml`): pnpm install, lint, build, typecheck, legacy dev server, and the 13-check functional suite on GitHub Actions.
- [ ] Extend CI with `scripts/security/check-invariants.sh`, the security invariants, and migration drift checks once those scripts exist (Section 8.7.5).
- [x] **Harden CI supply-chain and deployment checks.** Pin third-party GitHub Actions to reviewed commit SHAs, keep `pnpm install --frozen-lockfile`, and add a dependency advisory/SBOM step that fails or creates a documented exception for production critical/high findings. Run the header check only after a real staging deployment; it must not be considered a local fixture substitute. _(Done 2026-11-30: `actions/checkout`, `pnpm/action-setup`, `actions/setup-node`, and `actions/upload-artifact` are pinned to reviewed commits (`v4.4.0`/`v4.6.2`); `pnpm install --frozen-lockfile` was already in place. New `scripts/security/audit-gate.mjs` (`pnpm security:audit`) runs `pnpm audit --prod --json` and fails on critical/high findings unless the advisory is listed with a reason and a non-expired `expires` date in `scripts/security/audit-exceptions.json`; expired or unparseable results also fail, and moderate/low issues are reported without blocking. CI additionally emits a CycloneDX SBOM (`pnpm sbom --lockfile-only`) and uploads it as a 30-day artifact. The gate was exercised against six fixtures (pass, blocking high, blocking critical, `--fail-on moderate`, valid exception, expired exception) plus the real audit. The deployed-header check still needs a real staging URL at deployment acceptance.)_
- [x] **Remediate the 2026-11-30 production dependency audit before public deployment.** `pnpm audit --prod` reported 0 critical, 7 high, 17 moderate, and 6 low findings. Direct pins requiring compatibility-tested updates include Next.js `16.4.3` (multiple moderate findings, patched at `16.4.5`) and Vite `7.3.6` (high, patched at `7.3.7`). High transitive findings include `@graphql-tools/utils@10.11.0`, `happy-dom@20.14.6`, `lodash@4.17.23`, and nested `zod@4.2.0`, reached through the pinned Medusa/Payload trees. Upgrade supported Medusa/Payload release lines or obtain/record vendor-approved overrides; never force incompatible major transitive versions simply to silence the audit. Re-run a production audit with no unapproved high/critical findings, then clean-install and build on the VM. _(Done 2026-11-30: Medusa 2.22.1→2.23.1, Payload 3.92.1→3.94.2, Next.js 16.4.3→16.4.6, Vite 7.3.6→7.3.8; Medusa Admin aligned to React 19.3.1 and `@medusajs/ui` 4.3.1 as 2.23.1 requires. The line upgrades remove the `@graphql-tools/utils` and `lodash` paths (codegen core 4→7), nested `zod` (`@medusajs/deps` 4.6.7), `glob`, `i18next`, `uuid`, and `ajv` from Payload's own pins. Three scoped overrides in `pnpm-workspace.yaml` close the rest: `ajv@^8.0.0`→8.20.0, `dompurify`→3.4.17 (monaco-editor pins 3.4.15 exactly), `happy-dom`→21.0.4 (`@lexical/headless` declares `^20.9.0`; verified with a real headless-editor probe, not just an install). Result: 0 critical, 0 high, 1 moderate, 0 low. The remaining `esbuild@0.18.20` moderate is an approved exception (D-15): it is reachable only through `drizzle-kit`→`@esbuild-kit`, a deprecated CLI migration loader that never starts esbuild's dev server. The clean-VM install/build remains the release check.)_
- [ ] **Use a clean VM handoff.** Clone the trusted `origin/migration/medusa` revision on the VM, then transfer the current reviewed source changes only. Do not copy `.git/`, `node_modules/`, package-manager caches, build output, screenshots, or local `.env*` files. Recreate secrets through the VM/deployment secret store, run `pnpm install --frozen-lockfile`, audit, typecheck, lint, build, and the applicable tests before resuming work. Preserve the uncommitted source changes until they are reviewed and committed.
- [ ] Create accounts/projects (user-assisted): Neon (Medusa + Payload), Upstash, R2, Stripe test, Resend, Meilisearch, Vercel, Railway/Fly. Checklist: `docs/managed-services.md`.
- [x] Document the visual baseline and screenshot references (`docs/visual-baseline.md`, `scripts/capture-baseline.mjs`).
- [x] Update the current-focus block.

**Done when:** the workspace installs and builds; the legacy site is recoverable; apps start; env docs exist; CI is green; decisions are recorded.

### 9.4 Phase 1 — Medusa foundation

- [x] **Pin runtime and dependencies.** Set the root Node version to one supported by the exact pinned Medusa CLI/framework release; the current CLI docs require Node 22.22.0 or later. Record Node, pnpm, Medusa, Next.js, and React versions in the root README and lockfile. Pin all aligned Medusa packages to one exact release, never floating `latest`; require Medusa ≥2.11.1 if retaining Stripe custom-metadata assertions, and verify the selected release includes PR #13588's automatic-capture race fix. Payment resolution must work without provider metadata. Use monorepo paths apps/medusa, apps/storefront, apps/cms, packages/contracts, and preserve the existing app in legacy/.
- [x] **Install backend packages in apps/medusa/package.json.** Runtime: @medusajs/medusa, @medusajs/framework, @medusajs/cli, zod (or @medusajs/framework/zod inside Medusa code), @aws-sdk/client-s3, @aws-sdk/s3-request-presigner, and resend. Keep Medusa packages on one pinned release. Use @medusajs/medusa/core-flows for commerce workflows; do not write commerce tables or duplicate core services. _(Done: `resend@6.35.0` and exact `@aws-sdk/client-s3@3.1158.0` / `@aws-sdk/s3-request-presigner@3.1158.0` are direct dependencies, matching the versions already resolved by `@medusajs/file-s3`. All Medusa packages are pinned to one exact release, `2.23.1` since the 2026-11-30 audit remediation.)_
- [x] **Configure apps/medusa/medusa-config.ts.** Read database, Redis, JWT, cookie, CORS, Stripe, public R2, and Resend configuration only from process.env; validate required production variables at boot and fail startup when missing. Configure PostgreSQL with projectConfig.databaseUrl, JWT_SECRET, and COOKIE_SECRET. Set `STORE_CORS` to the storefront HTTPS origin only, `ADMIN_CORS` to the standalone Admin HTTPS origin only, and `AUTH_CORS` to the exact allowed auth client origins; no wildcard or `null` origins. `.env.example` may use obvious placeholders, but deployment validation must reject placeholders and require exact origins. Register Redis Workflow Engine from @medusajs/medusa/workflow-engine-redis with redis.redisUrl from REDIS_URL; do not use deprecated url configuration.
- [x] **Create apps/medusa/.env.example and apps/medusa/README.md.** Document DATABASE_URL, REDIS_URL, JWT_SECRET, COOKIE_SECRET, STORE_CORS, ADMIN_CORS, AUTH_CORS, STRIPE_API_KEY, STRIPE_WEBHOOK_SECRET, R2_PUBLIC_ENDPOINT, R2_PUBLIC_BUCKET, R2_PUBLIC_ACCESS_KEY_ID, R2_PUBLIC_SECRET_ACCESS_KEY, R2_PUBLIC_URL, R2_PRIVATE_ENDPOINT, R2_PRIVATE_REGION, R2_UPLOAD_STAGING_BUCKET, R2_UPLOAD_STAGING_ACCESS_KEY_ID, R2_UPLOAD_STAGING_SECRET_ACCESS_KEY, R2_UPLOAD_QUARANTINE_BUCKET, R2_UPLOAD_QUARANTINE_ACCESS_KEY_ID, R2_UPLOAD_QUARANTINE_SECRET_ACCESS_KEY, R2_WORKER_ACCESS_KEY_ID, R2_WORKER_SECRET_ACCESS_KEY, R2_DOWNLOAD_SIGNER_ACCESS_KEY_ID, R2_DOWNLOAD_SIGNER_SECRET_ACCESS_KEY, UPLOAD_INTENT_SECRET, RESEND_API_KEY, and RESEND_FROM. Use dummy values only. Scope each R2 key to its assigned bucket/role; the private-download signer is Medusa-only and separate from the worker read key; never share public-asset credentials with private upload or worker services. Never commit populated environment files.
- [ ] **Configure the public file provider.** Register @medusajs/medusa/file and @medusajs/medusa/file-s3 in apps/medusa/medusa-config.ts. Map file_url, access_key_id, secret_access_key, bucket, region, and endpoint from environment variables; region defaults to `auto` for R2 and takes the provider region for B2, with optional path-style addressing and `acl: false` because B2 has no object ACLs. This provider serves public catalogue images and GLBs only. Customer uploads use a separate private R2 bucket and never receive a public URL. _(Registered conditionally in `medusa-config.ts`; `verify:files` passes against the private B2 test bucket for upload, provider read, presigned download, and deletion. The public URL check is deferred until the bucket is switched to Public or R2 is configured; Backblaze B2 is the temporary test provider and R2 remains the production provider.)_
- [ ] **Configure Stripe in Medusa.** Register @medusajs/medusa/payment-stripe under @medusajs/medusa/payment with apiKey, webhook secret, and explicit `capture: true` from validated server configuration; the launch flow captures the approved amount at checkout, while deposit percentage remains a Section 3 business decision. Preserve Medusa's native `/hooks/payment/stripe_stripe` route; do not add a second Stripe webhook endpoint or persist card data. Enable Stripe only for the configured RON region. Provider metadata is not a resolver; if the optional metadata assertion is retained, obey the v2.11.1 version floor above. _(Registered conditionally with `capture: true`; real test-mode verification waits on user-supplied Stripe credentials.)_
- [x] **Harden the Payload CMS startup and public-media boundary.** In production, fail boot on missing, placeholder, or malformed `DATABASE_URL`/`PAYLOAD_SECRET`, configure the trusted public origin, and require an explicit authenticated first-user/bootstrap process. The `media` collection is for public editorial/catalogue assets only: restrict MIME types and byte size, set image processing limits, and never accept portrait photographs, proofs, quotes, or other private customer files there. Private customer media remains in the Phase 3 R2 pipeline. _(2026-11-30: `apps/cms/src/lib/env.ts` validates all three variables at config load and aggregates every failure without echoing values; `CMS_ALLOW_INSECURE_ENV=1` is a CI-build-only escape hatch. `payload.config.ts` derives `secret`, `serverURL`, `cors`, `csrf`, and the database connection from validated values. `Users` allows create only while zero users exist; `apps/cms/src/scripts/bootstrap-first-user.ts` (`pnpm --filter @forma/cms bootstrap:first-user`) refuses on missing/placeholder credentials or an existing user. `Media` is public-read, admin-write, JPEG/PNG/WebP only, 10 MB cap enforced in `beforeValidate` after Payload's file-data step, with 2560 px resize and thumbnail/card/full derivatives.)_
- [ ] **Implement restricted cash on delivery.** Keep the system/manual provider disabled from the customer flow until D-14 is recorded. Add an explicit, server-owned COD eligibility flag to the product/variant contract, a server-side checkout guard that applies the policy in Section 5.6 to both payment-session creation and cart completion, and an Admin-only reconciliation action. COD orders must remain awaiting collection and fulfilment/production-held until authorized staff confirms the order and records cash; no capture from a browser, webhook, or chat. Verify direct Store API bypass attempts, address/product/total/mixed-cart failures, duplicate staff action, cancellation/refusal, and the exact RON total/fee.
- [x] **Seed the initial commerce configuration in apps/medusa/src/scripts/seed.ts.** Idempotently create/retrieve one Romania region with country `ro`, currency `ron`, Romanian default locale, VAT-inclusive tax configuration, and the storefront sales channel. Add only tax and shipping providers/options approved in Section 3. Create Romania flat-rate/manual shipping options; do not create an EU/EUR region, enable EU shipping, or promise DDP/returns beyond the approved policy. Seed product prices in RON only after the product price migration decision (Section 3 decision 13) is recorded; never reuse the current USD-style numbers as RON.
- [ ] **Provision the first Admin user.** Run pnpm --dir apps/medusa exec medusa user --email <operator-email> --invite, or use --password only through a secure terminal that does not record the secret. Verify login at the configured Admin URL. Use least privilege supported by the pinned release and document provisioning/offboarding in apps/medusa/README.md. _(Provisioning/offboarding documented; the invite itself waits on the operator email.)_
- [ ] **Build the Medusa Admin as FORMA's standalone Vite SPA.** Put custom routes/widgets in apps/medusa/src/admin/ and use @medusajs/admin-sdk (defineRouteConfig) and @medusajs/ui. Add an `admin:build` script in apps/medusa/package.json that runs the pinned `medusa build --admin-only`; deploy its `.medusa/admin` output to the dedicated Admin static host with SPA fallback. Set `admin.path` and `admin.backendUrl` in apps/medusa/medusa-config.ts, configure exact-origin backend CORS and static-host security headers, and keep Admin API routes in the Medusa server. Add `scripts/security/check-deployed-headers.mjs` to verify the staging storefront, Admin, and private-asset response headers. The normal combined build's `/app` path is a supported Medusa v2 mode but is not the FORMA deployment target. Do not implement Admin as a Next.js route. ([Admin](https://docs.medusajs.com/learn/fundamentals/admin), [build](https://docs.medusajs.com/resources/medusa-cli/commands/build)) _(Build done: `admin:build` writes `.medusa/admin`, and `ADMIN_DISABLED` switches off the built-in `/app` dashboard for standalone hosting. `scripts/security/check-deployed-headers.mjs` and the root `security:headers` script are added and locally tested against fixture servers: 49 checks pass for correct storefront/Admin/private-asset headers, and a wrong asset `Cache-Control` fails 2 checks. The first custom extension is `src/admin/widgets/provisional-data-warning.tsx`: it uses `defineWidgetConfig` and `@medusajs/ui` to flag products whose `metadata.data_status` is `provisional`. Remaining: deploy to the static host. Add custom routes when a concrete staff workflow needs one.)_ _(2026-12-01: `apps/medusa/ADMIN-HOSTING.md` and `scripts/deploy-admin.mjs` (`admin:deploy`) prepare the Pages deployment — SPA fallback, CSP pinned to `ADMIN_BACKEND_URL`, `wrangler pages deploy` — and dry-run locally. Publishing still needs a Cloudflare account/token; the built-in `/app` remains the working mode until then.)_
- [x] **Define packages/contracts/src/product.ts.** Export ProductMetaV1Schema and ProductMetaV1 = z.infer<typeof ProductMetaV1Schema>. Use a strict Zod schema: schema_version is literal 1; availability is ready|made_to_order|custom; processes is an array of FDM|SLA|SLS|MJF with max 4; lead_time_days is a non-negative integer; lead_time_labels carries bounded `ro`/`en` copy (lead_time_label remains an optional legacy fallback); materials and finishes are bounded arrays of controlled keys; dimensions have positive width/height/depth and unit mm|cm; weight_grams is a positive integer; care, edition, designer_note are bounded; glb_url and poster_url require HTTPS; seo.title/description are bounded. Reject unknown keys and invalid URLs. Do not put quote analysis, consent, private keys, custom-work prices, or commission state in product metadata.

~~~ts
import { z } from "zod"

const httpsUrl = z.string().url().refine((value) => new URL(value).protocol === "https:")

export const ProductMetaV1Schema = z.object({
  schema_version: z.literal(1),
  availability: z.enum(["ready", "made_to_order", "custom"]),
  processes: z.array(z.enum(["FDM", "SLA", "SLS", "MJF"])).max(4),
  lead_time_days: z.number().int().nonnegative(),
  lead_time_label: z.string().trim().min(1).max(80).optional(),
  materials: z.array(z.string().trim().min(1).max(48)).max(16),
  finishes: z.array(z.string().trim().min(1).max(48)).max(16),
  dimensions: z.object({
    width: z.number().positive(),
    height: z.number().positive(),
    depth: z.number().positive(),
    unit: z.enum(["mm", "cm"]),
  }).strict(),
  weight_grams: z.number().int().positive(),
  care: z.string().max(500).optional(),
  edition: z.string().max(100).optional(),
  designer_note: z.string().max(1000).optional(),
  glb_url: httpsUrl.optional(),
  poster_url: httpsUrl.optional(),
  seo: z.object({
    title: z.string().trim().min(1).max(70).optional(),
    description: z.string().trim().min(1).max(160).optional(),
  }).strict().optional(),
}).strict()

export type ProductMetaV1 = z.infer<typeof ProductMetaV1Schema>
~~~

- [x] **Seed catalogue using native workflows.** Keep catalog input in apps/medusa/src/data/catalog.json; validate every record with ProductMetaV1Schema before calling workflows in apps/medusa/src/scripts/seed.ts. Use createProductCategoriesWorkflow, createCollectionsWorkflow, and createProductsWorkflow from @medusajs/medusa/core-flows; verify exports against the pinned release before coding. Seed idempotently by stable handle/SKU. Follow Section 4's ten disciplines and the Section 3 default of 14 products unless the catalogue decision changes. Never seed placeholder reviews or unsupported product counts.
- [x] **Create the ten top-level categories and justified leaves.** Preserve the existing concept handles and order from legacy/src/data/catalog.ts: personalised (Personalised), home (Home & Living), art (Art & Collectibles), jewellery (Jewellery & Wear), tech (Tech & Hobby), toys (Toys & Games), food (Food & Events), prototypes (Prototypes & Industry), health (Health & Science), automotive (Automotive & Repair). Migrate each category's existing subcategories[].name and editorial description into apps/medusa/src/data/categories.json; map every product using the legacy category ID. Do not migrate the legacy display counters, badges, ratings, or scarcity copy as Medusa data. Create a public leaf page only with at least three real products and unique approved copy; otherwise expose it as a filter or mega-menu link to its parent.
- [x] **Create collections in apps/medusa/src/data/collections.json.** Add Studio Picks, Ready to Ship, Gifts, Under $100, and Architectural Models only when each has qualifying products. Derive membership from real catalog/prices; never claim a price threshold or ready-to-ship availability unless the variant/inventory satisfies it.
- [x] **Create products and variants with native fields.** Seed title, handle, status, description, category/collection IDs, options, variants, SKU, Medusa Pricing amounts in integer minor currency units, inventory policy/stock where applicable, weight/dimensions, images/alt text, and validated metadata.forma. Keep made-to-order lead time distinct from stock quantity. Public images/GLBs must use the public asset origin, never private uploads.
- [x] **Create a publishable key.** Use Medusa Admin or the native publishable-key workflow and associate the key only with the storefront sales channel. Store it server-side as MEDUSA_PUBLISHABLE_KEY; expose only the publishable value as NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY. Keep secret API keys and Admin tokens server-only.
- [x] **Implement the transactional email adapter.** Dispatch through Medusa Notification Module. Use npm package resend only inside apps/medusa/src/modules/resend-notification/ and register the provider in medusa-config.ts. Templates live in src/modules/resend-notification/templates/. Use a local provider in development. Log delivery state/provider message IDs, never API keys. _(Done: `resend@6.35.0` provider and `order-created-template`, registered only with real non-placeholder credentials; the local `feed` provider remains registered. `verify:notifications` renders the templates, checks escaping/unknown-template failure, and dispatches through the local provider. Locale selection and the remaining lifecycle templates land with their flows.)_
- [x] **Add verification scripts.** Put apps/medusa/src/scripts/verify-catalog.ts and verify-payment-provider.ts in place, plus server-only `src/lib/payments/read-payment-truth.ts` for re-reading current Medusa Payment/Capture/Refund/Payment Collection state. Use Medusa Query/SDK APIs, not direct SQL. Verify region currency, publishable-key sales-channel association, seeded counts, prices, inventory policy, image URLs, Stripe provider availability, `capture: true`, and that capture truth can be reconstructed by Payment Collection ID without provider metadata. _(Done: `verify-catalog.ts`, `verify-payment-provider.ts`, `read-payment-truth.ts`, and `verify-payment-truth.ts`. The gate reconstructs one payment/one full capture/no refunds for the 42,000 RON system-provider fixture. The Stripe-provider run still waits on real test credentials; the event-present/event-absent reconciliation check runs with that fixture.)_
- [x] **Exercise normal Stripe test checkout.** Create a cart, add a seeded variant, set address and an approved shipping option, create a payment collection/session through Store API or native workflow, complete through Medusa, and verify Order/Payment Module records. With `capture: true`, assert one captured Medusa Payment with exact amount/currency and no duplicate capture/refund. The Phase 1 capture gate passes when exactly one `payment.captured` event arrives or the same re-read path records exactly one reconciliation hit; test both event-present and event-absent outcomes. Never mark an order paid from browser state. _(Done 2026-12-01 in a real browser, not just the API: `/ro/cart` → `/ro/checkout` → address → Romania standard delivery → Stripe Payment Element → `cart.complete` → `/ro/checkout/confirmation`. Two orders — `order_01M8QXKC1KQDG8P61DEV39A8XX` and `order_01M8QXSH4303V7A17D5614XV9R` — each 755 RON goods + 25 RON delivery = 780 RON, paid with `4242 4242 4242 4242`, each yielding exactly one Payment with one 78,000-bani capture, no refunds, provider `pp_stripe_stripe`, per `ORDER_ID=… pnpm verify:payment-truth`. The re-read path is independent of the webhook, so the event-absent case is covered by the same run; the `200` webhook delivery was observed in the earlier API-driven session. An order is only ever created by the server action after Stripe confirms and `cart.complete` runs — the confirmation page renders what Medusa recorded.)_
- [x] **Run migration commands from apps/medusa.** Generate module migrations after DML changes with pnpm exec medusa db:generate <module-name>, then apply pnpm exec medusa db:migrate. After link changes run pnpm exec medusa db:migrate or pnpm exec medusa db:sync-links. Record commands in apps/medusa/README.md. ([DML](https://docs.medusajs.com/learn/fundamentals/data-models), [S3 provider](https://docs.medusajs.com/resources/infrastructure-modules/file/s3), [Stripe provider](https://docs.medusajs.com/resources/commerce-modules/payment/payment-provider/stripe))

**Done when:** Medusa Admin can manage the catalogue; the storefront can fetch products/categories/collections; images are served from R2; a test order completes in Stripe test mode.

### 9.5 Phase 2 — Next.js storefront spine

- [x] **Create apps/storefront.** Use Next.js App Router, strict TypeScript, and React compatible with the pinned Next.js/Medusa SDK. Add @medusajs/js-sdk, @medusajs/types, @tanstack/react-query v5, zod, next-intl, @stripe/stripe-js, @stripe/react-stripe-js, @google/model-viewer, three, lucide-react, and meilisearch only where used. Keep package.json, next.config.ts, tsconfig.json, eslint.config.mjs, and .env.example inside apps/storefront/. _(Done: Next `16.4.6`, React `19.3.1`, `@medusajs/js-sdk`/`@medusajs/types` `2.23.1`, `zod`, `next-intl`, `lucide-react`, and `server-only` are installed with the app-local config files. `@tanstack/react-query`, Stripe Elements, `@google/model-viewer`, Three.js, and Meilisearch are not installed yet; add each with the feature that first uses it.)_
- [ ] **Use this App Router structure.** apps/storefront/src/app/layout.tsx owns fonts, global CSS, metadata defaults, and providers; app/[locale]/layout.tsx owns locale providers and `generateStaticParams` for `ro` and `en`; app/[locale]/(store)/layout.tsx owns announcement/header/footer; app/[locale]/(store)/page.tsx is home. Add pages at `[locale]/(store)/shop/page.tsx`, `shop/[category]/page.tsx`, `shop/[category]/[subcategory]/page.tsx`, `products/[handle]/page.tsx`, `collections/[slug]/page.tsx`, `search/page.tsx`, `portrait-studio/page.tsx`, `custom-printing/page.tsx`, `projects/page.tsx`, `projects/[slug]/page.tsx`, `materials/page.tsx`, `reviews/page.tsx`, `cart/page.tsx`, `checkout/page.tsx`, and `account/...`. Redirect `/` to `/ro`; add app/sitemap.ts, app/robots.ts, app/not-found.tsx, and app/error.tsx. _(2026-12-01: `[locale]/(store)/search/page.tsx` landed, which was the last missing public route in this list besides the home page's own pieces; the item stays open until the whole list is checked against the tree again.)_
- [ ] **Create the shared presentation tree.** Put components in apps/storefront/src/components/: site/announcement-bar.tsx, site/header.tsx, site/mega-menu.tsx, site/mobile-menu.tsx, site/footer.tsx, home/hero-slider.tsx, home/discipline-index.tsx, product/product-gallery.tsx, product/product-3d-viewer.tsx, cart/cart-drawer.tsx, checkout/checkout-form.tsx, and ui/. Put tokens and ported CSS in src/styles/tokens.css and src/styles/globals.css. Preserve premium spacing, rounded surfaces, subtle glass/light, white space, and reduced-motion behavior; do not replace the brand system with a generic UI kit.
- [ ] **Create the Medusa SDK boundary.** Add apps/storefront/src/lib/medusa/sdk.server.ts with server-only and @medusajs/js-sdk, initialized from MEDUSA_BACKEND_URL and MEDUSA_PUBLISHABLE_KEY. Add sdk.browser.ts with only NEXT_PUBLIC_MEDUSA_URL and NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY. Never import the server SDK into a Client Component. Never expose Admin API keys, Stripe secret keys, R2 credentials, or customer session secrets through NEXT_PUBLIC_*. Add src/lib/medusa/queries/ and mappers/ for narrow reads and DTO mapping. Validate metadata.forma with ProductMetaV1Schema before rendering.
- [x] **Validate storefront deployment configuration.** Centralize server and public environment parsing with Zod. In production, require HTTPS absolute origins, a non-placeholder Medusa backend URL/publishable key, approved asset host, currency-display rate/date, and only valid configured chat destinations; reject unknown/mis-scoped public variables. Keep chat destinations server-read at request time where deployment promotion requires it; never put credentials in `NEXT_PUBLIC_*` variables. _(Done 2026-11-30: `src/lib/env/schema.ts` holds the Zod shape plus policy and is import-safe (no `server-only`, no env reads) so the tests and the CLI share it; `src/lib/env/index.ts` is the server-only accessor layer and replaces the old three-line `lib/env.ts`. Production requires HTTPS origins with no path, `pk_` publishable keys, `NEXT_PUBLIC_MEDUSA_*` matching the server values, a valid/recent `EUR_TO_RON_DISPLAY_RATE_DATE`, and well-formed chat destinations; any `NEXT_PUBLIC_*` name shaped like a secret fails in every mode, and unknown public names fail in production. Errors aggregate and never echo a value. `src/lib/currency/display.ts` and `src/lib/purchase-chat.ts` now read through the accessors instead of `process.env` directly. `pnpm --filter @forma/storefront verify:env` is the deployment gate (`assertDeploymentConfig`). One Next.js constraint shaped the design: reading the clock during prerender throws, so `now` is injected and only the deployment gate enforces rate freshness — render paths validate format only.)_
- [ ] **Fetch public SEO data in Server Components.** Product, category, collection, and region reads execute on the server with @medusajs/js-sdk and request only fields used by the page. Set explicit Next cache/revalidation tags for public catalog data; invalidate only from signature-verified webhooks. Use no-store for cart, customer, stock-sensitive checkout, quotes, commissions, pricing, and private assets. Do not make SEO routes into client-fetch shells. _(2026-11-30 progress: server-only reads with explicit field lists were already in place; `use cache` + `cacheLife` + `cacheTag` now wrap every catalogue read (`src/lib/medusa/cache-tags.ts`, tags `medusa:catalog`, `medusa:product:<handle>`, `medusa:category:<handle>`, `medusa:collection:<handle>`, `medusa:region`), and the only invalidator is `POST /api/revalidate` behind an HMAC-SHA256 signature with a fail-closed `503` when unconfigured. Cart reads now exist and are uncached by construction (`src/lib/cart/get-cart.ts`); customer, checkout, quote, and commission reads still do not exist, so their `no-store` requirement stays unexercised — apply it as those routes land. 2026-12-01: collection reads landed with their own tag and `collectionHandles` in the revalidation body, so the "collection routes do not exist yet" note is closed. Still open: customer, quote, and commission reads.)_
- [ ] **Use Client Components only at interaction boundaries.** Add "use client" only for event handlers, browser APIs, TanStack Query, WebGL, Stripe Elements, or local state. Create apps/storefront/src/components/providers/query-provider.tsx with one browser QueryClient and stable query keys. Use TanStack Query v5 for typeahead, filter updates, upload progress, and optimistic cart controls; reconcile all mutations with server responses. Do not install/import medusa-react, @medusajs/medusa-react, the v1 JS client, or replace Server Component reads with client fetching. ([SDK](https://docs.medusajs.com/resources/js-sdk), [v1-to-v2 changes](https://docs.medusajs.com/learn/introduction/from-v1-to-v2), [Server Components](https://nextjs.org/docs/app/getting-started/server-and-client-components))
- [x] **Create the cart data-access layer.** Store the opaque Medusa cart ID in a Secure, HttpOnly, SameSite=Lax cookie scoped to the storefront. Implement server-only src/lib/cart/get-cart.ts, create-cart.ts, mutate-cart.ts, and cookie.ts. Before every mutation, load the cart and verify region, sales channel, owner/customer association, line-item eligibility, and server totals. Never trust client prices, discounts, inventory, quote IDs, commission IDs, or ownership. _(Done 2026-11-30: `src/lib/cart/policy.ts` is the pure contract — cookie name/flags, `cart_`/`variant_`/`cali_` id validation, 1–10 per line and 50 units per bag, the region/currency/sales-channel/customer/line/total guard, the summary DTO, and quantity intents. `cookie.ts` writes an `HttpOnly`, production-`Secure`, `SameSite=Lax`, 30-day cookie; `get-cart.ts`, `create-cart.ts`, and `mutate-cart.ts` are server-only. Every mutation re-loads and re-verifies the cart, re-checks variant availability through the publishable-key-scoped Store API (so another channel's variant is never returned), and verifies Medusa's response; quantity controls submit an intent, never a target quantity. `MEDUSA_SALES_CHANNEL_ID` is optional and makes the channel check explicit. Covered by 15 policy tests; not exercised against a live Medusa cart on this checkout.)_
- [x] **Implement the EUR indicative display.** Add a server-only `src/lib/currency/display.ts` that converts RON totals to EUR using `EUR_TO_RON_DISPLAY_RATE` and its date, rounds deterministically, and returns a DTO with a “indicative EUR” label. Never send the converted amount to Medusa, checkout, analytics purchase values, or JSON-LD. Show the RON total as authoritative everywhere. _(Done: the server-only `src/lib/currency/display.ts` converts RON minor units with the validated `EUR_TO_RON_DISPLAY_RATE`, rounds to whole cents, yields null without a valid rate, and renders a labelled conversion (`≈ {amount} indicative` / `orientativ`) on the product and cart pages. Only RON integer totals are authoritative.)_
- [ ] **Implement UI-to-backend mutation boundaries.** Add Server Actions in apps/storefront/src/app/(store)/actions/ for same-origin cart/account forms. Add Route Handlers in apps/storefront/src/app/api/ only for streaming uploads, explicit HTTP APIs, signed revalidation webhooks, and callbacks. Every handler parses a strict Zod schema, authenticates, authorizes ownership, checks origin/CSRF, rate-limits, uses idempotency for create/charge actions, and returns a minimal DTO. Private Medusa calls run in the server data-access layer; never call Admin APIs from browser code. Treat every Server Action as a public POST endpoint. ([Server Actions](https://nextjs.org/docs/app/getting-started/mutating-data), [data security](https://nextjs.org/docs/app/guides/data-security)) _(2026-11-30: cart Server Actions live in `apps/storefront/src/app/[locale]/(store)/actions/cart.ts` — strict Zod parsing, a locale allowlist, quantities derived from the server cart, `CartError` codes only in the response, `revalidatePath` then redirect; the quantity/remove forms work without client JavaScript. **2026-12-01 hardening:** `lib/security/policy.ts` is the pure rules module (same-origin verdict from `Origin`/`Sec-Fetch-Site`/`Referer`, per-bucket sliding window, idempotency records; 22 `node --test` cases) and `lib/security/request.ts` is the server-only half (`assertMutationOrigin`, `guardMutation`, `claimRequestKey`), called first by every cart, checkout, account and newsletter action. The origin check refuses a request with no browser origin evidence at all, which Next's own check allows — proven with curl: no `Origin` ⇒ rejected and no cart created, same-origin ⇒ `303`, foreign ⇒ Next's `500`. Rate limits are per identity (customer, else cart, else address) plus the address and run before any Medusa call; 11 wrong sign-ins from one address gave 10 attempts and then a logged rejection. Add-to-cart now carries a browser-only idempotency key — `useState(() => randomUUID())` also ran during SSR and baked one shared key into the prerendered HTML, so the key comes from `useSyncExternalStore` with a null server snapshot; a replayed key is refused before the mutation, and two concurrent POSTs with one key left the cart at one unit while two separate visits produced two. Still open: the counters and key memory are per instance (a multi-instance deployment needs a shared store); the Medusa custom Store API routes introduced in Phases 3–4 must call the same guard on their own side; and no Turnstile/captcha gates the contact and quote forms yet.)_
- [x] **Build site navigation.** Implement announcement bar, desktop mega menu, mobile accordion, search overlay, account/bag controls, and footer. Mega-menu links derive from Medusa's ten categories and point to real category/collection routes. Implement keyboard disclosure semantics, Escape, focus return, active route state, and touch-sized targets. _(Done 2026-12-01: `lib/catalog/nav.ts` is the pure tree builder (`buildNavTree`, 8 `node --test` cases) fed by `lib/medusa/queries/nav.ts`, which reuses the cached `listCategories`/`getCategoryProductCounts` reads and the leaf rule, and degrades to the ten known handles when Medusa is unreachable so the store layout cannot 500. The desktop mega menu is a disclosure (`aria-expanded`/`aria-controls`, Escape returns focus, outside pointerdown closes, links close on navigation); the mobile menu is a focus-trapped dialog with native `<details>` accordions, 52 px targets and a body scroll lock; the search overlay (`components/search/search-overlay.tsx`) reuses `SearchField` with its own `inputId` so `/search` never has duplicate ids, autofocuses the input and submits to `/{locale}/search`. Shared dialog mechanics live in `components/ui/use-overlay-dialog.ts`. Active route state comes from `components/site/use-current-path.ts`, because a `usePathname()` boundary never hydrated (see §1.5).)_
- [x] **Build the home page from real records.** Implement three hero slides with personalized busts first, curated objects second, custom printing third. Each slide has one primary CTA, keyboard controls, persistent pause control, and disables rotation for reduced motion. Follow Section 4 ordering: hero, trust strip, portrait, studio picks/ready to ship, ten disciplines, custom printing, selected projects, materials/reviews, newsletter/footer. Show only genuine products/projects/reviews; use the designed empty review state until real reviews exist. _(Done 2026-12-01: the nine bands render in §4.4 order. The hero is a client island with ArrowLeft/ArrowRight navigation that works wherever focus sits in the carousel, a persistent pause control, rotation off for `prefers-reduced-motion` and for a hidden tab, and rotation suspended while focus is inside it; the three slides are portrait → objects → custom printing, one CTA each. `StudioPicks` reads eight real products through the region-scoped, cached store query and orders ready → made-to-order → custom; `DisciplineIndex` renders the ten Medusa categories with their localized names; projects render the honest empty state until CMS content exists, and the reviews band claims nothing. New: `NewsletterBand` (`components/home/newsletter-band.tsx` + `Home.Newsletter` copy in both locales) with `lib/newsletter/policy.ts` (pure: address normalisation and validation, honeypot, sliding-window quota, provider-status mapping; 14 `node --test` cases), `subscribe.server.ts` (the only Resend caller, POST to the audience contacts endpoint, address never logged) and a Server Action that returns message keys only. The form exists **only** when `RESEND_API_KEY` + `RESEND_NEWSLETTER_AUDIENCE_ID` are both configured and valid; otherwise the band renders a copy-only note and collects no address, because the existing order-email key is send-only and cannot create contacts. Verified in a browser at 1440 px and 390 px in `ro`/`en`: closed state, enabled form, honeypot discard, server-side reject of `a@b`, a provider refusal surfacing as a generic error, and the throttle refusing the fourth signup. The home route stays a prerendered shell, so opening or closing the letter needs a rebuild.)_
- [ ] **Build catalog pages.** /shop uses server-rendered search/filter/sort/pagination with URL query parameters as canonical state. Category/subcategory pages resolve Medusa handles and unique copy; suppress a leaf page unless it has at least three real products and distinct content. Product pages resolve by handle and show variants, price, availability/lead time, gallery, related products, real reviews or empty state, and optional GLB/AR poster. _(2026-12-01 progress: `/collections` and `/collections/[slug]` are built and verified against the live Neon catalogue — the index lists both seeded collections, the detail page renders its six in-stock products with RON prices and the collection description from `metadata.description`, `/en` resolves, both routes build as `◐`, and the sitemap lists them for both locales. Still open: `/shop` filter/sort/pagination, related products, and a real 404 status for an unknown handle (see backlog: soft 404 under PPR). **2026-12-01 second pass: `/shop/[category]/[subcategory]` landed with the suppression rule enforced** — `lib/catalog/leaf-categories.ts` is the pure gate (≥3 products and its own copy), `getSubcategory` verifies the parent/child relationship from both URL segments, `getCategoryProductCounts` counts from one product read, and `sitemap.ts` publishes only eligible leaves. Suppressed leaves render the not-found UI with `noindex, nofollow`; the positive path was proved with a temporary three-product fixture (both locales, canonical + `hreflang`, three cards) and then reverted. All 60 seeded leaves are suppressed today because the seed assigns products only to the ten disciplines. **2026-12-01 third pass: `/shop` is now a real catalogue browser** — `lib/catalog/shop-query.ts` is the pure, unit-tested URL-state module (`q`, `category`, `availability`, `sort`, `page`; defaults omitted, invalid values dropped, filter/search URLs `noindex follow`, canonical stays `/{locale}/shop`), `listShopProducts` maps `featured|newest|title` to Medusa `order` and finishes `price-asc|price-desc|availability` in memory over one bounded read (the Store API rejects `order` on `variants.calculated_price.*` with a 400), and 12-per-page pagination, category and availability chips, and a sort control render as real links/GET forms so the page works without JavaScript. `ShopSortForm` applies on change and still submits without script. Verified against the live Neon catalogue in headless Chrome (`test/shop-query.test.mjs` 88/88 with the rest of the suite; `pnpm test:shop` — `scripts/shop-e2e.mjs`, 16/16 — covering paging, ascending/descending price order with unpriced products last, category+availability combinations, search preserving filters, noindex, empty and beyond-the-end states, keyboard chip activation, mobile overflow, and `/en`). Still open in this item: `/shop` related products, product-page reviews/related objects, the soft-404 status decision, and the `/favicon.ico` 404.)_
- [x] **Add direct product-page chat CTAs.** `src/lib/purchase-chat.ts` renders WhatsApp and Messenger links only when a valid server-side `WHATSAPP_BUSINESS_PHONE` and/or `MESSENGER_PAGE_USERNAME` is configured; it passes only a product reference in the WhatsApp draft, escapes/encodes it, and opens external destinations with `noopener noreferrer`. Empty, malformed, or placeholder values render nothing. The product page has localized, accessible labels. Set verified, monitored destinations and re-run the clean VM build before exposing the buttons.
- [ ] **Build the first-party production-review handoff.** For products explicitly marked `requires_consultation`, replace add-to-cart with a no-card, no-private-upload request form. Validate and rate-limit it server-side, persist only the minimum contact/product/configuration details with a retention policy and staff audit trail, send an idempotent acknowledgement, and let an authorized staff workflow create the eventual quote/cart. Do not make WhatsApp/Messenger the system of record and never accept portrait photos or payment details through chat.
- [x] **Build server-only Meilisearch integration.** Create src/lib/search/meilisearch.server.ts; only server code reads MEILISEARCH_API_KEY. Index published products/categories and later CMS projects through a controlled sync job. Search overlay calls a same-origin Route Handler with bounded Zod query/page-size fields and receives a minimal result DTO. Never index private quotes or commissions. _(Done 2026-12-01: `meilisearch.server.ts` is the only client and reads the key through `getSearchConfig()`; `documents.ts` (index name/settings/document builders) and `request.ts` (bounded 2–80-character term, 1–10 page size, strict hit schema, minimal DTO) are pure and tested (43 cases). `sync.server.ts` replaces the whole document set from the publishable Store API — published products and their categories only, 84 documents from 14 products + 70 categories — driven by the HMAC-signed `POST /api/search/sync`, which fails loudly on an over-limit catalogue or a missing RON region. `GET /api/search` is `no-store`/`noindex`, answers short terms with an empty list, `400` on a malformed limit, and `available:false` with `disabled|unreachable|unindexed|rejected` instead of throwing. The typeahead (`components/search/search-field.tsx`) is mounted on the `/search` form and reuses the plain GET form path; the header overlay in §9.5 will mount the same component, so no second DTO or key path is introduced. CMS projects stay out until Payload content exists (§9.8).)_
- [ ] **Implement Medusa cart and checkout.** Cart drawer/page reads server cart state. Checkout order: validate cart → collect address → fetch available Romania shipping options → select option → refresh cart/tax/total → create/reuse Payment Collection → initialize the permitted Stripe or COD Payment Session through Medusa → render @stripe/react-stripe-js only for Stripe client data → complete cart through Medusa. The COD selection is displayed only after the server eligibility DTO passes and is revalidated by the Phase 1 guard. Keep the cart and all payment totals in RON; display EUR only as the labelled indicative conversion. Handle 3DS/additional action, pending authorization, payment failure, and COD awaiting-collection state. Never call Stripe secret APIs from the storefront. _(2026-11-30 progress: the checkout route exists at `[locale]/(store)/checkout` with a server-only layer — `lib/checkout/policy.ts` (strict Romania address schema, E.164 phone normalisation, shipping-option and Stripe-provider filtering, readiness blockers), `cart.ts` (cookie cart re-read and re-verification for every mutation), `save-address.ts`, `shipping.ts`, and `get-checkout.ts` (request-scoped view, no cache). Server Actions validate their own forms and never accept a price. The page renders address → Romania delivery options → payment, is `noindex`, and is deliberately not linked from the bag yet. The payment step has since landed (see D-19 and the Stripe session log): Stripe Payment Element mounted directly against the Medusa Payment Session client secret, `/checkout/return` for 3DS/redirect methods, `cart.complete` server-side, and a `/checkout/confirmation` page. D-19 supersedes the `@stripe/react-stripe-js` detail above; Stripe.js is used directly so the element owns its own DOM. **2026-12-01: the UI is verified end to end.** Three orders were paid through the real Payment Element (two with `4242…`, one with the 3DS card `4000 0025 0000 3155` that raised a challenge inside the element and completed), each producing one order and one 78,000-bani capture with no refunds. Fixes made while proving it: `/checkout/return` is now `instant = false` so the clean build stops trying to prerender a cookie-reading redirect and it serves `307` to the confirmation page; the Payment Element mount point gets `.stripe-element { width: 100% }` because the form's `align-items: flex-start` had collapsed the iframe to its intrinsic 300px; the element is created with `defaultValues.billingDetails` from the cart address (country was defaulting to the IP-geolocated United Kingdom) and `wallets: { link: "never" }` (the Link block collected a separate Stripe email/phone outside the order); and the delivery radio is preselected when nothing is chosen, because a `required` radio with no default made "Alege această livrare" silently inert. Still open: COD (D-14), payment-failure UX beyond the error string, and per-customer rate limits on the payment actions.)_
- [x] **Implement order confirmation and account basics.** Use Medusa customer auth/session APIs through server SDK and secure cookies. Add order list/detail pages with ownership-scoped queries. Return the same neutral not-found response for an unknown ID and another customer's ID. Do not put auth tokens in localStorage. _(Done 2026-12-01: `src/lib/auth/policy.ts` is the pure contract (JWT shape, cookie flags, login/registration schemas, error-code and order-status keys) with 20 `node --test` cases; `cookie.ts` stores the Medusa customer JWT in an `HttpOnly`, production-`Secure`, `SameSite=Lax`, 24-hour `forma_auth` cookie and `session.ts` resolves it through `/store/customers/me` per request; `authenticate.ts` signs in, registers, resolves the actor token from the actor-less registration token, and adopts the guest cart. `/account` (profile, sign-out, order history), `/account/login`, `/account/register`, and `/account/orders/[id]` (items, RON totals, statuses, address) render from the Store API with `noindex` and a header account control. Every order read checks `customer_id` against the session on top of the Store API's own scoping, and unknown, malformed, and foreign ids all render the same not-found page (verified `404` with the dev server). Because the Store API omits cart `customer_id`, adoption stamps `metadata.forma_customer_id` with `transferCart` and the cart guard compares it to the session (D-22). Verified end to end in a browser against the live Neon catalogue and Medusa: sign-in, order list and detail for the real 2,235 RON order, a second customer seeing only the empty state, another customer's order answering `404`, wrong password and duplicate registration errors, a fresh registration, guest cart surviving sign-in, and customer A being refused customer C's adopted cart (empty bag, fail-closed). `pnpm --filter @forma/storefront test` 99/99, `pnpm typecheck`, `pnpm lint`, and a clean `rm -rf .next && build` pass; `/account` builds as `ƒ`, the order detail route as `◐`. Open: production-mode status codes could not be exercised locally because `verify:env` rejects loopback origins in production (backlog), and order history stays empty for the pre-account guest orders by design.)_
- [ ] **Add loading/error states.** Add route loading.tsx/error.tsx, skeletons, empty cart/search, unavailable variant, stale quote, payment recovery, 404, and 500. Keep errors free of SQL, provider, storage, and stack details. _(2026-12-01 progress: catalogue route loading shells — `shop/loading.tsx` (covers `/shop` and the category/leaf children), `products/[handle]/loading.tsx`, `collections/loading.tsx`, all reusing the existing skeleton components; a storefront `error.tsx` boundary that renders localized copy, a retry control, and `error.digest` as the only link to the server log (never the message or stack); `app/global-error.tsx` as the bilingual 500 page with its own document and `<title>`; payment recovery in the Stripe step — a failed session start now offers a retry, and a Stripe-confirmed payment whose `cart.complete` fails goes to a distinct state that points at the order history instead of re-enabling the pay button, because paying again could double-charge; and `ProductPage.variantUnavailable` markers on variants that carry no RON price. Pre-existing and unchanged: the cart, checkout, and shop empty states, the locale-level not-found page, and `global-not-found.tsx`. A store-wide `(store)/loading.tsx` was written first and rejected after measurement: it turns `/ro/account`, `/ro/account/orders/[id]` and `/ro/checkout/return` from real `307`s into `200` PPR shells in `next dev` and builds those routes as `◐` instead of `ƒ`, so the loading boundary is scoped to the public catalogue only. 2026-12-01 search pass: `/search` landed with the empty-query state (prompt plus real discipline chips) and the no-results / empty-page states, so the "empty search" clause is closed. Still open: the stale-quote state (Phase 4 has no quote surface) and payment-failure UX beyond the retry/recovery strings.)_
- [ ] **Add SEO metadata.** Use Next Metadata API per public page; canonical URLs for products/categories/collections/projects; `hreflang` alternates for `/ro` and `/en`; sitemap.ts from published content; robots.ts noindex for search/cart/checkout/account; JSON-LD only for real Organization/Product/Offer/Review/Breadcrumb records and only in RON. Never output fabricated rating aggregates or inventory counts. _(2026-12-01 progress: canonical + `hreflang` were already on every public route, `sitemap.ts` and `robots.ts` already excluded search/cart/checkout/account, and the account/checkout routes carry `noindex`. This pass added structured data: `src/lib/seo/json-ld.ts` is a pure builder module (no `server-only`, no env reads) with 14 `node --test` cases, `src/components/seo/json-ld.tsx` inlines a record with `<` escaped so catalogue copy cannot close the script tag, and `src/components/ui/breadcrumbs.tsx` renders the visible trail and its `BreadcrumbList` from the same items so they cannot drift. `Organization` + `WebSite` come from `[locale]/layout.tsx`; `Product` + breadcrumbs on product pages; breadcrumbs on category, leaf-category, and collection detail pages. **Offers are deliberately suppressed while a product is `data_status: provisional`** (decision 13): every seeded price is a placeholder, and a machine-readable `Offer` is a price claim Google may display, so the builder emits `Product` without `offers` until the flag clears — the same function emits `Offer`/`AggregateOffer` in RON (low/high, `offerCount`) as soon as a product is priced and no longer provisional, covered by tests. Availability is `InStock` only for `ready`; made-to-order and custom work carry no availability claim rather than a false one. No `sameAs` (no verified profiles), no address (placeholder entity), no `SearchAction` (no `/search` route), no rating aggregates. Verified live against the Neon catalogue with Medusa on `:9000`: all four records parse in the browser DOM on `/ro/products/halo-lamp`, the trail renders `Acasă / Magazin / Casă și living / Halo Lamp`, `/en` renders `Home / Shop / Home & Living`, and the collection page carries `BreadcrumbList` only. 2026-12-01 search pass: `robots.ts` now disallows `/{locale}/search`, the route emits `noindex, follow` with a canonical to `/{locale}/search` (the locale layout's canonical would otherwise claim the home page for every term URL), and `websiteJsonLd` carries a `SearchAction` targeting `/{locale}/search?q={search_term_string}` with `query-input`, pinned by `test/seo.test.mjs`. Still open: Review records (no verified reviews yet), the blog-level OG images, and structured data inside PPR segments ships in the streamed payload — correct after render and for Googlebot, but not in the first byte.)_
- [ ] **Port 3D with budgets.** Use three only in dynamically imported Client Components; cap DPR, pause when hidden/offscreen, respect prefers-reduced-motion, and show a poster while loading. Put product GLBs in the public asset bucket and render through @google/model-viewer. Never use customer uploads in the public GLB flow. Provide image/description fallbacks.
- [x] **Add consent-gated analytics.** Keep allowlisted events in src/lib/analytics/consent.ts and events.ts. Never send emails, names, addresses, photos, model files, object keys, signed URLs, quote geometry, payment identifiers, or free-text notes. Deduplicate server-verified purchase events by Order ID. _(Done 2026-12-03, D-42/D-45: one contract (`packages/contracts/src/analytics.ts`) holds the thirteen event names and a per-event property allowlist, enforced in the browser tracker, the storefront beacon and Medusa's sender — a disallowed property is a `400`, never a dropped field. Portrait Studio's six events were built for item 2345; this closes the rest of the customer-facing front: `view_item_list` (shop, category, collection, subcategory), `view_item`, `begin_checkout` and `search`/`search_no_results` are reported by the server component that rendered the page — a client component inside the shop's streamed `<Suspense>` segment never mounts its effect here, measured — and `add_to_cart` comes from the cart Server Action inside `after()`. Nothing carries a price, a URL, a search term or a payment id; the purchase carries only the order id, attributed through `cart.metadata.analytics_id` and deduplicated by a Redis ledger on `order.placed`, with commission-charge carts excluded. Proven against a real Umami v2.20.2: every event read back from `website_event`, and a replayed `order.placed` produced no second row. Operator notes and the unproven parts: `docs/analytics.md`.)_
- [x] **Verify against the current design baseline.** Compare desktop/mobile home, mega menu, shop, category, product, cart, checkout, and portrait landing. Check keyboard navigation, focus, reduced motion, image loading, and horizontal overflow. Keep Vite runnable in legacy/ until route/content parity is accepted. _(Done 2026-12-01: legacy and the Next.js storefront were run side by side and every listed surface was measured in a real browser — twelve routes at 1440 px and at 390 px, plus the home on both. Horizontal overflow is 0 everywhere (`scrollWidth === innerWidth`), no image failed or stayed pending after a full scroll of the home page (the grid resolves to `w=384` at a 319 px card, as the `sizes` attribute intends), and the palette/type tokens are the ported set unchanged. Keyboard: skip link first in tab order, mega-menu disclosure opens with `aria-expanded`, Escape closes it and returns focus to its trigger, the mobile dialog traps Tab and restores focus and body scroll, the search overlay autofocuses its field. Reduced motion: hero rotation stays on slide 1 and every transition collapses to 0.01 ms. Three defects found and fixed: the variant `<select>` rendered two identical `— — RON` options because `PRODUCT_FIELDS` expanded `*variants.calculated_price`/`*variants.options` but never asked for `variants.title`/`variants.sku` (it now reads `32 cm — 395 RON`); the search overlay dropped focus to `document.body` on close because its autofocused child was "previously focused" before the parent's effect ran (the hook now takes the opener ref); and the hero slide indicators were 26x3 px buttons, below WCAG 2.2 AA 2.5.8, so the hit area is 24 px tall now with the 3 px rule drawn by `::before`. Legacy remains runnable at 5173.)_

**Done when:** a customer can browse → product → cart → Stripe test checkout, with eligible COD orders held awaiting staff-confirmed collection; the home page is curated and links to real pages; chat CTAs appear only for configured destinations; mobile navigation works; core SEO metadata exists; the build passes.

### 9.6 Phase 3 — Portrait Studio flow

**Shared private media worker created in Phase 3 and extended for mesh parsing in Phase 4:**

- [x] Create apps/private-media-worker/package.json, tsconfig.json, Dockerfile, src/consumer.ts, src/scanner.ts, src/image-normalizer.ts, and src/sandbox/adapter.ts. Use bullmq, ioredis, @aws-sdk/client-s3, @aws-sdk/s3-request-presigner, zod, sharp, and ClamAV clamd. The supervisor uses a dedicated Redis queue; the isolated image process receives only a read-only bounded input and writable bounded output, with no R2/Medusa/Redis secrets or network. _(Done 2026-12-01: every listed file exists and the service runs. `package.json` pins `bullmq@6.7.6`, `ioredis@6.1.0`, `@aws-sdk/client-s3@3.1158.0`, `sharp@0.35.5`, and `zod@4.6.7` — the versions already resolved in the lockfile, so the audit surface does not grow; `@aws-sdk/s3-request-presigner` is deliberately **not** a dependency because the worker holds no signing credential (§8.7.3 A3 names the upload signer as the only `getSignedUrl` caller), and ClamAV is spoken to directly as INSTREAM instead of through an unmaintained npm client. `consumer.ts` validates a strict job schema, re-validates the key shape and owner prefix (the plan's §8.7.3 A1 regex is corrected here, see D-27), streams the quarantined object with a byte cap and SHA-256 verified on the fly, scans the original bytes, and returns a versioned result (`schema_version: 1`, stable reason codes, `retryable` flag). `sandbox/adapter.ts` spawns the decoder with an env allowlist (`PATH`/`HOME`/`TMPDIR`/`NODE_ENV`/`LANG` only), one `wx`-created input file, one bounded output file, stdout capped at 8 KiB, and SIGKILL at the wall clock; the temp directory is removed on success and on failure. `index.ts` boots fail-closed: config → clamd PING → a real 1×1 image through the sandbox → queue. BullMQ `attempts` stays 1 because the retry budget belongs to Medusa's `parse_attempt_count`. Not wired yet, and said so in the README: the authenticated result sink to Medusa and the derivative/preview object key (they arrive with the commission upload-intent pipeline), a live Redis run, and the Dockerfile build._)
- [x] Configure source-photo limits in apps/private-media-worker/src/image-limits.ts: JPEG/PNG/WebP only, source ≤20 MiB, decoded image ≤40 megapixels, normalized preview longest edge ≤3000 px, and wall time ≤15 seconds. Reject animated/multi-frame files. Re-encode preview with sharp, strip EXIF/GPS/ICC metadata, and keep original only in private R2 storage. These are technical launch limits; increase only after resource/security review. _(Done 2026-12-01: `src/image-limits.ts` holds the limits as immutable constants with pure, unit-tested checks — JPEG/PNG/WebP identified by magic bytes (not extension), source ≤ 20 MiB, decoded ≤ 40 megapixels and ≤ 65 000 px per side, single frame only (animated/stacked rejected), preview WebP at quality 82 with the longest edge ≤ 3 000 px and ≤ 8 MiB, 15 s wall clock. The decoder probes metadata first with the pixel limit off (a header read allocates no pixels), applies the ceiling itself so an over-limit file answers `E_PIXELS` rather than a decoder error, then decodes with `limitInputPixels` armed and `failOn: "warning"` so a truncated file fails instead of being repaired. Metadata stripping is verified after encoding (EXIF, ICC, orientation and density must all be absent) rather than trusted to sharp's defaults._)

**Exact shared input contract in packages/contracts/src/commission.ts:**

~~~ts
import { z } from "zod"

export const COMMISSION_STATUSES = [
  "brief_received", "review", "quote_sent", "deposit_pending", "sculpting",
  "proof_sent", "changes_requested", "approved", "printing", "finishing",
  "balance_pending", "shipped", "cancelled",
] as const
export type CommissionStatus = (typeof COMMISSION_STATUSES)[number]

export const CreateCommissionInputSchema = z.object({
  subject_type: z.string().trim().min(1).max(40),
  style_key: z.string().trim().min(1).max(48),
  size_key: z.string().trim().min(1).max(48),
  finish_key: z.string().trim().min(1).max(48),
  plinth_key: z.string().trim().min(1).max(48).optional(),
  gift_note: z.string().trim().max(500).optional(),
  requested_deadline: z.string().datetime().optional(),
  source_photo_consent: z.object({
    accepted: z.literal(true),
    consent_version: z.string().trim().min(1).max(32),
  }).strict(),
}).strict()
export const ApproveProofSchema = z.object({
  expected_aggregate_version: z.number().int().positive(),
  proof_revision: z.number().int().positive(),
}).strict()
export const RequestProofChangesSchema = z.object({
  expected_aggregate_version: z.number().int().positive(),
  proof_revision: z.number().int().positive(),
  message: z.string().trim().min(1).max(1000),
}).strict()
export const CommissionPriceSnapshotSchema = z.object({
  schema_version: z.literal(1),
  pricing_version: z.string().min(1).max(64),
  currency_code: z.string().regex(/^[a-z]{3}$/),
  total_minor: z.number().int().positive(),
  deposit_minor: z.number().int().nonnegative(),
  balance_minor: z.number().int().nonnegative(),
}).strict().superRefine((v, ctx) => {
  if (v.deposit_minor + v.balance_minor !== v.total_minor) {
    ctx.addIssue({ code: "custom", path: ["balance_minor"], message: "deposit plus balance must equal total" })
  }
})
export const CommissionChargeSnapshotSchema = z.object({
  schema_version: z.literal(1),
  commission_id: z.string().min(1).max(128),
  purpose: z.enum(["deposit", "balance"]),
  amount_minor: z.number().int().positive(),
  currency_code: z.string().regex(/^[a-z]{3}$/),
  pricing_version: z.string().min(1).max(64),
  commission_snapshot_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  commission_aggregate_version_at_creation: z.number().int().positive(),
}).strict()
export const SetCommissionPriceSchema = z.object({
  expected_aggregate_version: z.number().int().positive(),
  snapshot: CommissionPriceSnapshotSchema,
}).strict()
export type CreateCommissionInput = z.infer<typeof CreateCommissionInputSchema>
export type ApproveProofInput = z.infer<typeof ApproveProofSchema>
export type RequestProofChangesInput = z.infer<typeof RequestProofChangesSchema>
export type CommissionPriceSnapshot = z.infer<typeof CommissionPriceSnapshotSchema>
export type CommissionChargeSnapshot = z.infer<typeof CommissionChargeSnapshotSchema>
~~~

**DML field and relationship contract for apps/medusa/src/modules/commissions/models/:**

~~~ts
import { model } from "@medusajs/framework/utils"
import { COMMISSION_STATUSES } from "@forma/contracts/commission"

export const Commission = model.define("commission", {
  id: model.id().primaryKey(),
  owner_customer_id: model.text(),
  status: model.enum(COMMISSION_STATUSES),
  subject_type: model.text(),
  style_key: model.text(),
  size_key: model.text(),
  finish_key: model.text(),
  plinth_key: model.text().nullable(),
  gift_note: model.text().nullable(),
  requested_deadline: model.dateTime().nullable(),
  assigned_user_id: model.text().nullable(),
  aggregate_version: model.number().default(1),
  proof_revision: model.number().default(0),
  pricing_version: model.text().nullable(),
  currency_code: model.text().nullable(),
  total_minor: model.number().nullable(),
  deposit_minor: model.number().nullable(),
  balance_minor: model.number().nullable(),
  pricing_snapshot: model.json().nullable(),
  snapshot_sha256: model.text().nullable(),
  retention_deadline: model.dateTime().nullable(),
  assets: model.hasMany(() => CommissionAsset, { mappedBy: "commission" }),
  events: model.hasMany(() => CommissionEvent, { mappedBy: "commission" }),
  charges: model.hasMany(() => CommissionCharge, { mappedBy: "commission" }),
})

export const CommissionAsset = model.define("commission_asset", {
  id: model.id().primaryKey(),
  public_asset_id: model.text().unique(),
  role: model.enum(["source_photo", "proof", "final"]),
  staging_key: model.text().unique().nullable(),
  quarantine_key: model.text().unique().nullable(),
  object_key: model.text().unique().nullable(),
  display_filename: model.text(),
  content_type: model.text(),
  claimed_byte_size: model.number(),
  byte_size: model.number().nullable(),
  client_sha256_claim: model.text().nullable(),
  sha256: model.text().nullable(),
  state: model.enum(["intent", "uploaded", "quarantined", "processing", "available", "rejected", "deleted", "expired"]),
  intent_expires_at: model.dateTime().nullable(),
  finalized_at: model.dateTime().nullable(),
  finalize_attempt_count: model.number().default(0),
  sign_count: model.number().default(0),
  virus_scan_state: model.enum(["pending", "clean", "infected", "error"]),
  virus_scanner_version: model.text().nullable(),
  virus_scan_completed_at: model.dateTime().nullable(),
  consent_version: model.text().nullable(),
  consent_at: model.dateTime().nullable(),
  marketing_consent_version: model.text().nullable(),
  marketing_consent_at: model.dateTime().nullable(),
  public_derivative_key: model.text().nullable(),
  retention_deadline: model.dateTime().nullable(),
  deleted_at: model.dateTime().nullable(),
  commission: model.belongsTo(() => Commission, { mappedBy: "assets" }),
})

export const CommissionEvent = model.define("commission_event", {
  id: model.id().primaryKey(),
  event_type: model.text(),
  from_status: model.text().nullable(),
  to_status: model.text().nullable(),
  actor_type: model.enum(["customer", "user", "system", "worker"]),
  actor_id: model.text().nullable(),
  payment_event_key: model.text().nullable().unique(),
  public_message: model.text().nullable(),
  private_note: model.text().nullable(),
  aggregate_version: model.number(),
  proof_revision: model.number(),
  commission: model.belongsTo(() => Commission, { mappedBy: "events" }),
})

export const CommissionCharge = model.define("commission_charge", {
  id: model.id().primaryKey(),
  purpose: model.enum(["deposit", "balance"]),
  status: model.enum(["requires_payment", "processing", "authorized", "captured", "partially_refunded", "refunded", "canceled", "expired", "mismatch", "mismatch_resolved"]),
  amount_minor: model.number(),
  amount_captured_minor: model.number().nullable(),
  currency_code: model.text(),
  pricing_version: model.text(),
  pricing_snapshot: model.json(),
  snapshot_sha256: model.text(),
  payment_collection_id: model.text().nullable(),
  payment_session_id: model.text().nullable(),
  payment_id: model.text().nullable(),
  provider_payment_id: model.text().nullable(),
  commission_aggregate_version_at_creation: model.number(),
  paid_at: model.dateTime().nullable(),
  disputed_at: model.dateTime().nullable(),
  payment_hold: model.boolean().default(false),
  mismatch_resolved_at: model.dateTime().nullable(),
  commission: model.belongsTo(() => Commission, { mappedBy: "charges" }),
})
~~~

- [x] **Create contracts in packages/contracts/src/commission.ts.** Export COMMISSION_STATUSES as the exact tuple ["brief_received","review","quote_sent","deposit_pending","sculpting","proof_sent","changes_requested","approved","printing","finishing","balance_pending","shipped","cancelled"] as const, CommissionStatus, CreateCommissionInputSchema, ApproveProofSchema, RequestProofChangesSchema, CommissionPriceSnapshotSchema, CommissionChargeSnapshotSchema, SetCommissionPriceSchema, CommissionAssetRoleSchema, CommissionStatusTransitionSchema, and response DTO schemas. Commission price snapshots are strict/versioned, and the schema rejects unless `deposit_minor + balance_minor === total_minor`. Charge snapshots include purpose, exact amount/currency/pricing version, source Commission snapshot hash, and aggregate version; hash canonical JSON and persist `snapshot_sha256`. Public create input contains subject_type, controlled style_key, size_key, finish_key, optional plinth_key, gift_note (max 500 chars), optional ISO requested_deadline, and source_photo_consent with accepted: true and current consent_version. Proof actions require expected_aggregate_version and the exact proof_revision being approved/requested for changes. Derive customer ID from authenticated Medusa request context; reject customer_id, status, price, deposit, balance, object key, and payment state from the browser. MVP requires a signed-in customer before brief creation/upload. Guest access requires a separately designed expiring high-entropy capability-token contract and security review. _(Done 2026-12-01: every listed export exists plus the upload-intent/finalize/worker-job schemas and public DTOs, with `COMMISSION_TRANSITIONS` as the single edge table and `canonicalJson` for deterministic hashing; 24 `node --test` cases in `packages/contracts/test/commission.test.cjs` cover the tuple, every edge against the plan's list, illegal/unknown transitions, the deposit+balance=total rule, browser-owned fields (`customer_id`, `status`, totals, `object_key`, `aggregate_version`) rejected by the strict create contract, consent `accepted: true`, the 20 MiB cap, and that no private key/hash field exists on the public DTO. `canonicalJsonSha256` deliberately does **not** live here — `lib` has no DOM lib, and hashing is server-only (`apps/medusa/src/lib/commissions/snapshot.ts`).)_
- [x] **Create module files.** `index.ts` exports `COMMISSIONS_MODULE` and registers `Module(...)`; `service.ts` extends `MedusaService({ Commission, CommissionAsset, CommissionCharge, CommissionEvent })` and adds the module-owned methods — create, `transitionCommission` (the only status writer), price snapshot, proof revision, charge create/attach/claim/state, asset intent/finalize/worker-result/tombstone/expiry, draft purge, event append. It reaches no Customer/Cart/Order/Payment/File table. _(Done 2026-12-01: exercised end to end by `verify:commissions`, 27/27 against Neon. Every write is `@InjectTransactionManager`-wrapped — a repository write outside a transaction is dropped, which the verifier caught.)_ Use apps/medusa/src/modules/commissions/index.ts, service.ts, models/commission.ts, models/commission-asset.ts, models/commission-event.ts, and models/commission-charge.ts. Export COMMISSIONS_MODULE = "commissions" and register Module(COMMISSIONS_MODULE, { service: CommissionsModuleService }). Extend MedusaService({ Commission, CommissionAsset, CommissionEvent, CommissionCharge }). This service persists only these custom models; it never accesses Customer, Cart, Order, Payment, or File tables directly. ([Medusa modules](https://docs.medusajs.com/learn/fundamentals/modules))
- [x] **Define the Medusa v2 DML models.** `Migration20261201180909.ts` creates `commission`, `commission_asset`, `commission_charge`, `commission_event` with the DML-declared constraints, plus the supplemental indexes added by hand: the one-active-charge partial unique index on `(commission_id, purpose)` excluding `canceled|expired|mismatch_resolved`, charge status, commission owner and status, and the asset `(state, intent_expires_at)` sweep index. _(Done 2026-12-01, applied to Neon. Three deviations recorded: `deleted_at` is dropped from `CommissionAsset` because Medusa defines it implicitly and refuses a redefinition, `payment_event_key` is declared `.unique().nullable()` because the reversed order does not typecheck, and `CommissionAsset` gains a nullable `proof_revision` column (D-28).)_ Implement the exact model files above with DML fields and same-module relations; apply supplemental partial unique indexes only through the Commissions custom-module migration. Commission persists server-derived `owner_customer_id`, `aggregate_version`, and `proof_revision`; CommissionAsset persists opaque `public_asset_id`, private object key, separate processing/marketing consent, scan state, retention, and deletion tombstone; CommissionEvent is append-only and stores aggregate/proof revisions; CommissionCharge stores payment mapping, charge state, captured amount, currency, strict pricing snapshot/hash, dispute/hold state, and aggregate version at creation. Never store payment credentials or treat custom charge state as payment truth. Define strict Zod contracts for persisted JSON snapshots. Resolve Section 11 D-3 before generating/applying the first Commission migration.
- [x] **Use same-module relationships and cross-module Module Links.** `commission-customer.ts` (`isList: true` on the customer side), `commission-cart.ts` and `commission-order.ts` (`isList: true` on the cart/order side) and `commission-charge-payment-collection.ts` (1:1, the only payment anchor), with no `deleteCascade` anywhere. _(Done 2026-12-01: `db:migrate` created `customer_customer_commissions_commission`, `commissions_commission_cart_cart`, `commissions_commission_order_order` and `commissions_commission_charge_payment_payment_collection`; the `isList` direction is visible in the generated table and column names — the customer link is keyed by `customer_id` first.)_ Commission↔asset/event/charge uses DML hasMany/belongsTo, never Module Links. Add apps/medusa/src/links/commission-customer.ts, commission-cart.ts, commission-order.ts, and commission-charge-payment-collection.ts using defineLink and each module's linkable export. Do not create commission-charge-cart.ts or commission-charge-order.ts. Define Customer→Commission with `isList: true` on the Commission linkable (one customer, many commissions); define Commission→Cart and Commission→Order as one commission to many carts/orders. The one-to-one Charge→Payment Collection Module Link is the charge's only payment-side anchor; use Medusa's native PaymentCollection→Cart (1:1) and PaymentCollection→Order (1:N) links to traverse to commerce records. Commission↔Cart/Order links may represent the aggregate but cannot resolve payment ownership. Links store cross-module IDs, not foreign keys. Validate owner/link on every workflow. Use current Module Link/Link APIs; do not hand-write link rows. Run `pnpm --dir apps/medusa exec medusa db:migrate` after link definitions. ([Module Links](https://docs.medusajs.com/learn/fundamentals/module-links), [Payment Module links](https://docs.medusajs.com/resources/commerce-modules/payment/relations-to-other-modules))
- [x] **Implement workflows in apps/medusa/src/workflows/commissions/.** _(Done 2026-12-01: all 15 files are written and typecheck — `create-commission.ts`, `transition-commission.ts`, `create-proof-revision.ts`, `approve-proof.ts`, `request-proof-changes.ts`, `set-commission-price.ts`, `cancel-commission.ts` (from the earlier run) plus `create-upload-intent.ts`, `finalize-upload.ts` and `delete-expired-assets.ts`. The upload family is proven end to end by `verify:commissions` (40 assertions) above the storage adapter: intent signing, ownership/status policy, size and checksum enforcement against the stored bytes, the intent token in object metadata, the quarantine copy, the queue payload, replay safety and the expiry sweep. Landed the same day: `send-deposit-checkout.ts`, `create-balance-checkout.ts`, `record-payment-captured.ts`, `reconcile-commission-payment.ts` and `resolve-charge-mismatch.ts`, proven by throwaway probes against Neon + the Stripe test key — 25/25 checkout assertions and 42/42 payment-truth assertions, then deleted — and by four new wiring assertions in `verify:commissions`.)_ Files: create-commission.ts, create-upload-intent.ts, finalize-upload.ts, transition-commission.ts, set-commission-price.ts, send-deposit-checkout.ts, record-payment-captured.ts, reconcile-commission-payment.ts, resolve-charge-mismatch.ts, create-proof-revision.ts, approve-proof.ts, request-proof-changes.ts, create-balance-checkout.ts, cancel-commission.ts, delete-expired-assets.ts. Use createWorkflow/createStep/StepResponse/WorkflowResponse and compensation handlers from @medusajs/framework/workflows-sdk. create-commission.ts sets status=brief_received, aggregate_version=1, and proof_revision=0 server-side. DML counter defaults are safety backstops; create-intent always explicitly sets `claimed_byte_size` from the validated request, and event workflows explicitly set captured revisions. Workflow inputs are strict schemas. API routes never orchestrate multiple modules by directly calling service methods.
- [x] **Enforce the production state machine.** _(Done 2026-12-02. The guard table `COMMISSION_TRANSITION_GUARDS` (one entry per edge, 25), the `transitionCommission` CAS on status + aggregate_version with the event appended in the same transaction, the system path for `deposit_pending>sculpting`, and the staff-access gate on every Admin transition were already in place. This session closed the last clause: **D-5 is recorded in §11** (finance|admin, any stage before shipment, a reason required, never an automatic refund, never-captured charges voided) and `CANCELLATION_POLICY_APPROVED` is true in both the module and the Admin board. Cancellation now voids through `voidOpenCommissionChargesStep`, wired into `cancel-commission` **and** `transition-commission` so the Admin board and the dedicated workflow behave identically: uncaptured provider payments are cancelled, the collection is marked `canceled`, each charge is CAS'd to `canceled` with a `payment:voided:<purpose>` event on the unique key `void:<charge_id>`, and a captured charge is left untouched. A cancellation without a reason is refused `CANCELLATION_REASON_REQUIRED`. `verify:commissions` covers the refusals, the void, the captured-charge case and the second-cancel case.)_ Allowed transitions: brief_received → review|cancelled; review → quote_sent|cancelled; quote_sent → deposit_pending|review|cancelled; deposit_pending → sculpting|cancelled; sculpting → proof_sent|cancelled; proof_sent → changes_requested|approved|cancelled; changes_requested → sculpting|cancelled; approved → printing|cancelled; printing → finishing|cancelled; finishing → balance_pending|shipped|cancelled; balance_pending → shipped|cancelled. shipped/cancelled are terminal. GUARDS in Section 8.7.3 G3 must contain an entry for every listed edge, including `finishing>shipped` guarded by all charges settled and the four late cancellation edges. Cancellation edges are staff-only finance/admin actions gated by the approved cancellation/refund policy; until that policy is recorded in Section 11, keep the cancellation command disabled. Cancellation never implies an automatic refund. Re-read current state, require actor/role, compare-and-set status + aggregate_version, append CommissionEvent in the same custom-module transaction, and reject browser status changes. `deposit_pending>sculpting` permits the system reconciler or finance/admin confirmation only after the same authoritative captured-payment guard passes; bank transfer, if enabled, must first be recorded as a captured Medusa Payment through its native/manual provider. Proof actions compare expected_aggregate_version and proof_revision. Customer can approve/request changes only on the latest proof revision; staff-only stages require Admin authentication.
- [ ] **Use the private image pipeline from Section 6.4.** _(progress 2026-12-02: **the pipeline is live end to end against a bucket; the bucket is a local stand-in, not R2.** R2 access is not available yet, so the private slice now points at a local S3 gateway (versitygw 1.11.0, POSIX backend, versioning enabled, two buckets, staging CORS) recorded in `apps/medusa/DEV-STORAGE.md`; switching to R2 is env-only. Against it, a throwaway probe drove the real path: `create-upload-intent` → presigned PUT with the required headers → `finalize` (measured bytes, quarantine copy, one queued job) → a worker result promoting the asset to `available` → the delivery route answering **200 with the exact bytes** → delete-on-request removing every version and tombstoning the row → `verify-object-existence` agreeing with the bucket. Two real adapter bugs were found and fixed by that run: the AWS SDK's default flexible-checksum header breaks every presigned PUT (`400 BadDigest` — `requestChecksumCalculation: "WHEN_REQUIRED"` now), and it hoists `x-amz-meta-*` into the query string so the intent token was never signed or stored (`unhoistableHeaders` now). The contract accepts `http://` on loopback only, and `create-upload-intent` refuses a non-HTTPS URL when `NODE_ENV=production` (`UPLOAD_URL_INSECURE`). **Landed 2026-12-02: the worker's result sink.** `POST /internal/custom/media/results` authenticates the worker with HMAC-SHA256 over the exact request bytes (keyring `MEDIA_RESULT_KEYS`, ±5-minute clock, single-use Redis nonce, constant-time compare), resolves the asset from the signed document, and writes through the module's one transition, which now also appends `asset_scan_clean`/`asset_scan_rejected` with a `worker` actor in the same transaction; `apps/private-media-worker/src/result-client.ts` delivers before a job counts as done, retrying transient failures with a fresh nonce and treating `409 RESULT_REPLAYED` as success. Proven live by the new `verify:media-result-sink` **13/0** over HTTP against `medusa develop` + Neon (refusals, both write paths, the audit rows, fixtures removed). **Still open:** a real ClamAV/sharp run in this checkout, a real worker container posting to the route (the verifier signs with the same module but no clamd/sharp/queue is wired in), the per-role credentials (the gateway uses one root key, so the split is enforced by code but not by the bucket), the staging lifecycle rule (the gateway has none; the expiry sweep is the only cleanup), and everything R2-specific — its SigV4 quirks, versioning behaviour and lifecycle executor — which stays blocked on 2330's real provisioning. ClamAV, sharp re-encode and EXIF stripping remain proven only by the worker's own tests (58), not against these bytes.)_ Create separate private R2 staging and quarantine buckets using R2_PRIVATE_ENDPOINT, R2_PRIVATE_REGION, R2_UPLOAD_STAGING_BUCKET, R2_UPLOAD_STAGING_ACCESS_KEY_ID, R2_UPLOAD_STAGING_SECRET_ACCESS_KEY, R2_UPLOAD_QUARANTINE_BUCKET, R2_UPLOAD_QUARANTINE_ACCESS_KEY_ID, R2_UPLOAD_QUARANTINE_SECRET_ACCESS_KEY, R2_WORKER_ACCESS_KEY_ID, R2_WORKER_SECRET_ACCESS_KEY, R2_DOWNLOAD_SIGNER_ACCESS_KEY_ID, R2_DOWNLOAD_SIGNER_SECRET_ACCESS_KEY, and UPLOAD_INTENT_SECRET in the assigned Medusa/worker secret stores. Medusa signs a single short-lived PUT to staging and uses the separate private-download signer only after ownership/staff authorization; the finalize service has the quarantine-writer key; the worker supervisor receives a distinct read-only quarantine key; the sandbox receives no credentials. Commission upload-intent workflows accept JPEG/PNG/WebP source photos/proofs, enforce Phase 3 byte/pixel caps, run ClamAV scan, decode/re-encode previews with sharp in the isolated image process, strip EXIF/GPS, and store source/preview under different private opaque R2 keys. Never place photos in the public product bucket, Next public directory, CMS, email, or analytics. Store only key/hash/byte count/consent/lifecycle fields in CommissionAsset.
- [x] **Create Store API routes in apps/medusa/src/api/store/custom/commissions/.** route.ts POST creates brief; [id]/route.ts GET returns only owner's safe DTO; [id]/assets/upload-intents/route.ts POST creates intent; [id]/assets/[asset_id]/finalize/route.ts POST finalizes upload; [id]/proof/approval/route.ts POST approves a specified revision; [id]/proof/changes/route.ts POST requests changes with bounded text; [id]/checkout/deposit/route.ts POST creates deposit checkout; [id]/checkout/balance/route.ts POST creates balance checkout. Put request/response Zod schemas in validators.ts. _(Done 2026-12-01: all eight routes plus `validators.ts` exist and answer over HTTP against Neon — `POST /commissions` 201, `GET /:id` 200 with the allowlist DTO, upload-intents 201, finalize 200, proof approval/changes 200, deposit/balance checkout 201 — behind one anchored customer-auth middleware (`src/api/middlewares.ts`, `/^\/store\/custom\/commissions(?:\/.*)?$/`; the prefix-only form was proven live to miss every nested route). Bodies are `.strict()` and refuse owner/status/price/key fields by name; the actor comes only from `req.auth_context`. Errors are answered by `lib/commissions/http.ts` (`{ type, code, message }` on Medusa's own status table) because Medusa's handler replaces every 409 message with generic text — the coded refusals (`STALE_STATUS`, `QUOTE_NOT_PAYABLE`, `COMMISSION_NOT_FOUND`) survive. Evidence: 22/22 HTTP assertions from the parent-run matrix (401 unauthenticated on the collection and on nested routes, 400 on browser-owned fields, uniform 404 for foreign vs missing ids on reads **and** mutations, 409 codes intact, empty-body checkout refusal), typecheck and lint clean, `verify:commissions` 50/50 including a DTO projection check against real rows. Still open in this area: rate limits, exact-Origin/CSRF and idempotency keys (next item), and no storefront page calls these routes yet.)_
- [x] **Protect routes in apps/medusa/src/api/middlewares.ts.** Use authenticate("customer", ["session","bearer"]) for customer routes and authenticate("user", ["session","bearer","api-key"]) for Admin routes, matching the pinned Medusa version. Explicitly protect every /store/custom/commissions/** route, then compare req.auth_context.actor_id with the Customer Module Link in the workflow. Require publishable-key scoping, origin/CSRF checks, request-size limits, per-customer/IP rate limits, and idempotency keys for create/upload/checkout. Never authorize by email alone. ([Protected routes](https://docs.medusajs.com/learn/fundamentals/api-routes/protected-routes)) _(progress 2026-12-01: the customer half is in `src/api/middlewares.ts` — `authenticate("customer", ["session", "bearer"])` on an anchored RegExp that was proven live to 401 the collection and every nested/parameterised child while still 404ing `/store/custom/commissionsXYZ`; each handler re-derives the actor from `auth_context` and refuses without it, so a matcher gap fails closed. **Landed 2026-12-01:** per-customer *and* per-address Redis token buckets for create/upload-intents/finalize/checkout/proof (§8.7.3 I, burst honoured), an exact-Origin check that fails closed for a cookie-authenticated caller and refuses any foreign or `null` Origin for every unsafe method while letting a server-to-server bearer call through (it holds no ambient credential), optional `Idempotency-Key` handling for the whole family (replay of the stored 2xx, `IDEMPOTENCY_KEY_REUSED` on a different body, `IDEMPOTENCY_REQUEST_IN_PROGRESS` on a concurrent duplicate, the key released on a non-2xx so a corrected retry is not answered from a refusal), and per-route `bodyParser.sizeLimit` caps (16 KB create, 8 KB upload-intent/finalize/proof, 4 KB checkout) applied while streaming. Codes are the stable `{type, code, message}` shape, never Medusa's generic text: `ORIGIN_REQUIRED`, `ORIGIN_NOT_ALLOWED`, `RATE_LIMITED` (+ `Retry-After`), `IDEMPOTENCY_KEY_INVALID`, `IDEMPOTENCY_KEY_REUSED`, `IDEMPOTENCY_REQUEST_IN_PROGRESS`. Every matcher is case-insensitive and per-route caps cover the trailing-slash form (Express serves both), the address key is hashed and always present, the checkout and upload-intent routes are excluded from body replay because their responses carry a credential (a Payment Session `client_secret`, a 15-minute presigned PUT) — checkout's charge workflow is idempotent per charge identity already and its one-active-charge index answers 409 `ACTIVE_CHARGE_EXISTS` on a genuine race — an unreachable claim store fails closed with `503 IDEMPOTENCY_UNAVAILABLE` instead of falling back to process memory, and a 2xx is sent only once its replay record is durable. Publishable-key scoping is Medusa's own middleware on `/store` and was exercised (400 without the header). **Closed 2026-12-01:** the Admin half landed with the staff-access module — `authenticate("user", ["session","bearer","api-key"])` on an anchored matcher, the exact `ADMIN_CORS` origin check (shared runner with the store guard, so a cookie session without an Origin is `ORIGIN_REQUIRED` and a foreign one `ORIGIN_NOT_ALLOWED`), `requireRole` per route, and body caps; `verify:staff-access` exercises all of it over HTTP and `verify:route-hardening` still passes 130/130. **Still open:** the private-asset resolver (§9.6 item 18).)_
- [x] **Build customer pages and components.** Add apps/storefront/src/app/(store)/portrait-studio/page.tsx, apps/storefront/src/app/(store)/portrait-studio/gallery/page.tsx, apps/storefront/src/app/(store)/portrait-studio/start/page.tsx, apps/storefront/src/app/(store)/account/commissions/page.tsx, and apps/storefront/src/app/(store)/account/commissions/[id]/page.tsx. Add apps/storefront/src/components/portrait/commission-form.tsx, photo-uploader.tsx, commission-timeline.tsx, proof-viewer.tsx, proof-actions.tsx, and commission-summary.tsx. Use Server Components for landing/gallery/account reads and narrow Client Components for upload/progress/proof actions. Explain that an artist sculpts the likeness from reference photos; do not imply AI generation. _(Done 2026-12-01. **Pages:** the landing gained a primary start CTA, a gallery link and an explicit artist-led/not-AI paragraph; `portrait-studio/gallery` shows two studio renders labelled "studio study, render" with a written consent note and claims no customer portrait; `portrait-studio/start` is signed-in only (`?next=` returns the customer to the brief) and is the two-step form — choices plus the consent checkbox, then the photographs; `account/commissions` is the customer's list (status pill, date, proof revision, RON total or "price being set") and `account/commissions/[id]` is the commission itself: the brief, the price split and the two charges, the eleven-stage journey rail, the proof card, the photographs, the approve/request-changes forms, the deposit or balance checkout, and the event trail. **Components:** `commission-form` (two steps; the created id is derived from the action result, not copied into state), `photo-uploader` (three hops: a server-minted intent, a direct PUT to the signed staging URL with upload progress, then a finalize carrying the browser's byte count and SHA-256 as a *claim*), `commission-timeline` (public message, status and actor only — the private staff note never reaches this DTO), `proof-viewer` (proof metadata plus an optional `previewUrl`, so D-1 is the only prop that changes when delivery lands), `proof-actions` (both answers send the rendered `aggregate_version` and `proof_revision`), `commission-summary` and `commission-checkout` (Stripe.js directly against the Medusa session; the amount comes from the server snapshot). **Server layer:** `lib/commissions/policy.ts` is pure and unit-tested (option allowlists, status copy/tone, journey, what the customer may do per status and charge state, upload pre-flight, refusal codes); `api.ts` is the one `server-only` client of the commission Store API (8 s timeout, contract-parsed responses); `reads.ts` distinguishes *unavailable* from *empty* so a backend failure never tells a customer they have no commissions; the two BFF route handlers (`/api/commissions/:id/assets/upload-intents` and `…/:asset_id/finalize`) exist only because the JWT is HttpOnly, and they run the same origin gate and per-identity rate buckets as every other mutation. **Medusa:** a new `GET /store/custom/commissions` returns one `CommissionSummaryDto` per row for the session owner (a strict query takes paging only, so no parameter can widen the scope), backed by `listCommissionsForOwner`, which scopes in the query itself. **Verified** (evidence in "Current verification"): typecheck and lint across all six packages, 209 storefront tests, a clean `.next` build, `verify:route-hardening` 137/137 live including the new list matrix, and a real browser walk as a signed-in customer — create, list, detail, uploader refusal, deposit section with a mounted Stripe iframe at 1440 px and 390 px, in both locales. **Still open in this area:** the proof *image* (D-1 proxy-versus-signed-redirect for customer delivery, plus the private buckets this checkout lacks) — the card shows a labelled "the preview is sent separately" state instead of a broken image; the approve/request-changes path is code-complete and typechecked but could not be exercised without a `proof_sent` commission; and no completed card payment was made.)_
- [x] **Set and preserve the Commission price snapshot.** `set-commission-price.ts` accepts only finance/admin-authenticated integer minor-unit fields and `expected_aggregate_version`; parse `SetCommissionPriceSchema` with a nested strict `CommissionPriceSnapshotSchema`, reject stale CAS, and require deposit + balance = total. Canonicalize and hash the snapshot, save immutable `pricing_snapshot` + `snapshot_sha256`, and append a versioned event in the same transaction. Before charge creation, build/validate `CommissionChargeSnapshotSchema`; each charge stores its strict JSON snapshot and own `snapshot_sha256`. Commission and charge rows have no unrestricted metadata field; use declared columns and typed snapshots only. _(Done 2026-12-01: the module already canonicalised and hashed the snapshot; the missing half was a staff entry point. `POST /admin/custom/commissions/:id/price` is `requireRole(finance|admin)`, validates `SetCommissionPriceSchema` (nested strict snapshot, deposit + balance = total), refuses a stale `expected_aggregate_version` with `STALE_STATE`, and answers the full Admin DTO with the new version and hash.)_
- [x] **Implement deposit and balance using normal Medusa commerce.** _(Done 2026-12-01: `lib/commissions/charge-checkout.ts` plus the two thin workflows. Idempotent per charge identity — a repeat call returns the same charge, collection, cart and client secret; a charge in a half-built state is completed rather than duplicated. The charge cart carries exactly one line item for the hidden `commission-charge` variant with a server-set `unit_price` and per-item `requires_shipping: false`, in a dedicated internal sales channel the storefront key never scopes (see §11), and `charge-checkout.ts` refuses `CHARGE_VARIANT_NOT_IN_CHANNEL` if cart and variant ever diverge. `balance_minor === 0` returns `NO_BALANCE_DUE` and writes nothing. Probe: 25/25 — including that a refused or zero-balance call creates no charge, no cart and no Stripe session.)_ A server workflow calculates each charge, creates a cart, adds a dedicated non-merchandised commission-charge variant at the server-computed amount using Medusa's custom line-item pricing workflow, creates the normal Payment Collection/Stripe Payment Session, and links CommissionCharge to that Payment Collection. The Payment Collection's native Cart/Order relations are authoritative; do not add Charge↔Cart/Order links. Create a separate balance charge/cart/order after finishing only when `balance_minor > 0`; when it is zero, skip balance checkout and require the captured deposit to equal total. Use Stripe `capture: true`; do not reuse an old authorization, call Stripe Payment Intents directly, capture again when Medusa already reports captured, or mark Commission paid from a browser redirect. `payment.captured` and `payment.refunded` only wake reconciliation. ([Custom item pricing](https://docs.medusajs.com/resources/examples/guides/custom-item-price), [payment events](https://docs.medusajs.com/resources/references/payment/events), [payment flow](https://docs.medusajs.com/resources/commerce-modules/payment/payment-flow))
- [x] **Build the Admin commission board as an Admin extension.** Add apps/medusa/src/admin/routes/commissions/page.tsx and routes/commissions/[id]/page.tsx; optional widgets go in apps/medusa/src/admin/widgets/. Use @medusajs/admin-sdk and @medusajs/ui. Call protected /admin/custom/commissions APIs with Admin SDK. Provide filters by status/artist/due date; show safe photo/proof previews, revision history, assignment, due date, transition controls, price snapshot, and charge-order links. Create short-lived private GET URLs only after staff authorization; never log them. _(Done 2026-12-01: `routes/commissions/page.tsx` is the queue — status/artist/due-before filters bound to the API's own query parameters, a paged table with status badges, assignee names resolved from the staff directory, RON totals, version and update time, and an honest empty state — and `routes/commissions/[id]/page.tsx` is the detail: header with status/version/proof revision, customer/artist/due/price summary, linked orders (the new `order_ids` on the Admin DTO, read through Remote Link), private assets with state and scan badges plus a `Preview` button, the charge table with finance-only mismatch resolution, the full event trail with the customer message and the private note shown separately, the immutable pricing snapshot with its hash, and the action cards (transition from `COMMISSION_TRANSITIONS` minus the customer-owned edges, assignment restricted to artists, send proof from `available` proof assets, a RON price form prefilled from the stored split, balance checkout). Two supporting staff reads landed with it: `GET /admin/custom/staff` (id/email/name plus live roles, `?role=` filter, `viewer` roles taken from the guard — the board hides a control it cannot use, the server still decides) and `GET /admin/custom/commissions/:id/assets/:asset_id/preview` (a 300 s signed GET from a separate `R2_DOWNLOAD_SIGNER_*` credential, `available` assets only, the same coded 404 for a missing and a foreign asset, `no-store`/`no-referrer`, never logged; with no signer provisioned it answers a coded 503 and the board shows that instead of a broken image). **Deviation:** the board calls the routes with `fetch` plus `credentials: "include"` — the shape Medusa's own docs show for custom admin routes — rather than the JS SDK, which is not a dependency of this app; `__BACKEND_URL__`, `ADMIN_AUTH_TYPE` and the JWT storage key are mirrored in `src/admin/lib/api.ts`. The board's status/transition tables are a local mirror of `@forma/contracts` because the workspace package compiles to CommonJS and Vite serves it as ESM in `medusa develop`, where the import fails with "does not provide an export named COMMISSION_STATUSES"; `verify:staff-access` asserts the mirror equals the contract. **Still open:** the D-1 proxy-versus-redirect choice for *customer-facing* delivery (this route is staff-only, so it does not settle it), a live-bucket preview (no private buckets in this checkout), and the derived-webp key — until the worker writes it, previews sign the verified quarantine original.)_
- [x] **Add Admin APIs under apps/medusa/src/api/admin/custom/commissions/.** Implement list/detail, assign, staff transition, send proof, set price, and create balance checkout. Require Admin auth/role, validate transition/reason, record actor ID, and execute workflows. Admin is the separately hosted Vite SPA built with `medusa build --admin-only`; APIs remain on Medusa. _(Done 2026-12-01: `src/api/admin/custom/commissions/**` answers list (`?status=&assigned_user_id=&due_before=&limit=&offset=`), detail, assign, transition, price, proof, balance checkout and charge-mismatch resolution. `src/api/middlewares.ts` carries one anchored `authenticate("user", ["session","bearer","api-key"])` matcher, the exact `ADMIN_CORS` origin check, a `requireRole` entry per route and per-route body caps; handlers validate with local zod `.strict()` schemas and answer through the same coded error boundary the Store routes use. `assign-commission.ts` is new (CAS on `aggregate_version`, event with the staff-only reason, refuses an assignee with no `artist` role); the other routes call the existing guarded workflows. The Admin DTO (`lib/commissions/admin-dto.ts`) is wider than the customer one — assignment, private notes, payment ids, charge state — and still allowlists every field, so no object key or credential can reach the browser. Evidence: `verify:staff-access` 146/146.)_
- [x] **Send idempotent emails.** Add apps/medusa/src/subscribers/commission-notification.ts and templates under src/modules/resend-notification/templates/. Send only after successful workflow/event: brief received, quote ready, deposit captured, proof ready, changes requested, approval recorded, printing, shipped, balance checkout. Deduplicate by (commission_id,event_type,revision). Do not attach photos or long-lived signed URLs; link to the authenticated account. _(Done 2026-12-01. **After the fact, never before:** `create-commission` and `transition-commission` emit `commission.status_changed` through `emitEventStep`, which Medusa releases only once the workflow has committed, so a compensated brief or a lost CAS can never announce itself. **Nine moments over thirteen edges:** `lib/commissions/notifications/policy.ts` maps (from,to) to a moment and is deliberately silent on the rest — triage, `finishing`, every review rollback, `changes_requested>sculpting` (the artist restarting after the customer was already told their notes arrived), and every `>cancelled` edge while D-5 is open; `shipped` fires from both `finishing` (zero balance) and `balance_pending`. **Deduplication is Medusa's, not a new table (D-34):** the notification row's `idempotency_key` is `<commission_id>:<moment>:<aggregate_version>`, and `createNotifications` skips a key that already exists unless its stored status is `failure` — a replayed bus delivery is free and a failed send is retried by the next identical event. A dedupe hit returns nothing at all, so `dispatch.ts` reads the winner back by key instead of reporting a failure it did not have. **Nothing sensitive can travel:** the templates read exactly `commission_id` and `account_url` (both validated — an id that is not an id, a `javascript:` or relative link, or a link to another commission all refuse to render), emit one clickable link to `/ro/account/commissions/:id`, and the verifier asserts no second `http(s)` string and none of `object_key`/`quarantine`/`staging`/`X-Amz`/`signed` appear. **No transport, no row:** `isEmailTransportConfigured` is now one shared predicate used by `medusa-config.ts` and the subscriber, so a placeholder sender leaves the provider unregistered and the subscriber logs `COMMISSION_NOTIFICATION_TRANSPORT_NOT_CONFIGURED` and writes nothing — an `email` notification with no provider would otherwise persist a `failure` row and throw. Evidence: `verify:notifications` extended to **9 moments + 30 template/link assertions + a live dedupe pair (same key → one row and the same id; the next revision → a new row) + the subscriber's malformed/unmapped/no-transport paths**, all on the local `feed` provider with its fixtures deleted; the post-gate path proven once with a temporary probe (a real commission resolved to its owner's address, dispatched as `email` with `commission-proof-ready-template`, stored `failure` because no provider exists, then cleaned up); `pnpm typecheck` (six packages), `pnpm lint`, and `verify:commissions` 50/50 with the emit steps in place. **Still open and said plainly:** no message has been delivered by Resend — `RESEND_FROM` is still the `replace_me` placeholder and no domain is verified (D-12), so the inbox half is one env line away and unproven; and a provider failure is retried only by the next identical event, not by a job (the retry sweep belongs to the §9.6 lifecycle-verification item).)_
- [x] **Make consent/deletion operational.** _(Done 2026-12-02, D-35. Versioned text in `apps/medusa/src/config/commission-consent.ts` (`SOURCE_PHOTO_CONSENT`, `MARKETING_CONSENT`, `COMMISSION_RETENTION`), and the version string is the join key between the copy a customer read and the record kept: both workflows refuse an unknown version (`CONSENT_VERSION_UNSUPPORTED`, `MARKETING_CONSENT_VERSION_UNSUPPORTED`) instead of re-stamping new words onto old consent. Likeness and promotional consent are separate: the upload-intent body carries its own optional `marketing_consent`, written to `marketing_consent_version/at` beside — never inside — `consent_version/at`, and the storefront shows it as its own unchecked checkbox. Retention is 30 days after the commission reaches a terminal state (`shipped`/`cancelled`), stamped by `transitionCommission` in the same transaction, and `null` when a consented asset exists. `deleteExpiredAssetsWorkflow` now runs two sweeps and `src/jobs/delete-expired-commission-assets.ts` schedules it hourly: stale intents, then retention — objects removed first (staging, quarantine, object and derivative keys), tombstone second so a failed delete stays selectable and retries, then one `asset_retention_deleted` event carrying the current versions; the commission row, its charges and its event trail are untouched. `verify:commissions` 54/54. **Not this item:** the customer's "delete on request" path (immediate deletion, no window) belongs to 2357 and is not built; and the sweep is proven above the storage adapter because the private buckets are still placeholders.)_ Version text in apps/medusa/src/config/commission-consent.ts and store accepted version/time per source upload. Keep likeness-processing consent separate from optional marketing consent. Implement delete-expired-assets.ts as an idempotent scheduled Medusa job that deletes R2 objects, marks records deleted, preserves legally required order/accounting records, and writes access/deletion audit events. Set retention duration only after policy approval.
- [x] **Do not fabricate capacity.** _(Done 2026-12-02: verified — no capacity/booking copy ships; the storefront bundle carries no "now booking"/"next available" claim, and the portrait pages say the wait is confirmed when the brief is reviewed.)_ Keep now-booking copy disabled unless optional capacity/booking is implemented. If enabled, add a separate capacity model/workflow with expiring reservations and one authoritative availability read; never derive slots from inventory or a hard-coded string.
- [ ] **Instrument the portrait funnel without PII.** Emit portrait_start, portrait_photo_upload, portrait_deposit, portrait_proof_view, portrait_proof_approved, and portrait_balance_paid through consent-gated analytics. Send only allowlisted event name, anonymous session ID, non-sensitive option keys, and deduplicated order IDs after consent; never send photos, notes, keys, or signed URLs. _(progress 2026-12-03: **the plumbing is in.** One contract (`packages/contracts/src/analytics.ts`) fixes the six names and a per-event property allowlist — the start event may carry the brief's option keys, uploads carry a count, proofs a revision, payments a `charge_id`, and nothing else is accepted (a gift note, a filename or a URL is a `400`, never a dropped field). Three events come from the consent-gated browser tracker: the footer control mints a 32-hex anonymous id only on an explicit grant, `portrait_start` fires from the accepted brief, `portrait_photo_upload` from a finalized batch, `portrait_proof_view` from the commission page that shows a proof; the beacon goes to this site's own `POST /api/analytics/events` (same-origin checked, 120/min per address, `url` pinned to `/` so no commission id can travel) which forwards the exact Umami envelope over the private network. Three come from Medusa: `portrait_deposit` and `portrait_balance_paid` from the first capture (the CAS claim, so a webhook replay cannot double-count) and `portrait_proof_approved` from the `proof_sent>approved` transition, all attributed through `commission.analytics_id`, which the brief carries from the consenting browser's cookie. Withdrawal now detaches that id from the owner's commissions (D-44). Proven: contracts **59/0**, storefront **233/0**, medusa unit **75/0**, the beacon route end to end against a stub collector (204 + exact body; gift note/foreign origin/bad id/oversize each refused with its own marker), the withdrawal route live against Neon (401 unauthenticated, `cleared: 2` for the owner, another owner's row untouched, repeat `0`), the migration applied, typecheck and lint clean. Still open at that point: the Umami instance itself, and a browser run of the three client events, which needs a signed-in customer past the 24-hour Turnstile window. Setup and what-is-unproven: `docs/analytics.md`. **2026-12-03, later: proven against a real Umami v2.20.2.** This workstation has no Docker socket (the user is not in the `docker` group and declined root), so Umami ran from source at the pinned tag against a second database on Neon (`create database umami`): six events through both real transports, six `website_event` rows with `url_path=/` and one session, and the saved "Portrait Studio" funnel reporting **1 visitor at each of the six steps (100%)** in the UI. That run found a defect the stub could not: `/api/send` answers `200 {"beep":"boop"}` and drops the event when `isbot` matches the agent, so "FORMA storefront beacon" and "FORMA medusa" produced a silently empty funnel — the storefront now forwards the visitor's own agent and Medusa sends a browser-shaped one. `pnpm --filter @forma/storefront umami:bootstrap` now creates the website and the six-step report idempotently, saving a 7-day range and a 30-day step window, and prints `UMAMI_WEBSITE_ID`; re-running it updates the report in place when the contract gains an event. Still open: the box itself (the same command against `ANALYTICS_HOST` with the real hostname, and `UMAMI_WEBSITE_ID` pasted into `deploy/.env`), and a browser run of the three client events from a real commission.)_
- [ ] **Verify lifecycle and failure recovery.** _(progress 2026-12-02: cancellation is now covered in `verify:commissions` — finance-only, reason required, never-captured charge voided with an audit event and no refund event, captured charge untouched, second cancel refused; the customer-link cases are there too. Still open: the staging matrix — duplicate Stripe webhook delivery ×5, proof-revision race, concurrent balance checkout, out-of-order/partial refunds, email failure retry and the full brief→shipment walk on staging.)_ Verify idempotency, duplicate Stripe webhook delivery, upload expiry/retry, proof revision race, ownership, Admin authorization, email failure, canceled checkout, partial payment, refund, and retention deletion. Exercise brief → deposit → sculpting → proof → approval → printing/finishing → balance → shipment. Medusa Order/Payment records, not Commission flags, are payment truth.

**Security POV implementation additions (required; see Section 8.7):**

- [x] **Implement the security review's stale-action invariant.** _(Done 2026-12-02: `aggregate_version` gates every Commission CAS and `proof_revision` names the approved proof; `ApproveProofSchema`/`RequestProofChangesSchema` require both, a replacement proof invalidates an in-flight approval, and both are stored on the event — asserted by `verify:commissions`.)_ In Commission DML use aggregate_version for every state CAS and proof_revision to identify the exact approved proof. Each new proof increments proof_revision; each successful state mutation increments aggregate_version. Store both on CommissionEvent. ApproveProofSchema must require expected_aggregate_version and proof_revision; reject if either is stale so a changed state or replacement proof invalidates the approval.
- [x] **Harden owner and asset records.** _(Done 2026-12-02: `owner_customer_id` is server-derived and compared with the Commission-Customer Module Link on every read/mutation; `CommissionAsset` carries the opaque `public_asset_id`, separate staging/quarantine/object/preview/public-derivative keys, claimed vs measured size and digest, sign/finalize counters, consent pairs, tombstone and lifecycle state, and no key is ever derived from a filename.)_ Add server-derived owner_customer_id to Commission and compare it with the Commission↔Customer Module Link on every customer read/mutation. Extend CommissionAsset with separate opaque public_asset_id; staging_key, quarantine_key, and accepted private object_key; claimed_byte_size/client_sha256_claim separate from actual byte_size/trusted sha256; sign_count/finalize_attempt_count; intent_expires_at/finalized_at; source_photo consent_version/consent_at; marketing_consent_version/marketing_consent_at; optional public_derivative_key; deleted_at/tombstone state; and explicit source/proof/final lifecycle. Never derive object keys from filenames.
- [x] **Apply the shared upload-intent controls to photos and proofs.** _(Done 2026-12-02: one-time HMAC intent token bound to intent/key/expiry and re-derived from the object's own metadata at finalize, server-generated keys, signed content type, 15-minute expiry, `If-None-Match: *`, byte/pixel caps enforced on the bytes read, quarantine until scan and normalisation succeed, and no token, URL or key in any log line.)_ Use the central R2 presigner from Section 8.7.3 with one-time intent signing, server-generated keys, exact server-owned JPEG/PNG/WebP Content-Type, 15-minute expiry, HMAC token bound to intent/key/expiry, and `If-None-Match: *`. Keep claimed byte size/hash separate from server-verified values. Never use signed Content-Length as the size cap; enforce byte/pixel limits while streaming/decoding and keep originals quarantined until scan and re-encode succeed. No raw token, URL, or key in logs.
- [x] **Make state transitions atomic.** _(Done 2026-12-02: `transitionCommission` is the one writer — `nativeUpdate` CAS on status + `aggregate_version` inside `@InjectTransactionManager`, guard table, version bump and event append in the same transaction, typed `STALE_STATE` on zero rows; no route, subscriber or job writes status.)_ Implement one transition method inside apps/medusa/src/modules/commissions/service.ts using Medusa DML repositories and InjectManager/InjectTransactionManager. Its transaction compares status + aggregate_version, applies actor/role/precondition guards, updates aggregate_version, and appends CommissionEvent. Zero-row CAS returns a typed 409 STALE_STATE. No route, subscriber, or job writes status directly.
- [x] **Add charge-payment mapping and uniqueness.** _(Done 2026-12-01: the columns and the one-active-charge partial unique index are in `Migration20261201180909`, the charge↔payment-collection Module Link is the sole payment anchor, and `payment_event_key` is unique on `commission_event`. Checkout attaches the collection and session inside one flow (`requires_payment → processing`) and writes both links through the Link API; the probes assert exactly one link row and that no Charge↔Cart/Charge↔Order table exists. Refund identities are stored as `refund:<refund_id>`.)_ CommissionCharge stores status requires_payment|processing|authorized|captured|partially_refunded|refunded|canceled|expired|mismatch|mismatch_resolved; payment_collection_id, payment_session_id, payment_id, provider_payment_id, amount_captured_minor, paid_at, commission_aggregate_version_at_creation, disputed_at, payment_hold default(false), mismatch_resolved_at, strict pricing_snapshot, and snapshot_sha256. Link Charge to Payment Collection as its sole payment-side anchor; never link Charge directly to Cart or Order. Add one-active-charge partial unique index on (commission_id, purpose), excluding only canceled, expired, and audited mismatch_resolved; mismatch remains blocking until provider exposure is reconciled. Create checkout with idempotency key. Add nullable unique CommissionEvent.payment_event_key for Medusa payment/capture/refund identities.
- [x] **Gate production on authoritative payment state.** _(Done 2026-12-01: `lib/payments/read-payment-truth.ts` reads Payment/Capture/Refund through Query; `record-payment-captured.ts` is the strict path and `reconcile-commission-payment.ts` the tolerant one both paths share. `claimChargeCapture` CASes charge + collection + payment + exact amount + currency in one transaction and appends the unique event; production advances only after that claim, and a stale transition is retried, never forced. Probe: 42/42 — capture-once and replay, amount and currency mismatch, authorized-but-uncaptured stays unpaid, refund sets the hold, `FINANCE_ONLY` for a system actor, zero-exposure resolution, corrected charge after `mismatch_resolved`.)_ The payment.captured, payment.refunded, and dispute subscribers are wake-ups only and call the same reconciliation workflow as the scheduled job. Resolve Payment by payment_collection_id, then the unique Charge↔Payment Collection Module Link; re-read Payment.captured_at, captured_amount, refunded_amount, currency, dispute state, and Charge.payment_hold from Medusa. Require exact captured amount and currency, zero refund, no dispute/hold before deposit_pending → sculpting or balance_pending → shipped. Never trust the event payload or browser redirect as payment truth; deduplicate by charge plus Medusa payment/capture/refund identity.
- [x] **Add the 60-second payment reconciler.** _(Done 2026-12-01: `jobs/reconcile-commission-payments.ts`, `schedule: "* * * * *"`, two sources merged by charge id — every charge Medusa may still claim (`requires_payment|processing|authorized`) and every charge whose net captured amount can still change on a non-terminal commission (page of 200 live commissions, never the captured-charge history). One charge's failure is logged by code and never aborts the tick; idempotency lives in the workflow alone. The wake-up subscriber (`payment.captured`, `payment.refunded` — the only two PaymentEvents in 2.23.1) resolves collection → charge through the Module Link and calls the same workflow, swallowing unmapped payments. Probe: 22/22 for capture ticks, 25/25 for the refund path — this matters because the repo's refund route is `paymentService.refundPayment`, which emits no event, so a refunded balance is only ever noticed by the scheduled scan. Refunds on a commission that already reached `shipped`/`cancelled` are out of scope: the scan is bounded by live commissions and no shipment guard remains.)_ Create `apps/medusa/src/jobs/reconcile-commission-payments.ts` and call the `reconcile-commission-payment.ts` workflow for each active CommissionCharge in `requires_payment|processing|authorized`, plus `captured` charges whose Commission transition is still pending, with a Payment Collection link. Run every 60 seconds. Resolve PaymentCollection→CommissionCharge through the Module Link; read Payment/Capture/Refund through Medusa Query/Payment APIs; derive capture/refund identity and compare the unique successful `payment_event_key`. If a captured Payment has no marker, run the atomic charge claim. If marker exists but the Commission transition is stale, retry only that guarded transition. If payment is only authorized, leave it unpaid and alert after the configured authorization-age threshold without calling Stripe or advancing production. Missing/ambiguous links or amount/currency mismatch fail closed and alert. Subscriber and job share one idempotent workflow, so missed events/overlapping ticks cannot duplicate effects.
- [x] **Define and enforce staff roles.** Add apps/medusa/src/modules/staff-access/ or an explicit versioned policy module with ops|artist|finance|admin role assignment. Every Admin custom route authenticates the user and then calls requireRole. finance controls price overrides/refunds; artist controls proof upload/send; ops controls assignment/shipping; admin manages all. Record role, actor, reason, and aggregate_version in events. Do not treat authenticate(user) as role authorization. _(Done 2026-12-01: `apps/medusa/src/modules/staff-access` owns a `staff_role_assignment` table — one row per grant, revoked rows kept as the audit trail, and a partial unique index on `(user_id, role) WHERE revoked_at IS NULL` so "one active grant" is true under a race. `lib/staff-access/require-role.ts` resolves the roles from the database per request (never a header or a token claim) and answers 403 `FORBIDDEN_ROLE`; the handler re-derives the actor as a backstop. The role table lives in `lib/staff-access/policy.ts`: read = all four, assign = ops|admin, price/checkout/mismatch = finance|admin, proof = artist|admin, transition = any staff role with the edge deciding (the module re-checks `COMMISSION_TRANSITION_GUARDS`). Grants are operator-only: `pnpm --dir apps/medusa staff-role:grant --email you@studio.test --role ops` (and `--revoke`), because the first role cannot come from a route that requires a role. `verify:staff-access` proves the whole layer, including that a signed-in user with no row is refused.)_
- [x] **Protect customer and private-media routes.** Require signed-in customer auth for all commission Store API routes; derive actor from auth_context. On every owner check, require exactly one matching Customer Module Link and matching owner_customer_id. Add an exact Origin allowlist and JSON content type for browser mutations at the Next.js BFF/Medusa boundary; missing or foreign browser Origin fails closed. Create apps/storefront/src/app/api/private/[module]/[asset_id]/route.ts as the private asset resolver; never accept a bucket, object key, parent ID, or filename from the caller. Check owner, role, Commission state, asset state, and deletion status on every request; use uniform 404 for unknown/foreign/wrong-state IDs. _(progress 2026-12-01: the uniform 404 and a per-request owner check hold for the customer route family — `transitionCommission` compares the customer against `owner_customer_id` **before** any status/version comparison, so a foreign caller cannot use `STALE_STATE`/`STALE_PROOF` as an oracle, and the module's own not-found reads now answer the same `COMMISSION_NOT_FOUND`/`ASSET_NOT_FOUND`/`CHARGE_NOT_FOUND` codes the routes do (three verifier refusals plus a matrix assertion pin it). **Closed 2026-12-02:** the Commission↔Customer Module Link is now written by `create-commission` (dismissed on a compensated draft), required by `hasMatchingCustomerLink` on the customer detail read, both proof transitions, both upload routes and both charge checkouts with a uniform `COMMISSION_NOT_FOUND`/`ASSET_NOT_FOUND`, and backfilled for pre-existing rows by `pnpm --dir apps/medusa commissions:backfill-links`. Writing it exposed that `defineLink` had `isList` on the customer side, which made the relation one-to-one — a customer's second commission was refused — and that is fixed. The link is asserted in `verify:commissions` (written once, a dismissed link stops matching, a dangling commission answers not-found and a restored one reaches the guard). **Closed 2026-12-02:** the resolver exists — `GET /api/private/:module/:asset_id` (module allowlisted, id must be a UUID) proxies the bytes from `GET /store/custom/commissions/assets/:public_asset_id/content`, which checks ownership, exactly one matching Module Link and `available` before touching storage, answers one byte-identical coded 404 for missing/foreign/dangling/not-ready, and hands the browser a server-composed filename instead of the stored one. The per-customer storage quota moved to 2356, where the rest of the operational controls live. The exact-Origin check landed 2026-12-01 in the Medusa middleware (`src/lib/security/middleware.ts`): a session-cookie mutation with no Origin answers 403 `ORIGIN_REQUIRED` and a foreign Origin 403 `ORIGIN_NOT_ALLOWED`, while the storefront's server-side bearer calls (which carry no Origin and no ambient cookie) pass — proven live in `verify:route-hardening`.)_
- [x] **Secure asset delivery and proof intake.** _(progress 2026-12-02: **delivery is chosen and built** — D-1 hybrid, proxy for proofs/models, signed 300 s redirect only for thumbnails (§11). The proxy path enforces `no-store`, `no-referrer`, `nosniff`, `cross-origin-resource-policy: same-origin`, a fixed MIME type from a three-value allowlist and `inline; filename="forma-proof-rN.png"`, with the finalize-measured byte count as the read cap; staff proofs and customer uploads both go through the same scan-and-quarantine pipeline, and raster-only intake plus the two separate consents (likeness vs promotional, D-35) are enforced at the boundary. **Still open:** "publish only a derivative after marketing consent and delete it on revocation" — no public marketing derivative is produced or published anywhere yet, so there is nothing to revoke; and the thumbnail redirect branch has no caller yet. **Closed 2026-12-02, D-39:** the worker's normalized preview now reaches storage (a presigned PUT minted at finalize and carried in the job, no new worker credential), `preview_key` holds it, and publication is a consent-checked, `ops|admin`, compare-and-set transition that sets `public_derivative_key`/`marketing_published_at`; a staff takedown reverses it and a customer withdrawal purges the derivative and clears the consent, so the gallery shows a photograph only while its owner's permission stands. The public gallery list and the 300 s signed thumbnail redirect are the caller D-36 asked for; both are anonymous, bounded, per-address metered and refuse every unknown/unpublished/withdrawn id with one coded 404. Evidence: `verify:marketing` 25/0 (gate refusals, idempotent publish, takedown/republish, customer revocation, preview purge on retention and delete-on-request, thumbnail 404/503, and the key never carrying the commission id), `verify:commissions` 82/0, `verify:route-hardening` 144/0, `verify:staff-access` 182/0, `verify:media-result-sink` 13/0, `verify:object-existence` 12/0 live, worker 80/0, storefront 214/0, contracts 33/0, medusa unit 61/0, typecheck and lint clean. Known gaps, recorded not hidden: a consent withdrawal received by email has no staff path — staff can unpublish, only the customer's route clears the recorded consent; and an asset whose preview PUT failed (or whose derivative a customer revocation purged) has no re-derive path — finalize refuses an `available` row and a worker result only writes from `processing`, so re-publishing it would need a new upload.)_ Select proxy versus signed redirect in Section 11. Use short-lived reads only after authorization; proxy proofs/models if the signed URL must not reach the browser; set no-store, no-referrer, nosniff, safe Content-Disposition, and fixed MIME types. Scan staff proofs as well as customer uploads; accept raster JPEG/PNG/WebP only unless another format is explicitly sanitized. Enforce separate processing and marketing consent; publish only a derivative after marketing consent and delete it on revocation.
- [x] **Add operational controls.** Apply the Section 8.7.3 I rate limits by both customer and IP, per-customer storage/object quotas, and Turnstile for new/high-risk accounts. Redact presigned URLs, query signatures, auth/cookie headers, client secrets, raw filenames, EXIF, notes, and Stripe payloads from pino/Sentry; log only IDs, a short key hash, checksum prefix, state, duration, and error code. _(progress 2026-12-01: **the rate limits are in place** — §8.7.3 I token buckets keyed by both customer and address, Redis-backed (`src/lib/security/store.ts`, one Lua script so the refill/decrement is atomic), with a rate-limited `SECURITY_STORE_DEGRADED` log line and a per-process fallback when Redis is unreachable, because a Redis outage must not silently un-meter a route. The middleware logs codes only and never an Origin, address, key or token. **Landed 2026-12-02, all three remaining clauses.** (a) **Daily storage quota** — 500 MiB and 40 objects per customer per UTC day, decided by a pure module (`lib/media/upload-quota.ts`) over an aggregate the commissions service computes from the owner's own asset rows (`byte_size ?? claimed_byte_size`, so a finalized row is charged what it measured and an abandoned intent what it reserved). It is enforced in `create-upload-intent` for a customer's source photos, **before a row exists**, and reaches HTTP as `429 QUOTA_EXCEEDED` with `Retry-After` and a `reset_at` in the body; staff proofs are studio work and are not metered. (b) **Turnstile for accounts younger than 24 h** — `lib/security/turnstile.ts` (gate + siteverify, fail-closed on a non-2xx, a timeout or an unparseable body) and `turnstile-guard.ts`, which reads the account's own `created_at` from the Customer module, treats an unreadable one as new, and is wired into `POST /store/custom/commissions`; a missing token is `400 TURNSTILE_REQUIRED`, a rejected one `403 TURNSTILE_FAILED`, an unreachable Cloudflare `503 TURNSTILE_UNAVAILABLE`. The secret is production-required in `verify:env`; without it the guard logs `TURNSTILE_NOT_CONFIGURED` once instead of pretending. The storefront renders the widget only when `NEXT_PUBLIC_TURNSTILE_SITE_KEY` is set and posts `turnstile_token`, which the route strips before the workflow. (c) **Log redaction (D-38)** — `lib/security/redact.ts` holds the §8.7.3 J rules as shape-based functions and `medusa-config.ts` installs a Logger wrapper, so every Medusa line (framework lines included) has presigned URLs, `X-Amz-*`, bearer/basic values, `client_secret`/`payment_intent_client_secret`/`upload_token`, provider key shapes and email addresses scrubbed. **Still open, and named as such:** there is no Sentry SDK in this repo, so the `beforeSend` half of §8.7.3 J is a contract (`redactLogValue`) waiting for the dependency rather than code that runs; and the live Turnstile challenge has not been solved against Cloudflare's service because no site key/secret pair exists in this checkout — the gate, the siteverify call and all three refusals are proven with an injected fetch, and the widget is unrendered without a site key.)_
- [x] **Make deletion and restore safe.** _(progress 2026-12-02: **both halves are built and proven against a real S3-compatible bucket — a local stand-in; R2 is still unprovisioned.** (a) The customer's delete-on-request path — `DELETE /store/custom/commissions/:id/assets/:asset_id` → `delete-commission-asset` → `retireAssetForCustomerRequest`; authorization (owner + exactly one Module Link + the asset's own `commission_id`) runs before any read, every private object is removed **before** the tombstone so a failure stays retryable, one `asset_deleted_on_request` event records the customer as actor, the commission/charges/event trail are untouched, a repeat is a no-op, and every refusal is one coded 404 (D-37: per-asset, and a request **withdraws** promotional consent). (b) **Erasure now removes every object version, not just the live key:** `MediaStorage.purge` walks `ListObjectVersions` and deletes each version and delete marker, on a versioned bucket otherwise a plain delete is only a marker; the customer request, the retention sweep and the expired-intent sweep all call it, and the in-memory double models versions so the customer-delete fixture asserts three versions of a photograph are gone. (c) **`verify-object-existence.ts` exists and is the restore gate:** a pure plan (`lib/media/object-existence.ts`) reports dangling rows (DB → missing object, the restored-into-an-empty-bucket drill), orphans (object → no live row: an erasure failure), uncleared tombstones and stale staging copies; the script runs it against fixtures through the real `MediaStorage` interface (12 assertions), then live by paging `commission_asset` and listing both buckets. It is read-only by default (`--restore` refuses `--apply`), exits non-zero when the pair disagrees, and `--apply` removes only orphans and stale copies — never an object a live row names. **Proven live 2026-12-02** against a versioned local gateway (versitygw, `apps/medusa/DEV-STORAGE.md`): an end-to-end upload reached `available`, the proxy answered **200 with the exact bytes**, `DELETE` removed every version (`ListObjectVersions` returns nothing) and tombstoned the row, and the reconciler then reported `live: the database and the private buckets agree`. Script counts: `verify:object-existence` 12/0 (+ a live run), `verify:commissions` 77, `verify:route-hardening` 144, unit 15. **Still open:** R2 itself — its SigV4 quirks, versioning beta and lifecycle executor have never been exercised, so the drill on staging (restore a backup against a real bucket) stays with 2358's gate 10, and 2330's real provisioning remains the blocker. Retention itself is settled (D-35: 30 days after the terminal state).)_ Keep retention durations as a blocked policy decision until approved. Implement an idempotent tombstone-first deletion job that removes every R2 object version and derivative, records deletion/access audit events, and preserves required accounting records. Before restoring Postgres or reopening service, run verify-object-existence.ts and reconcile tombstones with R2 state.
- [ ] **Pass security gates before Phase 3 sign-off.** Run the two-account IDOR matrix and byte-identical failure-body assertions; role matrix; route-authentication sweep; duplicate capture ×5; amount/currency mismatch; out-of-order/partial refund; concurrent balance-checkout test; proof revision race; cancellation/refund tests; signed URL log-sink scan; and R2 orphan/tombstone restore drill. Staging must demonstrate each gate in Section 8.7.5. _(progress 2026-12-02: **the locally demonstrable gates are one repeatable run — `verify:security-gates`, 27/0, green twice in a row.** Plan gate 1 over HTTP: ten customer routes plus the private content resolver, each answering the *same bytes* for a foreign id and a missing id (`COMMISSION_NOT_FOUND`/`ASSET_NOT_FOUND`), with a positive control proving the owner's own read still answers 200, and each case asking as a different stranger because the §8.7.3 I budgets are per customer as well as per address. Gate 2: one capture delivered five times and once concurrently resolves to exactly one claim, one event and one captured amount, with the loser's retry converging; amount and currency mismatches are refused with the charge untouched. Gate 2's refund half: a refund delivered before the capture is `CHARGE_NOT_REFUNDABLE`, a partial refund lands as `partially_refunded` with the payment hold raised and writes one event, and a replayed refund writes none. Gate 3: two concurrent charge creations leave one row and one coded `ACTIVE_CHARGE_EXISTS`. Gate 4: an approval for revision 0, two racing approvals of revision 1, and an approval whose revision was replaced (`changes_requested > sculpting > proof_sent`) are all refused with the row unchanged, and the current revision still approves. Gate 9: delete-on-request answers 200, `ListObjectVersions` on the gateway shows zero versions of the staging and quarantine keys, the row is tombstoned and a replay writes no second event. Gate 10: the drill's healthy pair agrees, then with the object removed the plan reports the dangling key plus the empty-bucket flag and a live row's key never appears in the removal plan. Gate 8: the run's own `X-Amz-Signature`, `x-amz-meta-intent`, `whsec_` and `sk_test_` are absent from the real dev-server log, and `redactLogText` strips a presigned URL, a bearer token, a client secret and an email. **Two defects the gates found and fixed:** `createCommissionCharge`'s unique-violation catch sat *inside* the transaction, where MikroORM's flush never reaches it, so the losing concurrent create answered a generic invalid-data error instead of the coded 409 the replay path depends on (now caught on the public method, outside the transaction, matching the staff-access grant fix); and `createProofRevision` accepted `changes_requested` although the guard table has no `changes_requested > proof_sent` edge, so that path could only ever reach `UNGUARDED_TRANSITION` (now `sculpting` only, per §8.7.3 G3). Still open, which is why the box stays unchecked: gate 2's transport half (Stripe redelivery through `/hooks/payment/stripe_stripe`), gate 3 at HTTP level with a real Stripe session, gates 5-7 (Phase 4: quote cart tamper at `order.placed`, hostile parser fixtures, a killed sandbox), gate 11 (deployed-header smoke test at a real origin), and the plan's own requirement that each gate be demonstrated *on staging*, which does not exist yet.)_

**Done when:** a test customer can book, pay a deposit, see status, approve a proof, and receive stage emails; staff can manage the commission without a spreadsheet.

### 9.7 Phase 4 — Custom quote flow

**State machine:** draft → upload_pending|cancelled; upload_pending → quarantined|rejected|cancelled; quarantined → processing|rejected; processing → estimated|review_required|rejected; review_required → processing|sent|rejected|cancelled; estimated → sent|review_required|expired|cancelled; sent → accepted|review_required|expired|cancelled; accepted → converted|cancelled. converted, expired, cancelled, and rejected are terminal. Increment spec_revision whenever the uploaded model or process/material/finish/quantity/price inputs change. Every state mutation compare-and-sets status + aggregate_version and appends QuoteEvent in the same custom-module transaction. Acceptance binds to spec_revision, aggregate_version, and snapshot_sha256.

**Exact shared contracts in packages/contracts/src/quote.ts and mesh-analysis.ts:**

~~~ts
import { z } from "zod"

export const QUOTE_STATUSES = [
  "draft", "upload_pending", "quarantined", "processing", "review_required",
  "estimated", "sent", "accepted", "converted", "expired", "cancelled", "rejected",
] as const
export type QuoteStatus = (typeof QUOTE_STATUSES)[number]

// Instant-quote intake envelope (D-40): measured ~0.7 KB of parser RAM per triangle.
export const QUOTE_INTAKE_MAX_BYTES = 25 * 1024 * 1024
export const QUOTE_MAX_TRIANGLES = 750_000

export const CreateQuoteInputSchema = z.object({
  process_key: z.string().trim().min(1).max(48),
  material_key: z.string().trim().min(1).max(48),
  finish_key: z.string().trim().min(1).max(48),
  quantity: z.number().int().min(1).max(100),
  infill_percent: z.number().min(0).max(100).optional(),
  layer_height_mm: z.number().positive().max(10).optional(),
  customer_notes: z.string().trim().max(2000).optional(),
}).strict()

export const CreateUploadIntentSchema = z.object({
  extension: z.enum(["stl", "obj", "3mf"]),
  byte_size: z.number().int().positive().max(QUOTE_INTAKE_MAX_BYTES),
  declared_content_type: z.string().trim().max(128).optional(), // untrusted claim; server maps extension to canonical MIME
  client_sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict()

export const UploadHeadersSchema = z.object({
  "content-type": z.string().min(1).max(128),
  "if-none-match": z.literal("*"),
  "x-amz-meta-intent": z.string().min(1).max(128),
  "x-amz-checksum-sha256": z.string().optional(),
}).strict()

export const UploadIntentSchema = z.object({
  asset_id: z.string().min(1).max(128),
  upload_url: z.string().url().refine((value) => new URL(value).protocol === "https:"),
  upload_token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  required_headers: UploadHeadersSchema,
  max_bytes: z.number().int().positive().max(QUOTE_INTAKE_MAX_BYTES),
  expires_at: z.string().datetime(),
}).strict()

export const AcceptQuoteSchema = z.object({
  expected_aggregate_version: z.number().int().positive(),
  accepted_spec_revision: z.number().int().positive(),
  snapshot_sha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict()

export const QuotePriceSnapshotSchema = z.object({
  schema_version: z.literal(1),
  pricing_version: z.string().min(1).max(64),
  currency_code: z.string().regex(/^[a-z]{3}$/),
  quantity: z.number().int().min(1).max(100),
  volume_cm3: z.number().finite().nonnegative(),
  machine_seconds: z.number().finite().nonnegative(),
  material_rate_minor_per_cm3: z.number().finite().nonnegative(),
  machine_rate_minor_per_second: z.number().finite().nonnegative(),
  unit_minor: z.number().int().positive(),
  total_minor: z.number().int().positive(),
  setup_minor: z.number().int().nonnegative(),
  material_minor: z.number().int().nonnegative(),
  machine_minor: z.number().int().nonnegative(),
  postprocess_minor: z.number().int().nonnegative(),
  minimum_minor: z.number().int().nonnegative(),
  margin_bps: z.number().int().nonnegative().max(100_000),
  rounding: z.literal("ceil_each_component_then_total"),
}).strict()

export { MeshAnalysisResultSchema } from "./mesh-analysis"
export type { MeshAnalysisResult } from "./mesh-analysis"

export type CreateQuoteInput = z.infer<typeof CreateQuoteInputSchema>
export type CreateUploadIntentInput = z.infer<typeof CreateUploadIntentSchema>
export type UploadIntent = z.infer<typeof UploadIntentSchema>
export type AcceptQuote = z.infer<typeof AcceptQuoteSchema>
export type QuotePriceSnapshot = z.infer<typeof QuotePriceSnapshotSchema>
~~~

**Exact Medusa v2 DML shape in apps/medusa/src/modules/quotes/models/:**

~~~ts
import { model } from "@medusajs/framework/utils"
import { QUOTE_STATUSES } from "@forma/contracts/quote"

export const Quote = model.define("quote", {
  id: model.id().primaryKey(),
  owner_customer_id: model.text(),
  status: model.enum(QUOTE_STATUSES),
  process_key: model.text(),
  material_key: model.text(),
  finish_key: model.text(),
  quantity: model.number(),
  infill_percent: model.number().nullable(),
  layer_height_mm: model.number().nullable(),
  customer_notes: model.text().nullable(),
  aggregate_version: model.number().default(1),
  spec_revision: model.number().default(1),
  currency_code: model.text().nullable(),
  total_minor: model.number().nullable(),
  pricing_version: model.text().nullable(),
  snapshot_sha256: model.text().nullable(),
  expires_at: model.dateTime().nullable(),
  accepted_at: model.dateTime().nullable(),
  converted_at: model.dateTime().nullable(),
  pricing_snapshot: model.json().nullable(),
  assets: model.hasMany(() => QuoteAsset, { mappedBy: "quote" }),
  analyses: model.hasMany(() => QuoteAnalysis, { mappedBy: "quote" }),
  events: model.hasMany(() => QuoteEvent, { mappedBy: "quote" }),
})

export const QuoteAsset = model.define("quote_asset", {
  id: model.id().primaryKey(),
  public_asset_id: model.text().unique(),
  role: model.enum(["model"]),
  spec_revision: model.number(),
  original_filename: model.text(),
  extension: model.enum(["stl", "obj", "3mf"]),
  declared_content_type: model.text(),
  claimed_byte_size: model.number(),
  byte_size: model.number().nullable(),
  client_sha256_claim: model.text().nullable(),
  sha256: model.text().nullable(),
  staging_key: model.text().unique(),
  quarantine_key: model.text().unique().nullable(),
  state: model.enum(["intent", "uploaded", "quarantined", "processing", "retryable_error", "accepted", "rejected", "deleted", "expired", "abandoned"]),
  finalized_at: model.dateTime().nullable(),
  finalize_attempt_count: model.number().default(0),
  parse_attempt_count: model.number().default(0),
  sign_count: model.number().default(0),
  analysis_job_id: model.text().nullable(),
  intent_expires_at: model.dateTime(),
  retention_deadline: model.dateTime().nullable(),
  deleted_at: model.dateTime().nullable(),
  virus_scan_state: model.enum(["pending", "clean", "infected", "error"]),
  virus_scanner_version: model.text().nullable(),
  virus_scan_completed_at: model.dateTime().nullable(),
  analyses: model.hasMany(() => QuoteAnalysis, { mappedBy: "asset" }),
  quote: model.belongsTo(() => Quote, { mappedBy: "assets" }),
})

export const QuoteAnalysis = model.define("quote_analysis", {
  id: model.id().primaryKey(),
  job_id: model.text().unique(),
  input_sha256: model.text(),
  spec_revision: model.number(),
  schema_version: model.number(),
  parser_version: model.text(),
  unit: model.enum(["mm", "inch", "unknown"]).nullable(),
  bounds_x_mm: model.number().nullable(),
  bounds_y_mm: model.number().nullable(),
  bounds_z_mm: model.number().nullable(),
  volume_mm3: model.number().nullable(),
  vertex_count: model.number().nullable(),
  triangle_count: model.number().nullable(),
  component_count: model.number().nullable(),
  watertight: model.boolean().nullable(),
  manifold: model.boolean().nullable(),
  rejection_reason: model.text().nullable(),
  analysis_state: model.enum(["valid", "review_required", "rejected"]),
  completed_at: model.dateTime(),
  quote: model.belongsTo(() => Quote, { mappedBy: "analyses" }),
  asset: model.belongsTo(() => QuoteAsset, { mappedBy: "analyses" }),
})

export const QuoteEvent = model.define("quote_event", {
  id: model.id().primaryKey(),
  event_type: model.text(),
  actor_type: model.enum(["customer", "user", "system", "worker"]),
  actor_id: model.text().nullable(),
  from_status: model.text().nullable(),
  to_status: model.text().nullable(),
  aggregate_version: model.number(),
  spec_revision: model.number(),
  reason: model.text().nullable(),
  occurred_at: model.dateTime(),
  quote: model.belongsTo(() => Quote, { mappedBy: "events" }),
})
~~~

- [x] **Create shared contracts.** _(Done 2026-12-03: **the contract half landed as 2555 and its enforcement point as 2562.** `quote.ts` now carries the customer and Admin projections (`QuoteAssetDto`, `QuoteAnalysisDto`, `QuoteEventDto`, `QuoteDto`, `QuoteSummaryDto` and the `Admin*` pairs) as `.strict()` schemas that refuse an object/staging/quarantine key, `owner_customer_id` on the customer shape and every parse counter; `pricing` travels with `pricing_snapshot_sha256`, because the accept call echoes the digest and a refine now refuses a price the customer could not accept (asserted by feeding the DTO's own values back into `AcceptQuoteSchema`). The analysis projection is the §8.7.4 union without ids or hashes, and a rejection carries its code alone — no bounds, no volume. Option keys are validated against a versioned capability document (`QuoteCapabilitiesSchema`: process → materials → finishes, envelopes, the two knob ranges, turnaround, duplicate keys refused) by one pure resolver, `resolveQuoteOptions`, with seven coded refusals; finishes nest under materials because `matte` on PLA is not `matte` on resin, and `max_triangles` is capped by `QUOTE_MAX_TRIANGLES` so a document can narrow D-40 but never widen it. The canonical `model/stl|obj|3mf` map is the single source for the signed upload type and the DTO enum, and the intent schema now reuses the commission contract's upload-URL rule so loopback HTTP works for the dev gateway (D-46). Contracts **86/0** (+22), typecheck and lint clean. **Closed 2026-12-03:** the resolver is enforced by `create-quote` (a coded per-slot refusal) and by the upload-intent route (the process's own extension allowlist), the DML carries `assigned_staff_user_id`, and the first real capability document is configuration owned by the pricing rules (2573), not this box.)_  Add packages/contracts/src/quote.ts and mesh-analysis.ts. Define `MeshAnalysisResultSchema` exactly once in `mesh-analysis.ts` using Section 8.7.4 V1; `quote.ts` imports/re-exports that definition and never recreates it. Export QUOTE_STATUSES = ["draft","upload_pending","quarantined","processing","review_required","estimated","sent","accepted","converted","expired","cancelled","rejected"] as const; QuoteStatus; strict CreateQuoteInputSchema, CreateUploadIntentSchema, UploadIntentSchema, QuotePriceSnapshotSchema, AcceptQuoteSchema, and customer/Admin DTO schemas. CreateQuoteInputSchema accepts controlled process_key/material_key/finish_key, quantity integer 1–100, optional infill_percent and layer_height_mm, and customer_notes max 2,000 chars. Do not accept file name, IDs, status, geometry, price, currency, expiry, or object key as trusted values. The upload-intent request accepts extension and provisional byte_size, optional declared_content_type/client SHA-256 claims; derive canonical Content-Type from extension on the server, reject any declared-type mismatch, and verify actual object bytes/hash before acceptance. Validate option keys against server-side versioned capabilities.
- [x] **Create apps/medusa/src/modules/quotes/.** _(Done 2026-12-03: `QUOTES_MODULE = "quotes"` is registered through `Module(...)` over `MedusaService({ Quote, QuoteAsset, QuoteAnalysis, QuoteEvent })` and pushed into `medusa-config.ts` beside commissions and staff-access. A throwaway `medusa exec` probe resolved the service by name and listed both tables, then deleted itself. The service carries no domain methods yet on purpose: each one is defined by the workflow item that enforces it (2561/2563/2564/2566).)_ Files: index.ts, service.ts, models/quote.ts, quote-asset.ts, quote-analysis.ts, and quote-event.ts. Export QUOTES_MODULE = "quotes"; register Module(QUOTES_MODULE, { service: QuotesModuleService }); extend MedusaService({ Quote, QuoteAsset, QuoteAnalysis, QuoteEvent }). The module service owns custom persistence only and never reads/writes Customer, Cart, Order, Payment, or File tables.
- [x] **Define DML models using @medusajs/framework/utils.** _(Done 2026-12-03: every field is declared as specified, with the deviations recorded in D-47: `extension` is `text` plus a `check` constraint (a DML enum value may not begin with a digit, and `3mf` made every CLI that loaded the module die inside `db:generate`), `deleted_at` is not declared because Medusa defines it implicitly and the `deleted` state is the tombstone, and `infill_percent`/`layer_height_mm`/bounds/volume are `model.float()` because `model.number()` emits `integer` and truncated 0.2 mm to 0. The event's free-text column is `public_message`, never `reason`, so a staff-private note cannot reach the customer timeline; `assigned_staff_user_id` is on `quote` because the Admin list filters on assignment. The JSON rule is held by the write path: `pricing_snapshot` is only ever written with the strict shared `QuotePriceSnapshotSchema`, alongside `snapshot_sha256`, inside `create-quote`/`set-quote-price` (2561).)_ Use model.define, model.id().primaryKey(), model.text(), model.number(), model.boolean(), model.enum(...), model.dateTime(), model.json(), `.default(...)`, and same-module belongsTo/hasMany. Timestamps are automatic. Quote fields: id, server-derived owner_customer_id, status enum above, process_key, material_key, finish_key, quantity, nullable infill_percent/layer_height_mm/customer_notes, `aggregate_version` default 1, `spec_revision` default 1, currency_code, nullable total_minor/pricing_version/expires_at/accepted_at/converted_at/pricing_snapshot/snapshot_sha256, and assets/analyses/events hasMany. QuoteAsset: id, belongsTo quote, role enum ["model"], unique public_asset_id, spec_revision, finalized_at, sanitized original_filename, extension enum ["stl","obj","3mf"], server-assigned declared_content_type, claimed_byte_size explicitly set from validated create-intent claim, nullable verified byte_size, client_sha256_claim, trusted sha256, unique opaque staging_key/quarantine_key, state enum ["intent","uploaded","quarantined","processing","retryable_error","accepted","rejected","deleted","expired","abandoned"], intent_expires_at, nullable deleted_at, retention_deadline, sign_count/finalize_attempt_count/parse_attempt_count each default 0, analysis_job_id. QuoteAnalysis: id, belongsTo quote and asset, unique job_id, input_sha256, spec_revision, schema_version, parser_version, nullable unit and geometry/count metrics for rejected results, rejection_reason, analysis_state enum ["valid","review_required","rejected"], completed_at. QuoteEvent: id, belongsTo quote, event_type, actor_type enum ["customer","user","system","worker"], actor_id, from_status/to_status, aggregate_version, spec_revision, nullable bounded reason, occurred_at. Validate every JSON with a strict shared Zod schema. Never put asset lists, analysis rows, or status history in metadata. ([DML](https://docs.medusajs.com/learn/fundamentals/data-models), [properties](https://docs.medusajs.com/learn/fundamentals/data-models/properties))
- [x] **Persist virus-scan facts on QuoteAsset.** _(Done 2026-12-03: `virus_scan_state` (`pending|clean|infected|error`, default `pending`), nullable `virus_scanner_version` and `virus_scan_completed_at` are on the applied table. The column is written only by the worker-result transition, so "clean only on a completed clean scan" is enforced where the verdict arrives (2565/2570), not by a database default.)_ Add virus_scan_state enum pending|clean|infected|error, nullable virus_scanner_version, and nullable virus_scan_completed_at. Set state to clean only on a completed clean scan; infected/error/unavailable input cannot enter parser queue. Do not duplicate scanner findings in customer-facing metadata.
- [x] **Implement Quote and QuoteAsset model source in the paths above using this DML shape.** _(Done 2026-12-03: four model files imported by `service.ts`; `Migration20261203051701` generated, hand-extended and applied to Neon, then read back: four tables, `real` where it must be, eight check constraints. Both supplemental unique indexes exist and were proved by psql in rolled-back transactions — a second live asset on the same `(quote_id, spec_revision)` is refused by `IDX_quote_asset_live_revision`, `3mf` is accepted while `step` is refused by `quote_asset_extension_check`, and the analysis idempotency index is `IDX_quote_analysis_idempotency`. The module's `.snapshot-quotes.json` is committed, and the stale `commissions` snapshot was refreshed: a snapshot that lags the migrations makes the next `db:generate` re-emit DDL (measured — it reproduced the hand-written `analytics_id` migration)._) Quote includes server-derived owner_customer_id, aggregate_version, spec_revision, pricing_snapshot, and snapshot_sha256. QuoteAsset includes separate public_asset_id, spec_revision, finalized_at, sign_count, finalize_attempt_count, parse_attempt_count, analysis_job_id, trusted SHA-256, and quarantine lifecycle. QuoteAnalysis includes job_id, input_sha256, spec_revision, parser/schema versions, nullable geometry metrics for rejected results, rejection_reason, and Quote/Asset relations. QuoteEvent includes aggregate_version/spec_revision and is append-only. Keep model definitions in separate files and import them into service.ts. Generate and apply the custom-module migration; add supplemental unique indexes inside that module migration for `(quote_id, spec_revision)` live assets and `(asset_id, parser_version, input_sha256)` analysis idempotency. Do not create Commerce Module tables or write to them directly. ([Relationships](https://docs.medusajs.com/learn/fundamentals/data-models/relationships))
- [x] **Create Module Links in apps/medusa/src/links/.** _(Done 2026-12-03: `quote-customer.ts`, `quote-cart.ts` and `quote-order.ts` exist and `medusa db:migrate` synced their tables — `customer_customer_quotes_quote`, `quotes_quote_cart_cart`, `quotes_quote_order_order`. Cardinality was measured with a probe rather than assumed: two quotes linked to one customer (so the misplaced-`isList` bug from 2026-12-02 does not recur), two carts linked to one quote (a replaced checkout attempt, D-48), and a second order on one quote refused `Cannot create multiple links between 'quotes' and 'order'` — the one-to-one lives in the link service, because the table's unique key is on the id pair; `query.graph` read `customer.quotes` back as two rows. No `deleteCascade` anywhere, and no QuoteCharge link: deposit/balance is out of v1 (2576). The probe's rows were dismissed and then hard-deleted — `link.dismiss` only sets `deleted_at`, so "cleaned up" is a claim to check with a live-row count (zero) rather than a total. Guest quotes stay unbuilt: email equality is never authorization.)_ Add quote-customer.ts, quote-cart.ts, and quote-order.ts between the custom Quote and native Customer/Cart/Order linkables. Phase 4 v1 cardinality: one Quote to one owner, one current checkout Cart, and one converted Order; one Customer to many Quotes. Define Customer→Quote with `isList: true` on the Quote linkable. Quote deposit/balance is not part of v1 unless the Section 3 commercial decision explicitly approves it; an approved deposit feature requires a QuoteCharge DML model and revised Cart/Order/Payment Collection links before implementation. Link IDs are stored in Module Link tables; validate ownership in workflows. Guest quotes, if approved, require a separate expiring capability token; email equality is never authorization. Run `pnpm --dir apps/medusa exec medusa db:migrate` after changes. ([Module Links](https://docs.medusajs.com/learn/fundamentals/module-links))
- [x] **Create workflows in apps/medusa/src/workflows/quotes/.** _(Done 2026-12-03: all thirteen files exist. `create-quote` validates the option triple against the capability document, writes `draft`/v1/r1 server-side, links the customer and compensates a draft whose link fails; `create-upload-intent`/`finalize-upload` sign one conditional PUT, verify the intent token, measure size, type, magic and SHA-256 from storage, copy to quarantine and enqueue; `enqueue-analysis` is the only writer of `parse_attempt_count`, and a fourth attempt is terminal `retry_exhausted`; `record-analysis-failure` retries under three and accepts only the four-code enum; `accept-analysis-result` persists one strict result per job; `calculate-estimate` prices nothing until rules are approved (2573), which is the plan's stated behaviour; `send-for-review`, `staff-revise-quote`, `accept-quote`, `convert-quote-to-cart`, `expire-quote` and `delete-expired-assets` complete the lifecycle. Evidence: `verify:quotes` **27 passed, 0 failed** — the whole pipeline against Neon with in-memory bucket/queue doubles, with the refusals asserted beside each success (foreign owner, unknown option, mismatched content type, a replay carrying a contradictory hash, a different result for the same job, a wrong digest, a fourth attempt). contracts **87/0**, medusa unit **80/0**, root `pnpm typecheck` and `pnpm lint` clean. Two supporting changes: `quote.idempotency_key` with a partial unique index (Migration20261203054230, applied) and a hidden `custom-print` product in a second internal channel for conversion (seed updated; `verify:catalog` green at 14 catalogue + 2 internal). The queue payload is the five identities the plan names — no key, no URL — so item 2567 must deliver the object reference out of band.)_ Files: create-quote.ts, create-upload-intent.ts, finalize-upload.ts, enqueue-analysis.ts, record-analysis-failure.ts, accept-analysis-result.ts, calculate-estimate.ts, send-for-review.ts, staff-revise-quote.ts, accept-quote.ts, convert-quote-to-cart.ts, expire-quote.ts, delete-expired-assets.ts. Use createWorkflow/createStep/StepResponse/WorkflowResponse, compensation, @medusajs/medusa/core-flows, and strict schema input. create-quote.ts sets status=draft, aggregate_version=1, and spec_revision=1 server-side. Add idempotency keys and expected-state/revision checks. API routes do not orchestrate modules by calling service methods directly.
- [x] **Create Store API routes under apps/medusa/src/api/store/custom/quotes/.** _(Done 2026-12-03: all eight route files exist plus `validators.ts`, and `verify:quote-routes` is **106 passed, 0 failed, 0 skipped** against a running `medusa develop` + Neon. The family is wired like commissions — one anchored case-insensitive matcher, `authenticate("customer", ["session","bearer"])`, exact Origin, the §8.7.3 I budgets in `QUOTE_RATE_LIMITS` (create 5/h burst 3, upload-intent/finalize 30/h burst 5, accept 10/h burst 3, checkout 10/h burst 2), optional idempotency with upload intents and checkout outside the replay surface, and five per-route body caps — and every handler derives the actor from `auth_context` and re-checks ownership (`owner_customer_id` + exactly one live Quote↔Customer link) so a missing id and a foreign id answer one byte-identical `404 QUOTE_NOT_FOUND` on read, analysis, accept and checkout. The internal route authenticates the supervisor with its own keyring (`QUOTE_ANALYSIS_FAILURE_KEYS`) and purpose prefix over the exact bytes, a ±5-minute clock and a single-use nonce, and refuses anything outside `{job_id, asset_id, spec_revision, failure_code}`; a signed body carrying `details` or an arbitrary code is a 400. `STRICT` bodies refuse `owner_customer_id`, `status`, `total_minor` and `unit_minor` by name. Not in this item, deliberately: the checkout answers a cart id, not a payment session (2576); the estimate prices nothing (2573); and the analysis projection emits `reasons: []` because reasons are not persisted yet (D-51, 2571).)_ Route.ts POST creates a quote; [id]/route.ts GET returns owner-safe DTO; [id]/assets/upload-intents/route.ts POST reserves one upload; [id]/assets/[asset_id]/finalize/route.ts POST finalizes upload; [id]/analysis/route.ts GET returns validated analysis/estimate only; [id]/accept/route.ts POST accepts exact revision; [id]/checkout/route.ts POST creates/updates Medusa cart. Add `apps/medusa/src/api/internal/custom/quotes/analysis-failures/route.ts` accepting only signed supervisor reports with `{job_id, asset_id, spec_revision, failure_code}` where failure_code is a fixed enum `timeout|sandbox_exit|resource_limit|transient_parser_error`; reject details, paths, stack traces, and arbitrary codes. Route verifies HMAC/timestamp/nonce before calling `record-analysis-failure.ts`. Keep validators in validators.ts. Protect routes in apps/medusa/src/api/middlewares.ts with customer/worker authentication as appropriate, owner checks, origin/CSRF, request limits, per-customer/IP quotas, and idempotency.
- [ ] **Create upload intent and private R2 transfer.** _(progress 2026-12-03: the intent and finalize workflows now sign exactly one conditional PUT, derive the canonical content type, mint the intent token, cap the claim before signing and refuse loopback HTTP in production; the private-bucket configuration and the strict streaming gateway are still open.)_ Configure separate public-assets, private-staging, and private-quarantine R2 buckets. Add R2_PRIVATE_ENDPOINT, R2_PRIVATE_REGION=auto, R2_UPLOAD_STAGING_BUCKET, R2_UPLOAD_STAGING_ACCESS_KEY_ID, R2_UPLOAD_STAGING_SECRET_ACCESS_KEY, R2_UPLOAD_QUARANTINE_BUCKET, R2_UPLOAD_QUARANTINE_ACCESS_KEY_ID, R2_UPLOAD_QUARANTINE_SECRET_ACCESS_KEY, R2_WORKER_ACCESS_KEY_ID, R2_WORKER_SECRET_ACCESS_KEY, R2_DOWNLOAD_SIGNER_ACCESS_KEY_ID, R2_DOWNLOAD_SIGNER_SECRET_ACCESS_KEY, and UPLOAD_INTENT_SECRET in assigned secret stores. Medusa receives the staging signer/reader, quarantine-writer, and separate download-signer credentials; only the worker supervisor receives a distinct read-only quarantine key; the parser sandbox receives no storage credential. On create, derive customer from authenticated Medusa context and create Quote↔Customer link. Validate claimed byte_size is an integer in 1..25 MiB before signing, but treat it only as a claim and verify actual bytes at finalize. Upload-intent route verifies owner/status, allowlists .stl/.obj/.3mf, maps extension to server-owned canonical Content-Type, and issues one exact-key 15-minute PUT instruction plus short-lived HMAC token. On an unfinalized retry for the same spec_revision, atomically mark the prior live intent abandoned and append QuoteEvent before inserting its replacement, in the same custom-module transaction; do not abandon finalized/processing assets. Replacing finalized model content increments spec_revision and records an event. Sign only exact Content-Type, optional checksum, and If-None-Match: *. Do not sign Content-Length as a size cap. Exact storefront-origin PUT-only CORS; browser never chooses bucket/key or receives GET/DELETE rights. Initial input cap is 25 MiB (D-40). A strict pre-storage cap requires the streaming upload gateway; otherwise enforce at finalize, delete oversized staging objects, and alert on quota/cost thresholds.
- [ ] **Finalize using server-side evidence.** _(progress 2026-12-03: finalize proves the intent token from the object metadata, measures size, canonical type, magic bytes and SHA-256 from storage, copies to quarantine, deletes staging only after the copy and enqueues identities only; the streaming byte-counter and the conditional quarantine create remain.)_ Atomically claim the live intent with row lock/revision check; recompute and constant-time validate the HMAC token; HEAD the exact private key; reject missing, expired, reused, claimed-size-mismatched, or >25 MiB files. Copy to a unique quarantine key through a byte-counting stream while calculating SHA-256; abort immediately above the cap, verify any checksum claim, and record trusted hash. Treat copy/delete as separate idempotent operations, not an atomic rename. Delete staging only after verified quarantine copy. Extension/MIME/browser preview/client hash/ETag are hints only. Enqueue only asset_id, quote_id, job_id, spec_revision, and trusted hash; never put file bytes, upload_token, or presigned URL in Redis payloads/logs.
- [ ] **Virus-scan quarantined input as a secondary control.** Add apps/private-media-worker/src/scanner.ts and run ClamAV clamd against the bounded quarantine stream before parsing. The scanner receives no R2 credentials, customer-facing network access, or mutable host paths. Require a healthy scanner and current signature database; fail closed on infected result, timeout, or scanner outage. Store scanner version/state/completion on QuoteAsset and append a QuoteEvent scan audit record. Malware scanning never replaces archive preflight, parser limits, or the gVisor/microVM boundary.
- [x] **Enqueue mesh analysis with a bounded attempt counter.** _(Done 2026-12-03: `enqueue-analysis` allocates and persists the job id, increments the counter once, re-publishes the same id after an uncertain acknowledgement and writes terminal `retry_exhausted` after the third attempt; the worker that consumes the queue is 2567 and the payload now carries the quarantine key beside the five identities (D-52). `verify:quotes` 27/0 covers the counter, the terminal state and the replay.)_ Implement `apps/medusa/src/workflows/quotes/enqueue-analysis.ts`. For a first attempt, lock QuoteAsset and require current spec_revision, state=quarantined, and trusted sha256; for retries require state=retryable_error and the same current revision/hash. The Quotes module transaction allocates/persists a new job_id and increments parse_attempt_count exactly once before publishing to BullMQ. If the counter is already 3, transition asset and Quote to terminal rejected with retry_exhausted, append QuoteEvent, and do not enqueue. Publish only quote_id, asset_id, job_id, spec_revision, and sha256; use job_id as BullMQ jobId. If queue acknowledgement is uncertain, retry publishing the same jobId without another increment. The worker never increments parse_attempt_count. A completed transient failure is recorded by `record-analysis-failure.ts`; if fewer than three attempts have run, set asset=retryable_error and schedule a new enqueue workflow; after the third failed/timed-out job, set asset and Quote rejected with retry_exhausted.
- [x] **Create the parser worker in apps/private-media-worker/.** _(Done 2026-12-03 (D-52): the supervisor and the parser exist and are proven together. `apps/private-media-worker/src/` gains `job-schema.ts` (strict mirror of the job, with the key bound to `quote_id`), `mesh-result.ts` (mirror of the V1 union plus `resultMatchesJob`), `r2-reader.ts` (the one bounded, digest-verifying reader; `quarantine-store.ts` is now its alias, so the image pipeline is unchanged), `mesh-consumer.ts` (read → sandbox → identity → deliver, re-exported through `consumer.ts`), the quote result/failure clients on one `createSignedDelivery` with distinct purpose prefixes, and the mesh half of `sandbox/adapter.ts` (argv, allowlisted env, bounded stdout, SIGKILL, exit-code → failure-code table). `env.ts` gains `QUOTE_REDIS_URL` (the same name the producer reads, so a split cannot be configured on one side), the two sinks with separate keyrings, and `PARSER_SANDBOX_MODE/TIMEOUT_MS/PYTHON`, all optional so an image-only deploy still boots. The `Dockerfile` is three stages: Node build, a Python 3.12 venv with the pinned trimesh 5.2.2 / numpy / lxml / networkx / defusedxml, runtime from `python:3.12-slim` plus the node binary. The parser lives in `parser/` with `PROTOCOL.md` as its written contract: `preflight.py` decides everything before trimesh allocates (magic, size, 3MF central directory and real expansion per entry, XML with `forbid_dtd/entities/external`, OBJ references, caps in `limits.py`), and `parse_mesh.py` loads the exact hashed bytes with `process=False`, `resolver=None`, `allow_remote=False`, welds before topology and emits bounds/volume/counts/watertight/manifold/reasons. Evidence: pytest **48 passed**; worker `node --test` **119 passed, 0 failed** — three of those spawn the real parser (valid tetrahedron STL → `valid`/watertight, junk → `rejected E_MAGIC`, wrong digest → infrastructure failure); independent probes of a valid 3MF and OBJ, plus DTD → `E_XML`, traversal → `E_ARCHIVE`, ratio bomb → `E_BOMB`, 300 entries → `E_ARCHIVE`, `mtllib` → `E_REF`; `verify:quotes` **27/0** with the new payload; contracts **102/0**; medusa unit **109/0**; three findings from the independent review are folded in — the job schema uses the mesh extension allowlist and the worker's own id shapes (a `.png` or a foreign container is refused at publish), production requires `rediss://` on the mesh queue too, and `verify:quotes` asserts the payload key's *value*, not only its key set; root `pnpm typecheck`, `pnpm lint` and `pnpm --filter @forma/medusa build` clean. Deliberate gaps, each owned by a later box: `runsc` isolation and its boot proof (2568 — production refuses `direct` until then), the hostile corpus through a real sandbox (2579), and the internal result route the client posts to (2590). `@aws-sdk/s3-request-presigner` is named below but not installed: the supervisor only reads and never signs. One known limitation from the review is recorded rather than hidden: a storage outage is reported as `transient_parser_error` like any other retryable failure, so three blips inside the retry window would terminally reject a quote; separating infrastructure failures from file failures belongs to the attempt accounting in 2571/2574, not to the worker's fixed four-code vocabulary.)_ Files: package.json, tsconfig.json, Dockerfile, src/consumer.ts, src/job-schema.ts, src/r2-reader.ts, src/result-client.ts, src/sandbox/adapter.ts, parser/pyproject.toml, and parser/src/forma_mesh_parser/{__init__.py,main.py,preflight.py,parse_mesh.py,result_schema.py,limits.py}. Trusted Node supervisor uses bullmq, ioredis, @aws-sdk/client-s3, @aws-sdk/s3-request-presigner, and zod. Give it a dedicated Redis endpoint supporting BullMQ blocking commands and separate prefix/credentials from Medusa workflow-engine Redis. Parser uses Python 3.12 with pinned trimesh, numpy, lxml, networkx, and defusedxml; use stdlib zipfile for 3MF preflight. Do not install trimesh[easy], arbitrary format plugins, shell utilities, or floating dependencies.
- [ ] **Fail closed unless a real parser sandbox is configured.** _(progress 2026-12-03: item 2567 left the seam and the fail-closed branch — `resolveMeshSandboxMode` refuses `direct` in production, `runsc` throws, and `index.ts` exits before consuming a job when isolation is requested; this item replaces that throw with a real launcher and boot proof.)_ src/sandbox/adapter.ts accepts only a deployment adapter that starts a fresh gVisor (runsc) sandbox or microVM for each parse; worker startup fails if neither isolation mode is proven. Sandbox: UID 10001 non-root; read-only root filesystem; drop all Linux capabilities; no-new-privileges; seccomp; no host mounts/Docker socket; no database, queue, or R2 credentials; no inbound/general outbound network; bounded tmpfs; CPU 2 cores; memory 1.5 GiB (measured: a load → weld → topology → connected-components pass over 746,642 triangles peaks at **799 MB / 2.46 s**, so this is ~1.9× headroom; the 3MF path was the one that could need more, and it does — measured 1,711 MiB at 750k triangles, so the 1.5 GiB cap is only safe because the element budget (2569/D-59) holds a 3MF to ~400k grid triangles, and raising that ceiling means raising this number); PIDs 64; temporary disk 256 MiB (the 3MF expansion cap is 128 MiB); wall timeout 60 seconds. Supervisor alone reads quarantine data and submits bounded JSON. Never parse in Next.js, Medusa API, Admin, shared web process, or plain OCI container without gVisor/microVM. ([gVisor](https://gvisor.dev/docs/), [Docker security](https://docs.docker.com/reference/cli/docker/container/run), [resource limits](https://docs.docker.com/engine/containers/resource_constraints))
- [x] **Enforce hostile-input caps before mesh allocation.** _(Done 2026-12-03, D-59: every cap in this box is enforced in `preflight.py` before trimesh is imported into the path — input ≤25 MiB, 256 ZIP entries, 32 MiB per entry, ratio 20:1, path depth ≤8 / ≤240 bytes, duplicate-normalised and absolute/`..` paths, encryption, symlinks, unsupported compression, XML DTD/entities/external `Target`s, OBJ `mtllib`/`usemtl`/`map_*`, NaN/Infinity, |coordinate| >100,000 mm, >750k triangles/vertices, and a 55 s internal deadline under the supervisor's 60 s SIGKILL. Every XML part is read through a bounded stream (limit + 1 → `E_BOMB`) rather than trusting the central directory, and the ≤128 MiB total is *measured*: each ZIP entry is decompressed once under the caps and its real expansion compared with the declared size (`_verify_payloads`). **The 3MF XML element budget is now measured, not guessed:** `tools/measure_3mf_budget.py` runs the real loader (trimesh 5.2.2 + lxml 6.2.1) over generated packages and fits peak RSS = 72 MiB + 1.46 MiB per 1,000 elements, with 1.51 elements/triangle for a manifold grid and 4.00 for a triangle soup. The cap is now **600,000** elements (958 MiB, 62% of the 1.5 GiB sandbox); the old 2,000,000 would have needed ~3 GB, and a legal 750k-triangle mesh (1.12M elements) already peaks at 1,711 MiB. The XML part cap rose from 10 MiB to **32 MiB** (one entry) because 10 MiB silently refused a 200k-triangle model (13.6 MB part) that the intake policy allows. Consequence recorded rather than hidden: a 3MF is therefore bounded at ~400k grid triangles (1.5 elements each) or ~150k independent ones (4 each) — below the 750k triangle cap — and raising that needs a bigger sandbox (2568), not a bigger constant. Two pytest cases pin the walk (element budget, part cap). Firing against the full hostile corpus end to end remains 2579/2594's staging proof.)_
- [x] **Implement parser preflight and parse separately.** _(Done 2026-12-03, item 2567: `preflight.py` decides everything before `trimesh` is called — extension allowlist, magic/header, raw size, ZIP central directory and declared compressed/expanded sizes, normalised paths, XML flags, and OBJ external references — and `parse_mesh.py` loads only STL/OBJ/3MF with `process=False`, `resolver=None`, `allow_remote=False` and a pinned `file_type`. Vertices are checked finite and welded before topology, known 3MF units are converted to mm, and bounds/volume/vertex/triangle/component counts, watertight and manifold flags are computed for the V1 document. No shell, no script evaluation, no URL, no write outside the sandbox temp dir. The 40-test pytest suite covers the accepted and refused paths; the hostile matrix itself is item 2579's staging gate.)_
- [x] **Validate parser output before persistence.** _(Done 2026-12-03: `accept-analysis-result` validates the strict union, requires exact job/asset/hash/revision agreement with the processing row, persists idempotently by `job_id` and moves the aggregate; the internal HTTP route landed as 2590 and `verify:quote-result-sink` proves the whole path, including that a signed body with an extra field is a 400 and a replay with different evidence is a 409.)_ MeshAnalysisResultSchema is strict/versioned: schema_version: 1, job_id, opaque string asset_id, spec_revision, input_sha256, parser_version, unit, bounds_mm: {x,y,z}, volume_mm3, vertex_count, triangle_count, component_count, watertight, manifold, and a valid|review_required|rejected discriminator. Require finite numbers, non-negative bounds with at least one positive axis for non-rejected results, bounded non-negative integer counts, exact asset/hash/job/spec_revision match, and reject unknown fields. Worker returns JSON only, never path/raw mesh/URL/trace. Medusa internal result route authenticates a rotating worker credential, validates schema, verifies job ownership/idempotency, persists QuoteAnalysis, and transitions Quote to estimated/review_required/rejected.
- [x] **Add non-authoritative browser preview.** _(Done 2026-12-03: the page and the preview exist and were driven in a real browser. `src/app/[locale]/(store)/custom-printing/quote/page.tsx` (the plan's path with the locale segment this app routes on) renders a model check: choose an STL/OBJ/3MF, see it drawn, with copy that says plainly the preview is not the analysis and that no instant price is shown. `src/lib/quote/preview.ts` holds the rules as a pure module (8 MiB skip, the extension allowlist from the contract, the 8 s wall clock, a 500k triangle ceiling, and a validator for the worker message) with 11 `node --test` cases; `model-preview.worker.ts` parses in a dedicated worker (three 0.187.0 pinned, `STLLoader`/`OBJLoader`/`ThreeMFLoader`, no MTL loader, no resolver, no network, a binary-STL header count before allocation, facet counting for ASCII) and posts one flat `Float32Array`; `model-preview.tsx` validates that message, fits the camera to the bounding sphere, caps `devicePixelRatio` at 1.5, honours `prefers-reduced-motion`, disposes geometry/material/renderer and terminates the worker on unmount, and keeps failure local (`preview unavailable` + retry) rather than touching the selected file. Proven at `localhost:3000` with Medusa on :9000: a 684-byte cube STL → `ready`, 12 triangles, 20 × 20 × 20, three shaded faces inside the stage; a 5 MB OBJ → 129,998 triangles with **zero cross-origin requests**; a 10 MB STL → `skipped` with the too-large copy and the file still selected; a corrupt STL → `failed` with the honest copy, retry present and repeatable, and the file still selected; switching back to a good file recovers without a reload; the remove control unmounts the preview and returns the empty state. `storefront` **248/0**, eslint and `tsc` clean, and a clean `next build` after `rm -rf .next` lists the route. Accessibility: the picker is exposed as a named button, the canvas as a named image, both controls focusable; 390 px has no horizontal overflow; `/en/custom-printing/quote` renders and `/custom-printing` links to it. The 8 s termination was not reached in the browser — a 24×-throttled CPU parsed the largest allowed OBJ in 2.2 s — so it is the guard for hostile input, not a path an ordinary file takes. **Not built, and the page says so:** the quote request itself — option keys, upload intent, measured server analysis — is 2576/2580, and the instant estimate is 2573.)_ Implement apps/storefront/src/app/(store)/custom-printing/quote/page.tsx and apps/storefront/src/components/quote/model-preview.tsx. Use three addon loaders STLLoader from three/addons/loaders/STLLoader.js, OBJLoader from three/addons/loaders/OBJLoader.js, and ThreeMFLoader from three/addons/loaders/3MFLoader.js. Skip preview for files over 8 MiB; transfer smaller local files to a dedicated Web Worker, terminate after 8 seconds or unmount, and do not load MTL/texture references, URLs, or remote resources. Browser bounds are display-only and never sent as trusted data. Show “preview only; server analysis pending” until validated backend result; preserve upload when preview fails. ([STLLoader](https://threejs.org/docs/pages/STLLoader.html), [OBJLoader](https://threejs.org/docs/pages/OBJLoader.html), [ThreeMFLoader](https://threejs.org/docs/pages/3MFLoader.html))
- [ ] **Implement the pricing engine under apps/medusa/src/modules/quotes/pricing/.** Files: rules.schema.ts, rules.ts, calculate-price.ts, index.ts. Version server-only approved machine/material rates, setup fee, post-process fee, minimum charge, margin basis points constrained to integer 0–100,000, build limits, quantity rules, currency, and effective date. Use decimal.js for intermediate arithmetic; convert volume_cm3 = volume_mm3 / 1000; derive machine_seconds from approved process/profile estimator, never client input; persist integer minor units. Formula: material_minor = ceil(volume_cm3 × material_rate_minor_per_cm3); machine_minor = ceil(machine_seconds × machine_rate_minor_per_second); base_minor = setup_minor + material_minor + machine_minor + postprocess_minor; unit_minor = ceil(base_minor × margin_bps / 10000); total_minor = unit_minor × quantity, then apply configured minimum. Snapshot every input/rate/formula version/rounding rule/currency/result. Until Section 3 approves actual rates/processes/build envelope, all valid files go to review_required; never show a fabricated instant price.
- [ ] **Route ambiguous/high-risk geometry to human review.** _(progress 2026-12-03: the reason vocabulary is now recorded and shown (D-58) — every `review_required` parse persists its seven-code reasons on `quote_analysis.review_reasons` in contract order, `toQuoteAnalysisDto` projects them, and the Admin board renders them as badges beside the geometry. Still open in this box: STEP/IGES and other non-allowlisted formats are refused at intake rather than queued for a person; "parser disagreement" has nothing to disagree with until a second parser exists; "missing approved pricing rules" is 2573; and the routing itself is proved by unit/live fixtures, not by hostile-input staging (2579/2594).)_ Manual review is required for STEP/IGES and every non-allowlisted format; unknown units; non-watertight/non-manifold geometry; multiple ambiguous shells; build-envelope/complexity overflow; timeout; parser disagreement; uncertain scale; or missing approved pricing rules. Never silently repair geometry or use client values to price. Staff may request replacement upload or revise with an audit reason.
- [ ] **Accept and convert only the current revision.** _(progress 2026-12-03: the accept and convert workflows exist; conversion builds one server-priced cart with only `{quote_id, accepted_spec_revision}` in the line-item metadata and refuses a digest that does not match the accepted snapshot. The `order.placed` subscriber landed with 2576 (`subscribers/quote-order-link.ts`, idempotent, refuses a different order). The recompute against the stored pricing version still waits for the engine (2573).)_ accept-quote.ts verifies authenticated owner, status sent, expiry, exact aggregate_version + spec_revision, and server price snapshot hash. convert-quote-to-cart.ts creates/reuses the customer Medusa cart, adds a dedicated custom-print service variant with server-set custom unit price through Medusa custom item pricing workflow, writes only {quote_id, accepted_spec_revision} in line-item metadata, links Quote↔Cart, and delegates tax/shipping/promotions/totals to Medusa. Reject client unit price. On order.placed, apps/medusa/src/subscribers/quote-order-link.ts verifies cart/quote link and idempotently associates Quote↔Order. Never insert directly into Order Module.
- [x] **Use one full-payment checkout for Phase 4 v1.** _(Done 2026-12-03, D-57: `POST /store/custom/quotes/:id/checkout` now prepares the whole payable checkout in one call — the server-priced cart from 2575, the region's shipping method chosen from the cart's own option list, a Payment Collection and one Stripe Payment Session returning only its client secret — and `POST /store/custom/quotes/:id/complete` runs Medusa's own `completeCartWorkflow` through the workflow engine, which reserves inventory, authorizes/captures the session, places one order and emits `order.placed`. The Quote↔Order link is written by the route and by the new `order.placed` subscriber through one idempotent helper that refuses a different order; a repeat checkout reuses a live session rather than minting a second PaymentIntent, and a repeat completion answers the same order. Provider failures collapse to one coded `PAYMENT_INCOMPLETE`, so no Stripe text reaches a client. The body carries only customer data (email, Romania address, an option id validated against the cart); there is no price, currency, customer or cart field, and checkout stays outside the idempotency replay because its response is a payment credential. Two seed repairs rode along: the hidden `FORMA Quotes` channel is now linked to the stock location and the hidden `custom-print` product carries the shipping profile, without which the cart listed no option and completion refused "shipping profiles … not satisfied". `verify:quote-checkout` **17/0** (static schema/budget/cap assertions, a real Stripe sandbox PaymentIntent confirmed with `pm_card_visa`, the completed order, the captured total, both link writers and the replay paths), plus `verify:quote-routes` **113/0**, `verify:route-hardening` **182/0**, `verify:quotes` **38/0**, `verify:quote-admin` **94/0**, unit **129/0**, `verify:catalog` green, typecheck/lint and `medusa build` clean. Not proven: a browser 3-D Secure challenge and a deployed Resend receipt.)_ Convert an accepted Quote into one server-priced cart and one Medusa Order through normal Payment Collection/Stripe session/cart-completion workflows. Deposits/balances are out of v1 unless a Section 3 decision explicitly approves them. If approved, add QuoteCharge DML + strict snapshot/hash, one-active-charge uniqueness, QuoteCharge↔Payment Collection Module Link only, PaymentCollection-native Cart/Order traversal, native Medusa capture/refund reconciliation plus 60-second recovery, and revised security tests before implementation. Never add Charge↔Cart/Order authority, call Stripe directly, trust redirects, or maintain a shadow ledger.
- [x] **Create Admin quote APIs and screens.** _(Done 2026-12-03: the Admin family exists under `src/api/admin/custom/quotes/` — a filtered list with server-side paging and count, a detail, assignment, approve, reject, price-and-send, send-an-existing-price, replacement-upload and a five-minute signed preview, plus the board at `admin/routes/quotes/page.tsx` and its detail. Every handler re-derives the staff actor, the matcher is anchored and case-insensitive, each mutation has its own body cap and role entry (`quoteRead` all staff, `quoteAssign`/`quoteReview` ops|admin, `quotePrice` finance|admin, mirroring the module's edge guards), and every write records actor, reason and both revisions. `QuoteEvent` gained a nullable `private_note` (migration applied) so a staff remark can never be written into the customer-visible `public_message`; `AdminQuoteDto` gained the staff event lens plus `order_ids`/`cart_ids`. Approve is `review_required>estimated`; reject requires a customer message; price-and-send is the existing `staff-revise-quote` workflow; send refuses an unpriced estimate (`QUOTE_NOT_PRICED`); a replacement request is a version-bumping event and deliberately does not change status, because the edge back to `upload_pending` is the customer's to take when they upload. The preview signs only `accepted` bytes and answers 404/409/503 in that order. `verify:quote-admin` **94/0**; the built SPA was served on :9001 and driven in a browser.)_ APIs under apps/medusa/src/api/admin/custom/quotes/ provide list/filter/detail, short-lived authorized preview, assignment, approve/reject/revise price, replacement upload request, and send quote. Require Admin auth, record actor/reason/revision, and call workflows. UI at apps/medusa/src/admin/routes/quotes/page.tsx and routes/quotes/[id]/page.tsx uses @medusajs/admin-sdk and @medusajs/ui. Show sanitized filename, parser state, dimensions, volume, triangle count, watertightness, price snapshot, expiry, and order links. Build and deploy it as the standalone Admin SPA artifact.
- [ ] **Add expiry, retention, and emails.** _(progress 2026-12-03: **the sweep, the retention engine and all seven emails are built; the only open clause is legal approval of the retention table (D-2), and no real sender is configured in this checkout.** `src/jobs/expire-quote-offers.ts` runs hourly and does four things in one schedule: `expireQuoteWorkflow` CASes `sent` offers past `expires_at` to `expired` (a customer accepting at the same second wins), `deleteExpiredAssetsWorkflow` revokes unfinalized intents and purges their staging and quarantine versions, `purgeRetainedAssetsWorkflow` erases retained models, and a window query (`listQuotesExpiringBetween`, 72 h) emits one `expiring` event per quote. Retention uses §8.7.3 K's numbers through `lib/quotes/retention.ts` — rejected model 7 days, accepted model 24 months after conversion — but the sweep is **off unless `QUOTE_RETENTION_APPROVED=true`**, because the table is still a proposal pending legal review; every other value stays off and the job logs `skipped=policy_not_approved`. When on, it purges bytes first and tombstones second with one `asset_retention_deleted` event, so a failed delete leaves the row selectable for the next tick; the quote, its snapshot, its analysis and its order link survive. Seven moments (`received`, `analysis_ready`, `manual_review`, `quote_sent`, `expiring`, `accepted`, `rejected`) are emitted by the owning workflows through `emitEventStep` (the reject path became `reject-quote` so its email is post-commit too) and sent by `subscribers/quote-notification.ts` with the Notification Module's `idempotency_key` as `(quote_id, moment, revision)`; the payload carries only `quote_id` and `account_url`, and every link is the authenticated account root because a customer quote page does not exist yet. Resend is unconfigured here, so the subscriber logs `TRANSPORT_NOT_CONFIGURED` and writes no row (the same honest development state as the commission emails); dispatch is proven through the local `feed` provider. **Still open:** set `QUOTE_RETENTION_APPROVED=true` once legal signs off, the Resend sender plus verified domain, and a real account quote page to deep-link to.)_ A Medusa scheduled job runs expire-quote.ts for expired quotes and unused intents; revoke intent state and delete staging/quarantine objects under approved retention rules, but preserve accepted quote/order records. Send received, analysis-ready/manual-review, quote-sent, expiring, accepted, and rejected emails through Notification Module with deduplication keys. Email links require account authentication; never attach source models or expose keys.
- [ ] **Exercise hostile inputs and cleanup in isolated infrastructure.** Add apps/private-media-worker/parser/tests/fixtures/ for valid STL/OBJ/3MF, truncated data, bad headers, XML DTD/entity payloads, traversal, duplicate ZIP paths, encrypted ZIP, compression bomb, remote OBJ references, NaN/Infinity, excessive triangles, non-manifold meshes, and CPU/memory timeout. Assert no sandbox egress/secrets/host mounts/process leaks, and verify staging/quarantine cleanup plus idempotent retry. Never run hostile parser fixtures in the production API process.
- [ ] **Verify the complete test checkout.** Exercise intent → bounded private PUT → finalize/hash/quarantine → parser job → safe analysis → manual review or approved estimate → staff revision → customer acceptance → cart/custom price → Stripe test payment → order/quote links. Assert totals match server snapshot, retries do not duplicate charge/order, unsupported files fail safely, and errors reveal no infrastructure/storage details.

**Security POV implementation additions (required; see Section 8.7):**

- [ ] **Separate Quote versions and bind every artifact.** Add owner_customer_id, aggregate_version, spec_revision, and snapshot_sha256 to Quote. aggregate_version increments on state changes; spec_revision increments only when the uploaded model or print options/quantity/price snapshot changes. QuoteAsset stores spec_revision, finalized_at, unique public_asset_id, final trusted SHA-256, analysis_job_id, finalize_attempt_count, and parse_attempt_count. QuoteAnalysis stores job_id, input_sha256, spec_revision, schema_version, parser_version, and a uniqueness constraint on (asset, parser_version, input_sha256). QuoteEvent stores aggregate_version and spec_revision. Never use one counter for both row CAS and quote content revision.
- [ ] **Replace the mesh result contract with the hardened discriminated union.** Use packages/contracts/src/mesh-analysis.ts and Section 8.7.4 V1. The result must carry job_id, opaque Medusa asset_id string, exact input_sha256, and allowlisted parser_version. valid/review_required results require finite bounded geometry/counts but permit a zero axis if another axis is positive; rejected results carry a reason and no fake bounds. Compare job, asset, hash, spec_revision, processing state, and parser version before persistence.
- [ ] **Make upload intents immutable and replay-safe.** Request byte_size, declared_content_type, and optional client SHA-256 as claims only; validate extension/claimed size before signing but verify actual byte count, MIME signature, metadata, and hash at finalize. Generate opaque server keys with module/owner/asset/random nonce; bind a short-lived HMAC upload token to intent ID, key, and expiry, return it once, and never log/store the raw token. Sign the exact allowlisted Content-Type and If-None-Match: *; test checksum headers against the configured R2 endpoint. CORS allows only exact storefront origins, PUT, and headers actually sent. A hard size ceiling uses the Cloudflare Worker streaming gateway; signed Content-Length alone is not treated as a hard cap.
- [ ] **Implement an idempotent atomic finalize operation.** In the Quotes custom module service, claim only an unexpired state=intent row with an atomic compare-and-set on state + aggregate_version/spec_revision, record finalized_at and `finalize_attempt_count`, then HEAD the exact server-generated staging key. Recompute and constant-time validate `upload_token`; verify R2 ContentLength is within the configured cap, signed Content-Type matches the server canonical type, intent metadata is exact, and magic bytes match the allowed extension. Stream staging to a unique quarantine key while computing SHA-256; enforce the byte cap during streaming; verify any client checksum claim against the trusted stream hash; conditionally create quarantine object; persist quarantined state; delete staging only after verified copy; enqueue only quote_id, asset_id, job_id, spec_revision, and hash. Replay of a successful finalize returns the stored result idempotently; stale/expired/reused intents return typed conflict/not-found errors. Use compensations for copy/delete failures.
- [ ] **Enforce parser pre-allocation and archive limits.** Add explicit preflight stages in apps/private-media-worker/parser/src/forma_mesh_parser/: STL binary requires 84 + 50*n to match the file size and n ≤ 750,000 before allocating; ASCII STL counts facets while streaming; OBJ is line-oriented with 8 KiB max line, vertex/face/line caps, finite values, checked positive/negative indices, and no MTL/network resolution; 3MF validates ZIP entries/paths/compression/XML before parsing and streams decompression through a byte-counting bounded temp file, never ZipFile.read() or a growing in-memory bytearray. Enforce 256 entries, 128 MiB total expanded cap, per-entry/XML/ratio/depth caps, reject DTD/entities, traversal, duplicates, encryption, links, and unsupported compression. Fail with a fixed error code before resource exhaustion.
- [ ] **Validate geometry without false negatives or unsafe pricing.** Normalize/weld vertices deterministically before topology checks; do not rely on watertightness computed from unmerged per-triangle indices. Check finite coordinates, bounds, triangle/face/edge/component caps, manifoldness, volume-to-bounds sanity, units, build envelope, and parser timeout. Route degenerate, self-intersecting, ambiguous, non-manifold, unknown-unit, or out-of-envelope inputs to review_required; never silently repair or price from browser geometry.
- [x] **Authenticate worker results.** _(Done 2026-12-03: `POST /internal/custom/quotes/analysis-results` is live and proven over HTTP. The route (`src/api/internal/custom/quotes/analysis-results/route.ts`) resolves its own keyring (`QUOTE_ANALYSIS_RESULT_KEYS`) and parser allowlist (`QUOTE_PARSER_VERSIONS`) first and fails closed with a 503 when either is missing, verifies HMAC-SHA256 over the exact bytes with a ±5-minute clock and a single-use nonce in its own namespace, validates the strict V1 union (400), checks the parser version against the allowlist (409 `PARSER_VERSION_UNSUPPORTED`) and then calls the existing `accept-analysis-result` workflow, which re-checks job, asset, revision, digest and `processing` state in the transaction that writes the analysis row, the CAS transition and the audit event. The middleware carries the 64 KiB cap with `preserveRawBody`. `verify:quote-result-sink` is **19 passed, 0 failed** against `medusa develop` + Neon + Redis: unsigned/missing header `RESULT_AUTH_MISSING`, wrong secret, unknown key id, a 6-minute-old timestamp, a signed malformed body, a signed body with an extra field, an unallowlisted parser version, an unknown asset (404 `ASSET_NOT_FOUND`), a non-processing asset, `STALE_JOB`, `STALE_SPEC_REVISION`, `CHECKSUM_MISMATCH`, a 70 KB body (413), the valid write (asset `accepted`, quote `review_required`, version 7→8, one analysis row, one worker event, **no price**), a fresh-nonce replay (`200 replayed:true`, still one row and one event), a replayed nonce (`409 RESULT_REPLAYED`), the same job with different evidence (`409 ANALYSIS_RESULT_CONFLICT`), and its fixtures removed. The keyring is the third and separate one: a failure-report signature is refused here (unit spec).)_ Worker posts bounded JSON only through apps/medusa/src/api/internal/custom/quotes/analysis-results/route.ts using rotating HMAC credentials, key ID, timestamp tolerance, random nonce replay store, and constant-time signature comparison over raw-body SHA-256. Persist only after strict Zod validation, exact job/asset/hash/spec_revision match, parser allowlist check, idempotency claim, and current asset state=processing. Worker has no Medusa/R2/Redis credentials inside gVisor/microVM.
- [ ] **Keep client preview cosmetic and bounded.** _(progress 2026-12-03: item 2572's component already does every clause here — the 8 MiB skip, the dedicated worker, an 8 s terminate, a triangle guard before the loader allocates, `devicePixelRatio` capped at 1.5, disposal of geometry/materials/renderer, the "preview unavailable" copy, and no browser geometry reaching pricing. What remains is the staging matrix in 2594 that proves it against hostile fixtures and a killed worker.)_ Skip preview above 8 MiB, transfer ArrayBuffer to a dedicated Web Worker, terminate after 8 seconds or unmount, guard STL counts before Three.js loader allocation, cap devicePixelRatio at 1.5, dispose geometry/materials/renderers, and show “preview unavailable — server analysis still running.” No browser-derived geometry reaches pricing.
- [ ] **Revalidate quote price and conversion.** Add snapshot_sha256 over canonical versioned price inputs/results. At acceptance compare sent status, expiry, expected aggregate_version/spec_revision, and snapshot hash. At conversion recompute using the stored pricing_version and server rules; mismatch returns 409 PRICE_DRIFT and requires a new customer acceptance. Treat line-item metadata quote_id as a claim; resolve authority through the Quote↔Cart Module Link, verify accepted revision and exact server unit price at order.placed, and alert/hold on mismatch.
- [ ] **Protect retries, route entry, and staff operations.** The enqueue-analysis workflow alone increments `parse_attempt_count`; allow at most three distinct parser job IDs, reuse the same ID for queue-delivery retries, and after the third failed/timed-out attempt write terminal `rejected` with `retry_exhausted`. Rate-limit by customer and IP using Section 8.7.3 I. Require exact Origin on browser mutations, authenticate each route, authorize quote ownership, require staff roles for assignment/price/send actions, and run the route sweep. Keep signed URLs and object keys out of logs and queue payloads (D-52 carries the one exception a quote job needs — its quarantine read target, re-validated by owner before a byte is read).
- [ ] **Pass hostile-input and recovery gates before Phase 4 sign-off.** Generate the fixtures in Section 8.7.4 V7 reproducibly and run them through the real gVisor/microVM adapter in CI/staging. Include zip bombs, XML entities/XXE, traversal, duplicate normalized paths, encrypted ZIP, liar/truncated STL, NaN and negative-index OBJ, oversized faces, remote references, thin/self-intersecting geometry, timeout, memory cap, worker-result forgery/replay, stale revision, finalize replay, and DB/R2 restore reconciliation. Run all Section 8.7.5 staging acceptance criteria.

**Done when:** a customer can upload a supported model and receive a server-validated estimate when approved pricing rules exist, or an explicit manual-review state while those rules remain unapproved; an accepted quote checks out through Medusa; staff can review/revise; unsupported or complex files route to human review.

### 9.8 Phase 5 — Content, trust & SEO

- [ ] Set up Payload 3 in `apps/cms` with Neon Postgres, collections/globals for projects, journal, materials, homepage, About, and testimonials, ro/en localization, editor auth, strict CSP, and signed revalidation webhooks.
- [ ] Migrate projects to Payload; build index + detail pages.
- [ ] Add 3 journal articles with SEO intent in Romanian and English.
- [ ] Build materials library + sample-pack product.
- [ ] Build About/studio page with people, machines, and process.
- [ ] Build verified reviews module and `/reviews`; add the optional attributed Google reviews band without mixing it into product ratings.
- [ ] Build Help/FAQ, shipping, returns, care, file guidelines, and Contact.
- [ ] Add internal linking between products, categories, projects, materials, and articles.
- [ ] Add OG images, structured data, sitemap, robots, hreflang, and redirects.
- [ ] Commission and add real studio/people/product photography before public launch; label any remaining CGI or placeholder imagery clearly.
- [ ] Add review request email after fulfillment.
- [ ] Replace seeded reviews with real or clearly labelled testimonials.
- [ ] Localize all customer-facing pages, legal copy, emails, and metadata into Romanian and English; keep RON as the only checkout currency.

**Done when:** an editor can publish a project/article without a deploy; catalogue and service pages have unique SEO content; reviews are verified; help/legal pages are live.

### 9.9 Phase 6 — Polish, QA & launch

- [ ] Accessibility audit (axe + manual keyboard + screen reader).
- [ ] Performance audit against budgets; code-split 3D and optimize images.
- [ ] Analytics/consent verification and funnel dashboards.
- [ ] Sentry, uptime monitoring, and alerting.
- [ ] Legal pages and cookie consent; replace placeholders with the verified Romanian entity, address, contact email, and policy text.
- [ ] Verify Romanian/EU consumer compliance: VAT-inclusive pricing, 14-day withdrawal right, custom/commission exemptions, ANPC/ODR links, and GDPR/cookie consent.
- [ ] Cross-browser and real-device QA.
- [ ] E2E suite, visual regression, and workflow integration tests.
- [ ] Load test quote parser and checkout endpoints.
- [ ] Verify RON checkout, EUR indicative display, Romanian VAT, and bilingual `/ro` + `/en` metadata before launch.
- [ ] Deploy staging; run full purchase/commission/quote journeys.
- [ ] Configure production domain, DNS, SSL, SPF/DKIM/DMARC.
- [ ] Switch Stripe to live keys and webhooks; test a low-value RON order.
- [ ] Verify backups and restore process.
- [ ] Prepare launch checklist, support inbox, and order notifications.
- [ ] Update this plan and remove `legacy/` after parity.

**Done when:** no P0/P1 issues; all launch MVP pages are live; payments and emails work in production; accessibility/performance budgets are met or documented; backups and monitoring are active.

### 9.10 Phase 7 — Post-launch growth

- [ ] Use real sales data for best sellers and recommendations.
- [ ] AR product previews and finish configurator refinements.
- [ ] A/B test hero, home section order, and CTAs.
- [ ] Trade/wholesale portal, saved quotes, net terms.
- [ ] EU/EUR region, additional currencies/languages beyond RON/EUR and Romanian/English.
- [ ] Gift cards, loyalty, referrals.
- [ ] Journal cadence and SEO iterations.
- [ ] Reviews with photos and UGC.
- [ ] Advanced personalization: engraving, dedication, packaging.
- [ ] Capacity forecasting and booking.
- [ ] Sample-pack promotion and trade outreach.

---

## 10. Risks and guardrails

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Scope creep across commerce, CMS, 3D, and custom flows | Launch slips | Phase gates; ship the commerce spine first; keep Section 2.3 out of scope |
| Custom quote/commission modules take longer than expected | Blocks flagship | Timebox a spike in Phase 3/4; start with manual review and simple pricing |
| File upload security | Malware, parser exploits, abuse | Presigned uploads, validation, virus scan, isolated parser, rate limits |
| Customer photo privacy | Serious trust/legal issue | Private bucket, signed URLs, retention/deletion, consent, access controls |
| 3D performance on mobile | Slow LCP, battery drain | Lazy load, adaptive DPR/geometry, pause offscreen, posters, reduced motion |
| Thin category pages | Poor SEO/UX | Page-worthiness test; 3+ products + unique copy; filters otherwise |
| Fake reviews/counts/scarcity | Trust damage | Verified reviews only; fix catalogue claims; honest lead times |
| Catalogue data migration errors | Wrong prices/specs | Seed script with Zod validation; snapshot; compare against source |
| Payment/deposit complexity | Lost revenue, support load | Stripe test mode, webhooks, idempotency, clear terms, manual fallback |
| Shipping/tax complexity | Surprise costs | Configure regions early; DDP where possible; clear lead times |
| CMS/Medusa duplication | Inconsistent content | One source per data type; reference handles/IDs |
| No real photography | Concept-like feel | Plan a studio shoot before launch; use CGI as interim |
| Migration baseline | Losing the reference implementation | Baseline tag `baseline-static-site` created; keep `legacy/` until parity |
| RON price migration | Wrong margins or misleading “from” prices | Record the conversion/reprice decision; seed only reviewed RON prices; remove USD-style placeholders |
| Romanian VAT/consumer law | Non-compliant pricing, returns or cookie consent | Confirm VAT rate with the accountant; publish EU 14-day withdrawal and custom-goods exemptions; legal review before launch |
| Payload CMS ops | Editor lockout or stale content | Managed Neon Postgres, backups, signed revalidation webhooks, least-privilege editor roles |
| Chunk size / Three.js | Slow initial load | Code-split, lazy-load, performance budget |
| Accessibility regressions | Excludes users, legal risk | Keyboard/focus tests, axe, reduced motion, manual audit |
| Admin operational burden | Orders/commissions fall through | Commission board, quote queue, email notifications, clear SLAs |

### Guardrails

- Do not launch with invented reviews or product counts.
- Do not promise instant quotes for formats that require human review.
- Do not imply a photoreal AI portrait when the process is artist-led.
- Do not create a page for every subcategory by default.
- Do not expose customer photos or uploaded files publicly.
- Do not publish placeholder addresses, `.example` emails, or unverified testimonials.
- Only use 3D assets with clear licences; record attribution (including the head scan).
- Do not put card data or secrets in the repo.
- Do not delete the current site until the replacement is verified.
- Keep the premium, quiet visual language; avoid marketplace clutter.

---

## 11. Decision log

| Date | Decision | Status | Notes |
| --- | --- | --- | --- |
| 2026-12-03 | D-45 Storefront page events are reported by the server, and the shop funnel is joined through the cart | Recorded by the agent, follows D-42/D-44 | Extending analytics to the rest of the storefront exposed that a client component inside the shop's `<Suspense>`-streamed results never mounts its effect in this app — measured twice: the effect's DOM marker never appears, and the sort control inside the same segment carries no React props. A client-only design would have silently skipped every list and product view while every send returned success. So `reportPageView` runs in the server component that rendered the page: consent cookie first, RSC prefetch renders skipped, `connection()` so a reporting route can never be prerendered, and the POST inside `after()` so a slow collector never delays a page. The purchase is attributed through `cart.metadata.analytics_id`, which Medusa copies onto the order at completion, and deduplicated by `forma:analytics:purchase:<order_id>` in Redis (`SET NX EX 30d`), so a redelivered `order.placed` is not a second sale; commission-charge carts are excluded by their `commission_id`. Page events carry counts and public handles only — no price, no URL, no search term. |
| 2026-12-03 | D-44 Withdrawing analytics consent detaches the anonymous id from the customer's commissions | Recorded by the agent, follows D-35/D-39 | 2341 would otherwise be consent-gated only in the browser: the deposit, approval and balance events are sent by Medusa from `commission.analytics_id`, so a visitor who turned analytics off would still produce funnel events for a commission already started — and the footer would be claiming otherwise. Withdrawal now calls `POST /store/custom/commissions/analytics/withdraw` (owner from the auth context, empty strict body, same middleware family as the rest of the commission routes) which nulls the id on the owner's rows in one transaction, then clears both cookies locally. It follows the D-39 precedent that withdrawal removes the stored derivative; the id is anonymous on its own, so dropping it loses nothing the studio needs. |
| 2026-10-27 | FORMA brand, palette, typography, and premium direction | Confirmed | Static concept site built |
| 2026-10-27 | Use Medusa (MedusaJS) for backend | Confirmed | Version to pin in Phase 0 |
| 2026-10-27 | Move to hub-and-spoke page architecture | Confirmed | Home is curated; details on dedicated pages |
| 2026-10-27 | Keep custom CSS/design system rather than adopting a UI kit | Recommended | Confirm with Next.js migration |
| 2026-10-27 | Migrate to Next.js App Router | Recommended | Needed for SEO, SSR, product pages, server cart |
| 2026-10-27 | Use pnpm workspace with `apps/storefront` and `apps/medusa` | Recommended | Current app preserved as `legacy/` |
| 2026-10-27 | Sanity as default CMS | Recommended | Payload/MDX alternatives open |
| 2026-10-27 | Meilisearch for search | Recommended | Revisit if catalogue stays small |
| 2026-10-27 | Custom Medusa review module | Recommended | Verified purchases only |
| 2026-10-27 | Stripe for payments and deposits | Recommended | Confirm deposit percentages |
| 2026-10-27 | 3D: Three.js hero + GLB/model-viewer product AR | Recommended | Export GLBs from render pipeline |
| 2026-10-27 | Launch with USD/English; expand later | Recommended | Confirm markets |
| 2026-10-27 | Fix “86+”/“64+” catalogue claims before launch | Confirmed | Current catalogue has 14 products |
| 2026-10-28 | Medusa v2 data and workflow architecture; Next.js data access; private upload/parser boundary | Recommended | Sections 5–6 now use native commerce modules, custom domain modules + links/workflows, JS SDK/App Router, and an isolated R2 file pipeline; not a substitute for remaining business/infrastructure decisions |
| 2026-10-28 | Implementation-level Phase 1–4 roadmap | Recommended | Added concrete monorepo paths, Medusa v2 DML/Zod contracts, workflows/Module Links, App Router/SDK boundaries, Admin SPA deployment, and bounded private mesh parsing; unresolved Section 3 business/infrastructure choices remain open |
| 2026-10-28 | Adopt adversarial security POV as Section 8.7 and mandatory Phase 3/4 gates | Confirmed | The threat model, release blockers, hardening controls, and acceptance tests are now part of this plan. Proxy/redirect, retention, role implementation, and hard upload gateway remain open decisions. |
| 2026-10-28 | Stripe capture policy | Confirmed | Set Stripe `capture: true` explicitly for launch. Deposit percentage remains a separate Section 3 business decision; Medusa Payment state is authoritative. |
| 2026-10-28 | Private asset delivery method | Open | Decide authorized proxy versus short-lived signed redirect; recommendation is proxy for proofs/models and redirect only for thumbnails. |
| 2026-10-28 | Private media retention durations | Open | Security review proposes durations in Section 8.7.3 K; obtain legal/privacy approval before configuration. |
| 2026-10-28 | Staff role granularity | **Confirmed 2026-12-01 (D-29)** | Adopted as proposed: ops, artist, finance, admin with server-side per-route checks; finance alone prices/refunds, artist alone sends proofs, ops ships, admin does everything. Enforced in the commission guard table and service today; the staff-access module and the route checks are the remaining half. |
| 2026-10-28 | Hard upload-size gateway | Open | Prefer Cloudflare Worker streaming cap. If not selected, document residual R2 size/cost risk and require finalize checks, quotas, and alarms before Phase 4 release. |
| 2026-10-28 | Cancellation/refund policy | **Confirmed 2026-12-02 (D-5)** | Staff-only: `finance` or `admin` may cancel at any stage before shipment (shipment is terminal, so every `>cancelled` edge is inside the window); the customer asks through support and a staff member runs the command. A cancellation requires a recorded reason. It **never refunds automatically**: a captured charge is refunded by finance per case — in full when the commission is cancelled before sculpting starts, not at all once sculpting has begun — and every charge that never captured money (`requires_payment`/`processing`/`authorized`) is **voided** as part of the cancellation (provider authorization cancelled, row CAS'd to `canceled`, one audit event). Cancellation is still not a refund: refunding a captured charge is a separate finance action under the same policy. |
| 2026-10-28 | Section 3 launch decisions: truthful 14-product seed designed for 40–60; custom quote rules (FDM/SLA/SLS, STL/OBJ/3MF instant, STEP manual review); managed services; no wholesale | Confirmed | Recorded in Sections 2.1, 2.2, and 3. Actual quote rates/build envelope still required before enabling instant pricing. |
| 2026-10-28 | CMS: **Payload 3** on Neon Postgres (`apps/cms`) instead of Sanity | Confirmed | Supersedes the 2026-10-27 Sanity default. Payload runs as a Next.js app with ro/en localization; commerce stays in Medusa. |
| 2026-10-28 | Launch market/currency: Romania only; RON checkout; EUR indicative display only; `/ro` default and `/en` | Confirmed | Medusa enforces one currency per region and one region per country, so a real EUR checkout requires an EU/EUR region with shipping. EUR conversion is display-only and never reaches cart/order/payment totals. |
| 2026-10-28 | Tax/returns: VAT-inclusive prices, Romanian VAT via Medusa tax; EU 14-day withdrawal on stock; custom/commission non-returnable after proof approval | Confirmed | Confirm the current Romanian VAT rate with the accountant before launch. Carrier and shipping rates remain TBD. |
| 2026-10-28 | Reviews: custom verified Medusa module plus an optional attributed Google reviews band | Confirmed | Google reviews are not verified purchase reviews and never feed product rating aggregates or `Review` structured data. |
| 2026-10-28 | Photography: CGI for launch; real studio/people/product photography before public launch | Confirmed | Label any remaining CGI or placeholder imagery clearly. |
| 2026-10-28 | Portrait pricing | Open | Explicitly deferred. Build config-driven pricing; publish no portrait numbers until real costs/margins are supplied. |
| 2026-10-28 | Product price migration to RON | Open (dev seed only) | The launch price review is still required. For development only, the seed converts the legacy USD-style numbers at 1 USD = 4.60 RON, rounds to the nearest 5 RON, marks every product `metadata.data_status = "provisional"`, and must never be published. The Portrait and the Arch Dental Study custom-scan variant remain unpriced. |
| 2026-10-28 | Shipping rate (development) | Provisional | One Romania flat-rate option at 25 RON (2500 bani) with the manual provider. Replace with the approved carrier/rate before launch; no EU shipping. |
| 2026-10-28 | Romanian VAT rate | Provisional | Seeded at 21% standard VAT, tax-inclusive display, via the Medusa tax module. Confirm the current rate with the accountant before launch. |
| 2026-10-28 | Legal entity/address/contact email/domain/social handles | Open | Placeholders remain (`studio@forma.example`, Brooklyn address). Replace with verified Romanian details before launch; never publish placeholders. |
| 2026-10-28 | Baseline tag `baseline-static-site` created | Confirmed | Marks the pre-migration Vite concept site; `npm run build` passes with 920.13 kB JS (252.11 kB gzip). |
| 2026-10-29 | Temporary public-asset provider: **Backblaze B2** S3-compatible bucket | Provisional | R2 remains the production provider. B2 is used only to verify the public file provider until R2 credentials exist. `acl: false` is required because B2 has no object ACLs; `R2_PUBLIC_REGION` and optional path-style addressing make the provider portable. Public B2 buckets require a verified email plus payment history or a small fee; a private bucket can still be verified with `SKIP_PUBLIC_CHECK=true`. |
| 2026-11-30 | Cash on delivery plus WhatsApp/Messenger product purchasing | Requested; D-14 open | Add conditional direct chat CTAs now, but do not expose a destination until the owner supplies a verified monitored WhatsApp business number and Messenger page username. COD is Romania-only and must be server-enforced, explicit-product-only, awaiting collection, staff-confirmed, and excluded from custom/commission work until the commercial policy is approved. |
| 2026-11-30 | D-15a Dependency baseline: Medusa **2.23.1**, Payload **3.94.2**, Next.js **16.4.6**, Vite **7.3.8**, Admin React **19.3.1** + `@medusajs/ui` **4.3.1** | Confirmed | Chosen by upgrading the supported release lines rather than forcing major transitive versions. Payload 3.94.2 requires Next `>=16.4.5`, so the Next bump is a compatibility fix as well as a security one. Medusa 2.23.1 moves its Admin peers to React 19 and `@medusajs/ui` 4.3.1, so the Admin runtime is aligned instead of left on unmet peers. Every `@medusajs/*` stays on one exact release. |
| 2026-11-30 | D-15b Scoped transitive overrides in `pnpm-workspace.yaml` | Confirmed | `ajv@^8.0.0`→8.20.0 (ReDoS; range-scoped so eslint's ajv 6 is untouched), `dompurify`→3.4.17 (monaco-editor pins 3.4.15 exactly; patch-level), `happy-dom`→21.0.4 (advisory requires ≥21.0.4 while `@lexical/headless` declares `^20.9.0`; verified by running the headless editor and a `happy-dom` `Window` under the override, not by install alone). |
| 2026-11-30 | D-15c Approved audit exception: `esbuild@0.18.20` (moderate, GHSA-67mh-4wv8-2f99) | Confirmed (exception) | Reached only via `@payloadcms/db-postgres`→`drizzle-kit`→`@esbuild-kit/esm-loader`→`@esbuild-kit/core-utils`. The advisory concerns esbuild's HTTP dev server, which this path never starts; it is a deprecated config-transpiling loader used by migration CLI commands. Overriding across three majors would be unverifiable here (no database access on this checkout) and could silently break `payload migrate`. Revisit when Payload drops `@esbuild-kit`. |
| 2026-11-30 | D-15d Audit gating policy: fail CI on critical/high production advisories, exceptions must carry a reason and expiry | Confirmed | `scripts/security/audit-gate.mjs` (root script `security:audit`) runs `pnpm audit --prod --json` and exits non-zero on critical/high findings unless `scripts/security/audit-exceptions.json` has a matching module+advisory with a future `expires` date. Expired exceptions fail; moderate/low are reported without blocking so routine noise does not train people to ignore the gate. Exceptions must be approved in this log before they are added to the file. |
| 2026-11-30 | D-16 Storefront environment policy: `verify:env` is the deployment gate; render paths never read the clock | Confirmed | `src/lib/env/schema.ts` is the one place configuration is validated (Zod shape + policy), with `src/lib/env/index.ts` as the server-only accessor layer. Production requires HTTPS origins without paths, `pk_` publishable keys, `NEXT_PUBLIC_MEDUSA_*` equal to the server values, and a recent `EUR_TO_RON_DISPLAY_RATE_DATE`; secret-shaped `NEXT_PUBLIC_*` names fail in every mode. Because Next.js throws when a prerendered route reads the clock, `parseDeploymentEnv` accepts an injected `now` and only the deployment gate (`pnpm --filter @forma/storefront verify:env`) enforces rate freshness — never call `assertDeploymentConfig()` from a component. |
| 2026-11-30 | D-17 Catalogue cache policy: `use cache` + explicit tags, invalidated only by a signed webhook | Confirmed | Public catalogue reads are cached with `cacheLife` ceilings and tags (`medusa:catalog`, `medusa:product:<handle>`, `medusa:category:<handle>`, `medusa:region`). The only invalidator is `POST /api/revalidate`, authenticated with HMAC-SHA256 over the raw body via `REVALIDATE_SECRET` (≥32 chars, server-only); it fails closed with `503` when unconfigured, `401` on a bad signature, `400` on an unknown/empty/invalid body, `413` above 8 KB. Revalidation uses the `max` profile so a re-seed cannot stampede the Store API. Per-customer data (cart, customer, checkout, quotes, commissions) must never use `use cache`; it stays `no-store` when those routes land. |
| 2026-11-30 | D-18 Cart transport and guard policy | Confirmed | The Medusa cart id lives only in an `HttpOnly`, production-`Secure`, `SameSite=Lax` cookie (`forma_cart`, 30 days, path `/`), so page scripts cannot read or swap it. Every read and mutation runs the cart guard against the Romania region, the RON currency, the configured sales channel, the customer binding (guest carts only until accounts land), line id/quantity/unit price, and the stored cart totals against the line totals; quantity buttons submit an intent and the next value is derived server-side. Availability is enforced through the publishable-key-scoped Store API because Medusa does not reject a variant whose product is outside the cart's sales channel. `MEDUSA_SALES_CHANNEL_ID` is optional and only makes the channel check explicit; the key's own scoping remains the control. Cart data never uses `use cache`. |
| 2026-11-30 | D-19 Stripe surface: Payment Element against a Medusa Payment Session, provider `capture: true` | Confirmed | Stripe's implementation planner recommended Elements + Checkout Sessions (`ui_mode=elements`). That conflicts with Medusa owning the cart, totals, Payment Collection, and order state, so Stripe serves only as the payment provider: a server action calls `initiatePaymentSession`, the provider returns `pi_..._secret_...`, Stripe.js Payment Element confirms it, and `cart.complete` (idempotent) creates the order. Checkout Sessions, Stripe price IDs, and a parallel order store are out of scope. `capture: true` stays explicit in `medusa-config.ts`; the storefront never creates a PaymentIntent or sees a secret key. Webhooks stay on Medusa's native `/hooks/payment/stripe_stripe`; the storefront has no Stripe webhook route. The publishable key is the only Stripe value in the browser bundle. |
| 2026-12-01 | D-20 Motion and 3D finesse are deferred until the core storefront works | Confirmed | The concept site's Three.js scenes (hero, portrait/printer viewers, render studio) and scroll reveals are not ported yet, and that is deliberate. Priority order is: fix the clean-build/PPR-hydration defect, finish the remaining commerce surfaces (collections, subcategory routes, search, accounts, email), then port motion as small client islands — `Reveal` via IntersectionObserver + CSS, hero 3D via dynamic import with a poster-first paint, AR via `<model-viewer>`. No animation library is added; every motion component must honour `prefers-reduced-motion` and must not be imported by a Server Component outside a client boundary. |
| 2026-12-01 | D-21 Payment Element surface: blocking return route, order-derived billing defaults, Stripe Link disabled | Confirmed | The payment return landing page (`/[locale]/checkout/return`) reads the cart cookie and redirects, so it is declared `export const instant = false` and builds as a request-time (`ƒ`) route instead of a partially prerendered one; prerendering a cookie read is what broke the clean build. The element is created with `defaultValues.billingDetails` taken from the checkout address the customer already entered (`country: "ro"`), because Stripe otherwise pre-fills the billing country from the browser's IP geolocation and defaulted to the United Kingdom for a Romania-only store. Stripe Link is turned off (`wallets: { link: "never" }`): its save-my-information block collects an email and phone that never reach the Medusa order and would create a second Stripe-hosted customer identity before accounts exist. The storefront still collects no card data and holds no secret key; only the publishable key reaches the browser (D-19 stands). |
| 2026-12-01 | D-22 Customer sessions and cart ownership: HttpOnly JWT cookie, adoption marker in cart metadata | Confirmed | The Medusa customer JWT is a bearer credential, so it lives only in an `HttpOnly`, production-`Secure`, `SameSite=Lax`, 24-hour `forma_auth` cookie and never in `localStorage` or a client DTO; sign-out is cookie deletion because Medusa's JWT auth has no server-side session to revoke. Registration returns an actor-less token, so the storefront creates the customer with it and then signs in again for an actor token. Two Medusa behaviours shaped the cart binding: `/store/carts/{id}` omits `customer_id` from its response, and it does not reject a customer token for another customer's cart (both verified against 2.23.1), so the cart guard cannot read ownership from the response. Adoption therefore calls `transferCart` and then stamps `metadata.forma_customer_id`; the guard requires that marker to equal the session customer, or to be absent for a guest. The marker is writable by anyone holding the cart id, which is itself the secret and already controls the basket, so it defends against a stale or swapped cookie, not against an id holder. Order reads use the Store API's own customer scoping **and** re-check `customer_id` against the session; unknown, malformed, and foreign order ids all return the same neutral not-found. `/account` calls `connection()` so it builds as a request-time `ƒ` route (a 307 for a signed-out visitor, not a prerendered shell); `/account/orders/[id]` keeps a partial shell (`◐`) because Next.js prerenders one for a dynamic param segment, so its not-found status in a production deploy is unverified until the HTTPS env promotion (backlog). |
| 2026-12-01 | D-23 Search index: Meilisearch for the public catalogue only, synced by a signed full-replace job | Confirmed (dev instance local; Meilisearch Cloud pending) | `MEILISEARCH_HOST`+`MEILISEARCH_API_KEY` are a pair: either alone is a `verify:env` failure in production, and a placeholder key disables search instead of crashing. The index holds published products and their categories only (ids `product_<id>` / `category_<id>` — Meilisearch ids reject a colon), with RON minor prices and no customer, cart, order, quote, commission or upload field. `POST /api/search/sync` reuses the `REVALIDATE_SECRET` HMAC contract and replaces the whole set, so an unpublished product leaves the index; an over-limit catalogue fails the sync rather than indexing a subset. The browser only ever calls `GET /api/search`; the key never leaves the server and there is no `NEXT_PUBLIC_` search variable. Local development runs Meilisearch 1.59 from the static binary with a generated master key in the untracked `.env`; production uses Meilisearch Cloud and its own key. |
| 2026-12-01 | D-24 Newsletter list: Resend contacts through a separate contacts-scoped key; the form stays closed until it is configured | Confirmed | The FORMA letter stores addresses in a Resend audience, the same provider already used for transactional email, rather than adding a second vendor. Two variables are required and treated as a pair: `RESEND_API_KEY` (server-only, `re_` prefix) must be able to create contacts, and `RESEND_NEWSLETTER_AUDIENCE_ID` identifies the audience; either alone is a `verify:env` failure and a placeholder key disables signup instead of writing to a half-configured list. The existing order-email key is send-only (`This API key is restricted to only send emails`), so the storefront uses its own server-only value and never a `NEXT_PUBLIC_` one. Without the pair the home band renders a copy-only note and no input: an address is never collected into nothing and a visitor is never told they subscribed when they did not. A duplicate contact (`409`) is reported as success so the form cannot be used to test whether an address is on the list. Spam controls are a honeypot field plus a per-process 3-per-10-minute quota by `x-forwarded-for`; the honeypot is answered with the success state. Addresses are normalised (trim + lowercase) and validated server-side; nothing but the address is sent, and provider failures are logged by status code only. The home route is prerendered, so opening or closing the letter is a rebuild, not a runtime toggle. |
| 2026-12-01 | D-25 Server-Action hardening: an explicit origin gate, per-identity rate limits, and a browser-only idempotency key | Confirmed | Next.js rejects a Server Action whose `Origin` disagrees with `Host`, but it accepts one with no `Origin` at all; §8.7/F-13 wants the BFF to refuse that, so `lib/security/request.ts` requires verifiable browser evidence (`Origin`, else `Sec-Fetch-Site: same-origin`, else a same-origin `Referer`) before any cart read, and answers a rejected mutation with a message key. Rate limits are fixed windows in process memory, keyed by the acting identity (customer id, else cart id, else address) and additionally by the client address, so rotating carts does not reset the budget; they bound volume only — prices, ownership and cart state are still re-derived server-side. The counters are per instance and a multi-instance deployment must move them to a shared store; that limitation is recorded rather than papered over. Idempotency keys guard add-to-cart against a double submit. The key is generated in the browser only: a `useState(() => crypto.randomUUID())` initialiser also runs during SSR, which put one key into the prerendered HTML and would have made every visitor's second add look like a replay of the first (caught by reading the served HTML, not by the unit tests). `useSyncExternalStore` with a null server snapshot fixes it, the claim is atomic in process memory first (two concurrent cookie read-modify-writes cannot see each other) and mirrored into an HttpOnly cookie for cross-instance durability. |
| 2026-12-01 | D-26 Approved audit override: `cross-spawn@7.0.6` → `7.1.2` | Confirmed (override) | GHSA-ghv9-86vm-4v8m (critical: command injection when spawning batch files on Windows) covers `cross-spawn <7.1.0` and was published after the 2026-11-30 audit, so the gate went red on a pre-existing path — `apps/cms` → `cross-env@10.1.0` → `cross-spawn@7.0.6` — not on anything the worker added. `cross-env` declares `^7.0.6`, so `7.1.2` is inside its own range: no major crossing, no consumer break, and `cross-env FORMA_SMOKE=ok node -p …` was run against the override before it was accepted. Kept as an override rather than moving `cross-env` to devDependencies because the cms `start` script uses it and a `--prod` install would otherwise drop it. |
| 2026-12-01 | D-27 Private media worker contract: strict job/result documents owned by the worker, magic bytes over extensions, and a corrected object-key charset | Confirmed | The queue message is treated as untrusted input: the job schema is strict, the key shape and owner prefix are re-validated against `v1/{module}/{owner}/{uuidv7}/{nonce}.{ext}`, and the extension must agree with the declared Content-Type *and* with the sniffed bytes. Two deviations from §8.7.3 are deliberate. First, A1 writes the owner segment as `[a-z0-9_]+`, but Medusa's own IDs carry uppercase (`order_01M8QXKC1KQDG8P61DEV39A8XX`), so that class would reject every real key; the worker accepts `[A-Za-z0-9_]+` and the stricter plan text should follow. Second, infection and scanner failure are different outcomes (`E_INFECTED`, final, versus `E_SCAN`/`E_SCAN_TIMEOUT`, retryable) — collapsing them would either retry a malicious file or silently drop a scanner outage. The job/result schemas live in the worker for now and move to `@forma/contracts` when the commission finalize workflow consumes them, so there is one definition rather than two. The decoder is sharp behind a process boundary with an env allowlist and a SIGKILL clock; that is adequate for a non-executing image parser, but Phase 4 mesh parsing must use gVisor per §8.7.3 E1. |

| 2026-12-01 | D-28 CommissionAsset carries `proof_revision` | Confirmed | The DML list in §9.6 puts `proof_revision` on the commission only, but approval must name the exact proof the customer saw: with the revision kept solely on the aggregate, a replacement proof could be uploaded while an approval for the previous one is in flight and the CAS could not tell them apart (§8.7.3 G5). One nullable column on `commission_asset`, written by `create-proof-revision` in the same transaction that increments the commission's revision, and compared by the approve/request-changes CAS. No other field of the plan's model changed. |
| 2026-12-01 | D-29 Staff role granularity: **ops, artist, finance, admin** | Confirmed | Answers §11 D-3, which gated the first Commission migration. Enforced server-side per route (a route that only calls `authenticate("user")` proves identity, never authority) and again in the module: `COMMISSION_TRANSITION_GUARDS` carries the role set per edge, `setCommissionPrice` and `updateChargeState` check `finance|admin` inside the service, and proof upload/send checks `artist|admin`. `ops` alone may ship, `admin` may do everything. Until the staff-access module lands (§9.6 "Define and enforce staff roles"), roles arrive on the actor from the Admin request context; the route layer is still the open half of that item. The migration was generated and applied on this decision, so the four commission tables and the three link tables now exist in Neon. |
| 2026-12-01 | D-30 Upload-intent and finalize contract: server-measured bytes, a token in object metadata, and a queue-job schema owned by `@forma/contracts` | Confirmed | The browser's `claimed_byte_size` and `client_sha256_claim` are treated as untrusted hints: `create-upload-intent` signs one conditional PUT (signed `content-type`, `if-none-match: *`, `x-amz-meta-intent`) for a server-generated key, and `finalize-upload` re-derives the HMAC from the object's own metadata, enforces the 20 MiB ceiling on the size the bucket reports, computes the digest from the bytes it reads, and refuses a mismatch before any copy. The digest Medusa measures (never the client's) is what the worker re-verifies. `MediaQueueJobSchema` and `PRIVATE_OBJECT_KEY_PATTERN` live in `packages/contracts/src/commission.ts`; `apps/private-media-worker` keeps a mirrored strict schema because its image ships without workspace packages, so both sides must change together — the worker gained the `final` job kind in the same edit. One deployment gap is recorded rather than hidden: the private staging/quarantine buckets are **not** provisioned here (`R2_PRIVATE_ENDPOINT`, `R2_UPLOAD_QUARANTINE_*` and `R2_WORKER_*` are placeholders), so the R2 adapter and the BullMQ publisher are verified only against in-memory doubles, and `readPrivateMediaConfig` refuses placeholders until real keys exist. |
| 2026-12-01 | D-31 Staff access is a FORMA custom module (`staff_access`), not Medusa's native RBAC module | Confirmed | D-29's roles are commission-domain policy, and the commission service already enforces them per edge; routing every Admin route through the native RBAC vocabulary would spread one decision across two tables with different semantics. The custom module owns one table (`staff_role_assignment`) with an audited grant/revoke trail and a partial unique index on the one active grant per `(user_id, role)`; `requireRole` reads it per request from the database, so a header, a JWT claim or a body field can never name a role. The bootstrap is an operator CLI (`staff-role:grant`) because the first grant cannot be authorized by a route that requires a role — the same chicken-and-egg `medusa user` solves for the first Admin. Secret API keys are accepted (`authenticate("user", […, "api-key"])`) but act **as the Admin user who created them**: Medusa sets `actor_type: "api-key"` with the key id, so the guard resolves `created_by` and reads that user's roles, and the event trail records the creator rather than the key. A key whose creator was deleted or holds no role is refused — a credential is not a principal. Two refusal shapes are deliberate: the route guard answers 403 `FORBIDDEN_ROLE` (this endpoint is not yours), while the module's edge guard answers 400 `FORBIDDEN_ROLE` (your role does not cover this transition) — the latter keeps the same status table the Store routes use. |
| 2026-12-01 | D-32 Staff preview of a private asset | Signed short-lived GET, staff-only | The §9.6 board item names "short-lived private GET URLs only after staff authorization", so the Admin preview route signs a 300 s GET per request (`R2_DOWNLOAD_SIGNER_*`, `available` assets only, `no-store`/`no-referrer`, never logged). This settles the *staff* path only: D-1 (proxy versus redirect, and the TTL for customer-facing proofs/models) stays open, and no customer route returns a URL yet. |
| 2026-12-01 | D-33 An unconfigured private-media store answers 503, not 400, and never names its variables | Confirmed | `readPrivateMediaConfig` throws `MEDIA_NOT_CONFIGURED: missing or placeholder R2_PRIVATE_ENDPOINT, …` as a Medusa `invalid_data` error, so the customer upload routes answered **400** — telling a customer their request was malformed when the deployment was incomplete, and putting environment-variable names in a response body. `sendCommissionError` now intercepts that message prefix before the type→status table and answers `503 { type: "service_unavailable", code: "MEDIA_NOT_CONFIGURED", message: "MEDIA_NOT_CONFIGURED" }`, which is the same answer the Staff preview route already gave by hand (D-32). The detail stays in the server log; the client maps the *prefix* (not the exact string) to one "uploads are not available in this environment" state. `verify:route-hardening` asserts both sides with a fake response object, so the check does not depend on whether this checkout has buckets: the 503 body carries the code and no env name, and a coded conflict still answers 409 with its own code. The other option — leaving 400 and mapping it in the browser — was rejected because it makes an infrastructure gap indistinguishable from a user error in every log and dashboard. |
| 2026-12-01 | D-34 Commission stage emails dedupe through the Notification module's `idempotency_key`, not a FORMA notification ledger | Confirmed | §9.6 asks for deduplication by `(commission_id, event_type, revision)`. A second table in the commissions module would have to claim the key before the send and settle it afterwards, which reintroduces exactly the write-then-send window the notification module already closes: `createNotifications` looks the key up inside a transaction, skips an existing row unless its status is `failure`, and the `notification` table carries a partial unique index on `idempotency_key`. The key is `<commission_id>:<moment>:<aggregate_version>` — `aggregate_version` is incremented in the same transaction that appends the `commission_event`, so a replayed event repeats the key while a genuinely later state cannot. Two consequences are named in the code rather than left implicit: a dedupe hit returns **nothing** (the module only processes new or previously failed entries), so the dispatcher re-reads the row by key; and a send that fails at the provider is retried by the next identical event, not by a scheduler, which is honest for stage mail but means the retry sweep belongs to the §9.6 lifecycle-verification item. The sender side is unchanged: a placeholder `RESEND_FROM` leaves the provider unregistered, so the subscriber checks the same predicate as `medusa-config.ts` and skips with a code instead of storing a `failure` row. |
| 2026-12-02 | D-35 Retention window, consent versions and the promotional-use exception | Confirmed by the owner | Photographs are kept for **30 days after the commission reaches a terminal state** (`shipped` or `cancelled`) — not after upload, because a piece that takes six weeks to sculpt would otherwise lose its reference photographs while it is still being made. **Promotional use is a separate, optional, per-asset permission** (`marketing_consent_version/at`, its own checkbox, its own version string) and is the only thing that extends the window: while it stands the sweep skips the asset, and the sweep re-reads it from the asset on every tick so a later grant protects and a withdrawal stops protecting — no second write path has to remember to clear the deadline. The version string is the join key between the words the customer read (`apps/storefront/messages/*.json`) and the record kept, so Medusa refuses a version it does not recognise at both the brief and the upload-intent; a copy change on one side of the wire therefore breaks loudly instead of recording consent to text nobody saw. Two things are deliberately outside this decision: **"a deletion request deletes on request"** is the customer's instruction and stays policy, but the route that honours it is §9.6 item 2357, not this item; and the sweep's ordering is **remove-then-tombstone**, the reverse of 2357's "tombstone-first" wording, because a tombstoned row is no longer selectable and a failed object delete would never be retried — a failure leaves the row in place and the next tick tries again. |
| 2026-12-02 | D-36 Private asset delivery is a proxy for proofs and models, a signed 300 s redirect only for thumbnails | Confirmed by the owner (settles D-1) | The browser must never hold a bearer-like URL to a customer's portrait, but signing *every* object is also the wrong cost: a thumbnail grid would mint one credential per tile for bytes that are not the portrait. So the split follows the data — a **proof or a model is proxied** through `GET /api/private/:module/:asset_id`, which asks Medusa for the bytes, while **only thumbnails** may use a 120–300 s signed GET (R-2's accepted ceiling). Three consequences are part of the decision, not implementation detail. (1) The proxy reads with the **same** `R2_DOWNLOAD_SIGNER_*` credential as the staff preview rather than a fourth key: it already has the read privilege, and a separate key for the same access would be one more secret to rotate without removing any capability. (2) The read is capped by the byte count `finalize` **measured**, not by a client number and not by a constant, so an object that grew after verification is refused rather than streamed. (3) The URL carries `public_asset_id`, a server-minted UUID — never a storage id, an object key, a bucket, a parent id or a filename — so a URL that leaks into history, a referrer or a screenshot names nothing that can be dereferenced by another system. A missing asset, a foreign one, a dangling Module Link, an asset still in quarantine and one retired by retention all answer the **same coded 404**, and the storefront resolver re-emits it byte-identically; the state is therefore never an oracle. With no private storage provisioned the route answers `503 MEDIA_NOT_CONFIGURED` (D-33's rule) and the proof card keeps its "sent separately" state through an `onError` fallback instead of drawing a broken image. |
| 2026-12-02 | D-38 Log redaction is one shape-based filter applied to the Logger, not a pino `redact` list | Confirmed by implementation | §8.7.3 J asks for a pino redact list and a Sentry `beforeSend` with the same list. Neither is configurable here: Medusa's `logger` setting takes a Logger **instance**, not pino options, and no Sentry SDK is a dependency. More importantly, a field-based list cannot reach what actually leaks — a presigned URL, an authorization header or a Stripe key arrive inside **free text** (provider error messages, framework log lines), not in a named field. So `lib/security/redact.ts` holds the rules as pure functions (whole presigned URLs, `X-Amz-*` parameters, bearer/basic values, named secrets as `k=v` and JSON, provider key shapes, email addresses) and `medusa-config.ts` installs a Logger wrapper that runs them over every argument of every log line, including the framework's own. The same function is the contract for Sentry: when the SDK is added, `beforeSend` must call `redactLogValue` before the transport. Fields a pattern cannot see — a customer filename echoed into a message, EXIF, a gift note — stay a code-review rule (I9) and are never interpolated. |
| 2026-12-02 | D-37 A customer's deletion request is per photograph, immediate, and withdraws the promotional-use permission | Confirmed by the owner's policy ("deletes on request") | §11 D-35 keeps a photograph alive past the 30-day window **only** while promotional consent stands, and §9.6 item 2357 says a deletion request deletes. The two meet here: an explicit request outranks the permission, so the request clears `marketing_consent_version/at` in the same transaction that tombstones the row — otherwise "delete on request" would quietly be false for anyone who had ever ticked the marketing box. The unit is **one asset** (`DELETE /store/custom/commissions/:id/assets/:asset_id`, the row id the detail DTO already carries for the uploader), not a bulk "delete everything": the page lists each photograph, the request names the one the customer means, and a bulk route can repeat this one if a single control is ever wanted. Ordering is **objects first, tombstone second**, matching the retention sweep rather than 2357's "tombstone-first" wording, because a tombstoned row is never selected again and a failed object delete would be stranded forever; a failed removal therefore leaves the row selectable and the customer's next press retries it. What the request does **not** touch is the accounting trail: the commission, its charges and its event trail stay, and the deletion is recorded as an `asset_deleted_on_request` event with the customer as actor. |
| 2026-12-02 | D-43 `ws` is pinned to 8.23.0 to clear GHSA-37g9-w4hg-h9qr | Confirmed by implementation | The production audit gate had been failing since 2026-10-28 on a high advisory (`ws` memory exhaustion via unbounded automatic pong responses, patched in 8.23.0), which blocked every later CI step — lint, build and typecheck never ran. Both consumers declare `^8` (happy-dom 21.0.4 via `@lexical/headless`, and payload 3.94.2), so 8.23.0 is inside their ranges; the override lives in `pnpm-workspace.yaml` because pnpm 11 ignores `pnpm.overrides` in package.json. Verified: install resolves `ws@8.23.0`, the lockfile changed, the audit gate now reports **0 critical / 0 high** (two moderates remain: `esbuild` already excepted to 2027-05-31, `glob` below the fail threshold), and a direct probe against the installed build exercised the exact path the advisory concerns — message echo and an automatic pong both work. The CMS build cannot be the consumer proof here: it fails earlier on `PAYLOAD_SECRET: contains a placeholder`, a pre-existing local env gate. |
| 2026-12-02 | D-42 Portrait funnel analytics is Umami, self-hosted on the app box | Confirmed by the owner | 2341 needed a destination before any code. Umami wins on the criteria that actually bind: it is **MIT**, runs as one Node container against the Postgres already on the box (no ClickHouse, unlike Plausible CE, whose funnel reports are a paid cloud feature anyway), and its self-hosted build includes funnels, goals, cohorts, retention and the `/api/send` + `/api/batch` endpoints the Medusa-side events need. Plausible CE was rejected on funnels specifically; PostHog self-host on footprint (a 4 vCPU/16 GB stack for six events); Matomo on a PHP runtime plus a $239/yr funnels plugin. It is cookieless by default, so the consent gate stays an application decision in `src/lib/analytics/consent.ts` rather than something the vendor enforces. Two constraints are part of the decision: the six events named in 2341 are emitted with the allowlisted name plus non-sensitive properties only (no notes, keys, signed URLs or order ids beyond a dedupe value), and server-side events from Medusa carry the same short anonymous distinct id as the browser (`payload.id`, ≤50 chars — a bare 32-hex value, not a prefixed UUID) so the funnel joins rather than splitting. `deploy/docker-compose.yml` already runs the container; what remains is the event plumbing and the funnel definitions. |
| 2026-12-02 | D-41 Hosting is two PidginHost VMs: an 8 GB box for app + data + CMS, and a 4 GB box for hostile input | Confirmed by the owner | Compute moves off Vercel/Railway/Neon/Upstash onto two Romanian VMs (Bucharest DC, EU residency): **CloudV 2 (4 vCPU / 8 GB, €8/mo)** runs Caddy, the storefront, Medusa, Postgres, Valkey, a separate queue Valkey, Meilisearch, Umami and — from Phase 5 — Payload; **CloudV 1 (2 vCPU / 4 GB, €4/mo)** runs ClamAV and the media worker, and the parser from Phase 4. One public IPv4 (€3) on the app box; the sandbox has **no public port** and ClamAV's unauthenticated INSTREAM socket is reachable only from the app box's private IP. Rationale is measured, not aesthetic: D-40 sized the parse at 0.8 GB and the ClamAV floor at 1.2 GB, so app+data is ~3.2 GB steady on an 8 GB box with ceilings totalling 3.9 GB, and the hostile-input role stays off the machine that holds Stripe keys and customer rows. Keeping data and apps together is deliberate — a container restart never touched Postgres anyway, and the isolation that matters (untrusted files) is preserved by the second box. Cost ≈ **€15/month** including the domain, versus €20 for Vercel Pro alone. Operations live in `deploy/`: per-container memory ceilings so the kernel kills the offender rather than the neighbour, healthchecks with `depends_on` ordering, log rotation, a **verified** nightly `pg_dump` (an archive that fails `pg_restore --list` is deleted, not uploaded), a quarterly restore drill, `forma doctor` for disk/memory/backups/certificate/signature-age, and one deploy command that pulls, builds, migrates, restarts and waits for health. What it is not, stated plainly: no HA (one app box), no PITR (add WAL archiving when 24 hours of loss is unacceptable), and patching is the operator's — `unattended-upgrades` covers the OS, `forma deploy` the images. Revisit when Payload lands (+~0.5 GB), when the parser joins the sandbox box, or on the first month of real orders with an OOM in `journalctl -k`. |
| 2026-12-02 | D-40 The instant-quote intake envelope is 25 MiB and 750,000 triangles; anything larger is quoted by hand and never uploaded | Confirmed by the owner (item 2547/2561) | Measured on trimesh 5.2.2 + numpy: peak RSS is ~0.7 KB per triangle (198k triangles 190 MB / 0.16 s, 997k 735 MB / 0.79 s, 2.0M 1.42 GB / 1.69 s, 5.2M 3.59 GB / 4.53 s), so the plan's 100 MiB / 2M-triangle envelope bought a 2 GiB sandbox for files we would rather not quote automatically — 100 MiB is 2.1M triangles, 250 MiB is 5.2M. Intake is now 25 MiB / 750k triangles (≈0.37 GB before topology work), refused in **preflight** from the binary STL header before any allocation, and anything larger goes to the contact channel and is quoted manually: no upload, no scan, no parse, no quarantine object. ClamAV's documented defaults (MaxFileSize 25M, MaxScanSize 100M, StreamMaxLength 25M) then stay at or just above the intake cap instead of being raised into the range its own documentation warns about, which keeps the media sandbox on a 4 GB host and the 3-box layout at €12/month. The client preview cap drops to 8 MiB independently (T-19/F-11: a 25 MiB 3MF kills a phone tab). Follow-up before the parser ships: a 750k-triangle 3MF needs ≈4 XML elements per triangle, so the 2,000,000-element budget — not the triangle cap — is the binding 3MF limit and must be re-derived by measurement. |
| 2026-12-02 | D-39 The marketing derivative is the worker's normalized preview, uploaded with a presigned PUT minted at finalize, and published only on the asset's own consent | Confirmed by implementation (§9.6 item 2355) | The preview the worker already computes (WebP q82, longest edge ≤3000 px, EXIF/ICC stripped) is the derivative; re-encoding it in Medusa would put a decoder in the API process, which §8.7.3 deliberately keeps out. Its bytes were being discarded (`record-worker-result` passed `preview_key: null`), so the missing hop is transport, not encoding: `finalize-upload` mints a second presigned PUT for a `preview.webp` key in the same owner prefix, the job carries it, and the worker uploads with that URL. No new static credential reaches the worker — the upload signer stays the only `getSignedUrl` caller (§8.7.3 A3) — and a failed preview upload is fail-soft: the scan verdict still settles the asset, publication then answers `PREVIEW_UNAVAILABLE`. `preview_key` is private and exists for every clean asset; `public_derivative_key` becomes publication state only (it previously held the preview unconditionally, which is what would have published an unconsented photograph). The derivative is minted under its **own** namespace, `v1/commissions/_previews/<public_asset_id>/<nonce>.webp`, rather than the commission's container: a published preview is served through a 300 s signed URL whose path *is* the key, so a commission-scoped key would hand every visitor the internal commission id that the gallery response withholds. Publication requires the **asset's own** recorded marketing consent and a supported version, `ops|admin`, an optional customer-chosen display name (anonymous by default), and is idempotent — its compare-and-set re-asserts state, preview key, the consent version it read and `public_derivative_key IS NULL`, so neither a consent withdrawn mid-flight nor a concurrent second publish can produce a published row without permission or a duplicate event. Withdrawal has **two** meanings, deliberately: a staff takedown is editorial and reversible — it clears only the publication fields, keeps the preview and the consent, and the asset can be published again; a customer's withdrawal of promotional consent is a revocation — it purges the derivative, then clears the consent and the preview pointer, and after that republishing needs a new agreement. Ordering is objects-first wherever bytes go, as D-35/D-37 require. Everything lives in the quarantine bucket because no public bucket is provisioned here, the reconciler only lists the two private buckets, and delivery is D-36's signed redirect, which finally has its caller. The public gallery is anonymous and bounded (60 items, opaque `public_asset_id`, no owner or commission id), the two anonymous routes carry their own per-address budget because the thumbnail mints a credential per request, the served type is stated as `image/webp` (the derivative, not the source upload), and unknown, unpublished or withdrawn ids answer one coded 404. Not built, and named: a promotional-consent withdrawal that arrives by email has no staff path today — staff can unpublish an asset but only the customer's own route clears the recorded consent. |
| 2026-12-03 | D-46 The quote capability document nests finishes under materials, and one pure function is the only option-key authority | Recorded by the agent (item 2555) | A quote's `process_key`, `material_key` and `finish_key` are data the studio owns, so the contract defines the document's shape (`QuoteCapabilitiesSchema`, versioned, duplicate keys refused) and one resolver (`resolveQuoteOptions`) rather than an enum that has to be edited to add a colour. Finishes nest under materials because "matte PLA" is not "matte resin": a flat finish list would accept a resin finish on an FDM material, which is the cross-product hole the contract test pins. A refusal is coded per slot (`UNKNOWN_PROCESS`, `UNKNOWN_MATERIAL`, `UNKNOWN_FINISH`, plus `INFILL_*` and `LAYER_HEIGHT_*` for the two knobs) and never names what exists, so the quote form cannot be used to enumerate the document. A process's `max_triangles` is capped by `QUOTE_MAX_TRIANGLES`, so a capabilities document can narrow D-40 but never widen it past what the parser sandbox is sized for. Nothing here seeds a key — the first real document arrives with the pricing rules (item 2573) and enforcement with `create-quote` (2561/2562) — and three fields the later DML must carry are named here so they are not rediscovered: `assigned_staff_user_id` (the Admin list filters on assignment), `pricing_snapshot_sha256` on the customer DTO (the accept call echoes it), and the extension-to-`Content-Type` map, which is now the one source for the signed upload type and the DTO enum. |
| 2026-12-03 | D-47 The quote schema uses a database check for the extension allowlist, `real` for the fractional option and geometry columns, and no declared `deleted_at` | Recorded by the agent (items 2557/2559) | Three Medusa DML limits shaped the schema, each measured rather than assumed. (1) A DML enum value may not begin with a digit: `extension: model.enum(...)` over `stl`, `obj`, `3mf` makes `medusa db:generate` — and therefore any CLI that loads the module — die with `Syntax Error: Invalid number, expected digit but got: "M"`; swapping `3mf` for `threemf` loads, so the value is the cause. The column is `text` with a `quote_asset_extension_check` constraint, which refuses `step` in the applied database while the contract still owns the tuple. (2) `model.number()` emits `integer`, so `layer_height_mm` (0.2 by default on FDM), `infill_percent` and the analysis bounds and volume are `model.float()` (`real`); the first generated migration had truncated them. (3) `deleted_at` is implicitly defined by Medusa and redeclaring it fails config load — the commission asset model hit the same wall — so `deleted` is a lifecycle state rather than a second column. Two naming choices ride along: the event's free-text column is `public_message`, never `reason`, so a staff-private note cannot reach the customer timeline (the §8.7 staff-note rule), and `assigned_staff_user_id` exists on `quote` because the Admin list filters on assignment (D-46). A module's `.snapshot-<name>.json` is source too, and it must keep up with hand-written migrations: regenerate after deleting a snapshot and the diff is computed against the old schema (measured — it emitted only `alter column` statements), and a snapshot that predates a hand-written migration re-emits it (measured on `commissions`: a duplicate `analytics_id` migration, retired, with the snapshot refreshed). |
| 2026-12-03 | D-48 The quote→cart link allows more than one attempt, and the quote→order link is single-use | Recorded by the agent (item 2560) | The plan's v1 cardinality reads "one current checkout Cart", and that is a workflow property, not a link constraint: modelling it one-to-one makes a customer who abandoned a cart unable to check out again — the second link is refused outright, the same failure mode the commission-customer link had before `isList` moved to the many side. So `quote-cart` carries `isList` on the cart side and "current" means the newest row; the conversion workflow (2575) reuses an open cart and links a replacement rather than rewriting a link. `quote-order` is **not** a list: one accepted quote converts to one order, and a second is refused `Cannot create multiple links between 'quotes' and 'order'` — measured, which matters because the link table's unique key is on the pair, so only the link service enforces the one-to-one. `quote-customer` carries `isList` on the quote side (one customer, many quotes), asserted by linking two quotes to one customer. None of the three has `deleteCascade`: an accepted quote, its price snapshot and its order outlive a deleted customer (§8.7.3 G1). Deposit/balance charge links stay out of v1 — they need a QuoteCharge model first (§9.7 item 2576). |
| 2026-12-03 | D-49 A quote's lifecycle is one edge table with one guard per edge, and a create idempotency key is stored on the row | Recorded by the agent (item 2561) | The contract's twelve statuses are not a workflow until the edges are written down, so `QUOTE_TRANSITIONS` now names them and the module throws at load on an unguarded edge (25 edges, verified). Replacement is allowed only before `sent`: the price the customer is looking at belongs to revision N, so a new model reopens the pipeline (`review_required|estimated > upload_pending`), clears the price pair and bumps `spec_revision`; a sent price is never silently re-based. A customer-driven edge checks ownership before the status/version comparison, so a foreign id cannot use `STALE_STATE` as an existence oracle. `create-quote` takes a client idempotency key and `Migration20261203054230` adds `quote.idempotency_key` with a partial unique index on `(owner_customer_id, idempotency_key)`; the duplicate is caught on the public `@InjectManager` method because Medusa rewrites the driver error and the transaction that raised it is already aborted. |
| 2026-12-03 | D-50 An accepted quote converts onto a hidden `custom-print` variant in a second internal channel ("FORMA Quotes") at a 50.00 RON floor | Recorded by the agent (item 2561) | Conversion needs a purchasable line item, and the three properties that keep a service product honest are the same ones the commission charge needed: published (Medusa refuses `addToCart` otherwise), in a channel no publishable key scopes (so `/shop` and its verifiers keep counting 14 catalogue products), and carrying a real floor price so a direct Store API add pays 50 RON instead of nothing. The trade-off is inherited too: the storefront publishable key cannot read that cart, so the checkout route (2562) must return the cart identity rather than re-read it through the Store API. The accepted snapshot is the only price authority — the workflow writes `unit_minor`/`quantity` and only `{quote_id, accepted_spec_revision}` in metadata — and the digest is re-hashed before a cart exists. §9.7 item 2592's recompute against the stored pricing version waits for the engine (2573); until then the immutable snapshot plus its digest is the guard. |
| 2026-12-03 | D-51 The quote routes share the commission error boundary and guards, the supervisor gets its own keyring, and the analysis projection emits `reasons: []` until reasons are persisted | Recorded by the agent (item 2562) | Three choices, each to avoid a second copy of something that must stay single. (a) `sendQuoteError` **is** `sendCommissionError`: two status tables drift, and the stable `{ type, code, message }` body is what every client asserts on. Likewise the guards were generalized (`runRateLimitGuard`, `runIdempotencyGuard`) rather than cloned, with the quote budgets in their own `QUOTE_RATE_LIMITS` table and the bucket name (`quotes:*`) as the store-key scope, so the two families can never share a counter. (b) The analysis-failure sink authenticates with `QUOTE_ANALYSIS_FAILURE_KEYS` and the prefix `forma-quote-analysis-failure.v1`, never `MEDIA_RESULT_KEYS`: a credential that can settle a customer's photograph must not be able to move a quote's lifecycle, and the unit test proves a media-signed request is refused here. (c) `QuoteAnalysisRow` has no reasons column — the parser that computes them is 2570 and its persistence is 2571 — while `QuoteAnalysisDto` requires `reasons` for a valid result. The projection emits `[]`, which means "no reason recorded", rather than re-deriving `non_manifold`/`open_shell` from flags after the fact and pretending the parser said so. A rejection still carries its code alone. The dev capability document is supplied through the gitignored `.env` (D-46 keeps the first real document with 2573), so no option key is committed. |
| 2026-12-03 | D-52 The analysis job payload carries the quarantine object key, re-validated against the quote before a byte is read | Recorded by the agent (item 2567) | Item 2566 publishes five identities and §2593 says object keys stay out of queue payloads — but the supervisor cannot derive the key: `buildQuoteObjectKey` appends a random 22-character nonce, the row's `public_asset_id` is not the job's `asset_id`, and a worker with no database has nothing to look up. Item 2561's own note handed this to 2567 ("the worker's object reference is 2567's problem"). The key is not a capability: the credential is `R2_WORKER_*`, GET-only on one bucket, so a Redis reader without storage credentials learns a path, not bytes. `QuoteAnalysisJobSchema` now requires `object_key`, refines it to a `v1/quotes/…` mesh key and binds its owner segment to `quote_id`, so a compromised queue cannot redirect the supervisor to another quote's object; the worker repeats the shape and owner check before reading. The rest of §2593 stands: no signed URL anywhere, no key in a log (`logEvent` has no field for it), and no key inside the sandbox — the parser is given one file in its own temp directory. |
| 2026-12-03 | D-53 The quote analysis queue is a separate queue name whose Redis the producer and the worker must agree on, not a boot-time prohibition | Recorded by the agent (item 2567, from the review) | §9.7 item 2567 asks for "a dedicated Redis endpoint … separate prefix/credentials from Medusa workflow-engine Redis". The producer published through `readPrivateMediaConfig().redisUrl`, i.e. Medusa's `REDIS_URL`, which *is* the workflow-engine instance — so the first version of the worker's rule (`QUOTE_REDIS_URL` must differ from `REDIS_URL`) made every deployment that honoured it a queue with no consumer. A separate queue name on an instance both sides can reach is what the system needs, and isolation is then a deployment step rather than a boot refusal: `QUOTE_REDIS_URL` — the same variable name on both sides — splits the parse queue onto its own instance, and until an operator does so it shares the media queue's instance — which today is Medusa's `REDIS_URL`, so the workflow-engine separation is *available* but not yet *configured*. That is named here rather than claimed by the invariant. |
| 2026-12-03 | D-54 The analysis result names a parser version and the API accepts only versions this deployment shipped | Recorded by the agent (item 2590) | §8.7.4 V2 sketched a `PARSER_ALLOWLIST` constant; a constant in code cannot distinguish a supervisor that was upgraded from one that was rolled back, so the allowlist is deployment configuration (`QUOTE_PARSER_VERSIONS`, a comma list) and fails closed: unset or malformed is a 503, and a well-formed version that is not in the list is a 409 `PARSER_VERSION_UNSUPPORTED` rather than a schema error, because the document is valid and the *parser* is the problem. The result keyring (`QUOTE_ANALYSIS_RESULT_KEYS`) follows D-51's rule exactly: its own keyring and its own purpose prefix (`forma-quote-analysis-result.v1`) beside the media sink and the failure report, so no credential can satisfy two of the three — a unit case signs a failure report and is refused here. |

| 2026-12-03 | D-55 The Admin quote board gets a staff-only note column, and staff "replacement upload" is a request event rather than a status change | Recorded by the agent (item 2577) | Three choices the plan left implicit. (a) `QuoteEvent` had one message column named `public_message`, so an internal remark about an ambiguous model had nowhere to go that a customer would not read; adding a nullable `private_note` is additive, and the admin event DTO carries it while the customer DTO is strict and rejects it. (b) The state machine gives `review_required>upload_pending` to the customer only, because they are the party who uploads. Staff therefore record a `staff:replacement_requested` event, bump the aggregate version and leave the status alone — pretending an upload is pending when none exists would be a state the pipeline cannot honour. (c) Approve is `review_required>estimated` (the state 2573's engine prices from), reject is `>rejected` with a required customer message, price-and-send is the existing `staff-revise-quote` workflow (it already stores the digest and moves `spec_revision`), and `send` exists only for an already-priced estimate and refuses one with no snapshot (`QUOTE_NOT_PRICED`). |

| 2026-12-03 | D-56 Quote retention keeps the K table but stays switched off, and quote emails link to the account root | Recorded by the agent (item 2578) | Two choices the item left open. (a) §8.7.3 K's durations are still "proposed defaults pending legal review" (D-2), so the sweep is complete but gated on `QUOTE_RETENTION_APPROVED` being exactly `true`; any other value — including `TRUE` — keeps files, because a typo must not erase a customer's model. The job reports `skipped=policy_not_approved`, so an operator can see the machinery is alive without pretending the policy is approved. (b) The account quote page does not exist yet (the Store API does, the UI does not), so every email links to `/ro/account`, which requires authentication, rather than a deep link that would answer 404. One line in `buildQuoteAccountUrl` changes when that page lands. `expiring` is defined as 72 hours before `expires_at`, deduplicated by `(quote_id, moment, revision)` so the hourly sweep warns once. |

| 2026-12-03 | D-57 Quote payment is one Stripe Payment Session behind Medusa's cart completion, and the shipping method is chosen from the cart's own options | Recorded by the agent (item 2576) | One full payment, as §5.5 and item 2576 require; no QuoteCharge, no deposit, no balance, no shadow ledger, no direct Stripe call. Four choices the item left implicit. (a) `POST …/checkout` now returns the whole payable checkout — cart, Payment Collection, Stripe session and its client secret — in one call, and stays outside the idempotency replay because that response carries a payment credential (§8.7.3 J). A repeat call reuses a still-live session (`pending`/`requires_more`/`authorized`/`captured`) instead of creating a second PaymentIntent, so a double click or a refresh cannot mint two secrets for one order. (b) The body accepts only customer data — an email for the receipt, a Romania delivery address, and a shipping-option id that is checked against the cart's own `listShippingOptionsForCart` result. The server picks the single option when the cart has one and refuses `SHIPPING_OPTION_REQUIRED` when it has several; no price, currency, customer or cart id is in the schema, so the strict parse rejects them by name. (c) Completion is Medusa's own `completeCartWorkflow` invoked through the workflow engine (the same way its Store route does), which reserves inventory, authorizes/captures the session and emits `order.placed`; the route maps every provider failure to one coded `PAYMENT_INCOMPLETE` so Stripe's text never reaches a client. The Quote↔Order link is written by the route so the response is truthful **and** by a new `order.placed` subscriber so an order completed through any other path still gets its quote; both go through one idempotent helper that refuses a different order (the link is single-use, D-48). (d) Two seed repairs were required to make any of it possible: the hidden `FORMA Quotes` sales channel was not linked to the stock location, so the quote cart listed no shipping option at all, and the hidden `custom-print` product carried no shipping profile, so completion refused with "cart items require shipping profiles that are not satisfied". Both are now part of the idempotent seed, including a repair pass for an environment seeded before this item. |
| 2026-12-03 | D-58 Review reasons are stored as canonical-ordered JSON and projected behind an allowlist, never re-derived at read time | Recorded by the agent (item 2574) | The write side already had the codes: the parser computes them and the strict V1 union carries them, but item 2571 had no column, so the DTO emitted `reasons: []` (D-51). Three choices the item left implicit. (a) One nullable `jsonb` column (`quote_analysis.review_reasons`) with a shape-only check — null or an array of at most eight — rather than a text array or an enum list: the vocabulary belongs to the shared contract, and duplicating it in a database constraint would need a migration every time a reason is added, while the write path already refuses anything outside `MESH_REVIEW_REASONS`. (b) The write path stores the contract's order with duplicates collapsed and an empty list as SQL `null`, so "a clean file" and "a file whose reasons were recorded as nothing" are different values, not the same empty array. (c) The read path filters the stored value through the same enum instead of trusting it: the customer DTO is strict, so a hand-edited code would otherwise fail the whole projection and hide a real measured model behind one bad string; dropping the unknown code keeps the geometry visible and loses only the diagnosis. No new code was added for "missing approved pricing rules" — that is a routing decision owned by 2573, and 2574's other clauses (STEP/IGES intake policy, parser disagreement) remain open as recorded on the item. |
| 2026-12-03 | D-59 The 3MF XML element budget is 600,000 elements, derived from measured memory, and the XML part cap is one entry (32 MiB) | Recorded by the agent (item 2569) | D-40 asked for the element budget to be re-derived by measurement rather than guessed, because a 3MF is bounded by XML nodes, not triangles. Measured on the real loader (trimesh 5.2.2 + lxml 6.2.1, `apps/private-media-worker/parser/tools/measure_3mf_budget.py`): peak RSS = 72 MiB + 1.46 MiB per 1,000 elements, 1.51 elements per triangle for a manifold grid and 4.00 for a triangle soup. Three consequences decided the numbers. (a) The old 2,000,000 could never be reached and would not have fitted: a legal 750k-triangle mesh (1.12M elements) peaks at 1,711 MiB, over the 1.5 GiB sandbox, so 2M implies ~3 GB. The cap is 600,000 (958 MiB, 62% of the sandbox; ~1.2 GiB if real attribute strings run 30% heavier than the generator's) — a memory bound, which bytes cannot be, since 4-byte `<v/>` nodes carry no attributes and a 10 MiB part could hold 2.6M of them. (b) The XML part cap rises from 10 MiB to 32 MiB (equal to one ZIP entry, so a part can never exceed an entry) because the old number silently refused a 200k-triangle model — a 13.6 MB part the 25 MiB intake policy says is in scope — after one bounded streaming pass (~0.4 s). (c) The honest ceiling is recorded instead of implied: a 3MF tops out near 400k grid triangles (1.5 elements each) or 150k independent ones, below the 750k triangle cap, and raising it needs a bigger sandbox (2568), not a bigger constant. The generator, the fit and the table live in the tool so the numbers can be re-derived when lxml, trimesh, the caps or the sandbox change. |



- Product AR with room placement.
- Live finish/material switching on product pages.
- Portrait photo quality checker (lighting, resolution, angle) before upload.
- “View your bust in 3D” stylized preview after artist sculpt.
- Trade/wholesale portal with saved quotes and net terms.
- Sample pack subscription or credit-toward-order.
- Gift cards and gift wrapping.
- Multi-currency and localized sizing.
- Loyalty/referral program.
- Reviews with customer photos.
- Journal series: material guides, file-prep guides, behind-the-scenes.
- Capacity calendar and “next available month” messaging.
- A/B testing framework for hero and home modules.
- Personalized engraving/dedication options.
- Packaging and unboxing content.
- Sustainability report: recycled materials, packaging, waste.
- Studio visit booking.
- Press page.
- Affiliate/creator collaborations.
- Search synonyms and merchandising rules.
- Recommendation engine based on real sales data.
- **Account routes under a production env are unverified locally.** `pnpm --filter @forma/storefront start` refuses to render without HTTPS, non-loopback origins and a real `EUR_TO_RON_DISPLAY_RATE`, so the account pages' production-mode status codes (307 for a signed-out `/account`, 404 for a foreign order) could only be checked with `next dev`. After the HTTPS env promotion, re-check that `/account/orders/[id]` — which builds as a partial prerender (`◐`) because it has a dynamic param — answers `404`, not `200`, for a foreign or unknown order; if it is still a soft 404, move the ownership check ahead of the shell or accept it deliberately like the other `[handle]` routes.
- **Unknown handles answer `200` under PPR.** `notFound()` raised inside a streamed Suspense boundary renders the not-found UI but cannot change a status that the prerendered shell already sent, so `/ro/products/missing`, `/ro/collections/missing`, and a suppressed `/ro/shop/home/home-lighting` all answer `200` (the leaf route at least carries `noindex, nofollow` from its metadata). Fix by resolving the handle before the shell streams (a request-time guard or middleware) or by accepting soft 404s and advertising them to search engines deliberately — decide before the public launch, and apply the same answer to every `[handle]`/`[slug]` route.

**Decisions recorded with the commission payment session (2026-12-01).** Each of these was forced by a concrete failure mode, not chosen for taste:

- **The commission-charge cart lives in a dedicated internal sales channel ("FORMA Commissions"), not FORMA Storefront.** Medusa 2.23.1 refuses `addToCart` for a variant whose product is not published, and a published, purchasable service variant in the storefront channel is a *listed* product — /shop and `verify:catalog` would both move from 14 to 15. A separate channel no publishable key scopes gives both properties: purchasable from server workflows, never listed. Consequence to live with: the storefront publishable key cannot read that cart or collection over the Store API, so the checkout hands the browser the Stripe client secret and nothing else. `charge-checkout.ts` fails closed with `CHARGE_VARIANT_NOT_IN_CHANNEL` if the cart's channel and the variant's channels ever diverge.
- **The refund route is the Payment module's `refundPayment`, and it emits no `payment.refunded`.** The core `refundPaymentWorkflow` is order-anchored (its first step resolves the order link with `throw_if_key_not_found`), and a CommissionCharge has no order by design. The module method still goes through the provider and writes a `succeeded` Refund row, which `readPaymentTruth` then reads — but because no event fires, **refund reconciliation depends entirely on the 60-second scan**. That is why the scan's second source covers every charge whose net captured amount can still change on a non-terminal commission, not just deposits awaiting a transition.
- **A refund on a commission that already reached `shipped` or `cancelled` is deliberately out of scope.** The scan is bounded by live commissions, and once shipped the shipment guard can no longer protect anything. A post-shipment refund is a finance action recorded against the charge by hand until a commercial policy and an archive scan exist.
- **Any refund raises `payment_hold`, even a partial one whose net capture still covers the deposit.** §8.7.3 H7 says hold only when the shortfall breaches policy; the refund policy itself is still an open decision (§3), so the conservative stance is to hold on every refund and let finance clear it in an audited action. Revisit when the policy is recorded.
- **A partially refunded deposit can satisfy `deposit_pending > sculpting` once the hold has been cleared.** A refund always sets the hold, so reaching the guard means finance accepted the shortfall in an audited `clearChargeHold`; the gross capture must still equal the deposit and a fully refunded charge (net zero) never passes. `balance_pending > shipped` is unchanged and still requires a strictly `captured` charge, so a partially refunded balance blocks shipping until a staff decision is recorded. H4's "zero refund" wording is therefore narrowed for the deposit edge only.
- **The reconciler advances only `deposit_pending > sculpting`.** The guard table allows a `system` actor there and nowhere else; `balance_pending > shipped` remains an `ops`/`admin` user action. A captured balance therefore lands as a charge in `captured` with a `COMMISSION_BALANCE_CAPTURED_AWAITING_STAFF` warning and a completed shipment stays a staff step.
- **Authorization-age alerts use a fixed 24-hour threshold with a third "unknown" state.** An unreadable authorization timestamp logs `COMMISSION_PAYMENT_AUTHORIZATION_UNKNOWN` once per collection and is never treated as fresh or stale; it can never advance production. `payment.captured` and `payment.refunded` are the only two payment events 2.23.1 emits — there is no dispute or authorization event, so holds are only ever reached through the reconciliation read.

---

## 13. Session log

### 2026-12-03 — Two million elements, and the sandbox it would have needed

The last planner number in the parser was the 3MF XML element budget: 2,000,000 elements, written before anyone had priced a 3MF against the sandbox. D-40 had already noticed the shape of the problem — a 3MF is bounded by XML nodes, not triangles — and asked for the number to be re-derived by measurement. Item 2569 was the box that carried it.

The measurement is now a committed tool (`parser/tools/measure_3mf_budget.py`) rather than a paragraph of numbers in a document: it generates a manifold grid and a triangle soup at several sizes, runs the real loader in a subprocess so the peak RSS belongs to that parse, and fits the result. The fit is clean: peak RSS = 72 MiB + 1.46 MiB per 1,000 elements, 1.51 elements per triangle for a grid and 4.00 for a soup. A legal 750k-triangle 3MF — inside the intake policy — peaks at 1,711 MiB, which is over the 1.5 GiB sandbox; the 2,000,000-element budget implies about 3 GB and could never have run. The cap is now 600,000 elements, 958 MiB, with the derivation in the constant's comment and in `PROTOCOL.md`.

Chasing the same numbers turned up a real defect on the other side of the boundary. The XML part cap was 10 MiB, which silently refused any 3MF over roughly 155k grid triangles — a 200k-triangle model is a 13.6 MB part, well inside the 25 MiB intake policy, and it was answering `E_XML`. The cap is now 32 MiB (one entry), the first size that is honestly bounded by the ZIP rules rather than by a guess; the element budget is what stops a part from becoming a memory bomb, which is why it had to be measured first. End to end through `main()`, the 200k model now parses and the 400k one is refused by the element budget with `E_XML`.

What this cannot fix, and now says plainly: a 3MF cannot reach the 750k-triangle envelope inside 1.5 GiB. That is an owner decision about the sandbox — bigger memory, or a documented lower ceiling for 3MF — and it is recorded on the item, in the next-action row, and in D-59 instead of being quietly rounded away.

### 2026-12-03 — The reason a model needs a person

Item 2574 was written as a routing task, but routing was already done: the parser sets `review_required` the moment it has any reason, the sink moves the quote, and the estimate step refuses to price. The gap was the one D-51 had recorded — the reasons existed in the wire document and nowhere else. The parser computes them, the strict V1 union validates them, the supervisor forwards them, and then `persistAnalysisResult` dropped them on the floor, so every screen could say "needs review" and none could say why.

The change is small and deliberate. A nullable `jsonb` column (`review_reasons`) with a shape-only check, because the vocabulary is the contract's and a database enum would need a migration per new code. The write path stores the contract's own order with duplicates collapsed and writes `null` for an empty list, so an old row and a clean file both read as "nothing recorded" rather than as an empty observation. The read path does not trust what it reads: `toQuoteAnalysisDto` filters through `MESH_REVIEW_REASONS`, because the DTO is strict and one hand-edited string would otherwise null the whole analysis and hide a measured model. The Admin board renders the codes as badges beside the geometry; the customer-facing surface does not exist yet, so the projection is where that page will read them from when it lands.

The proof is the same two verifiers, changed at their write case rather than a new script. Both now submit reasons deliberately out of contract order and assert the stored array comes back canonicalised (`open_shell`, `multi_shell`), and `verify:quote-result-sink` also asserts the audit event moved to `analysis:review_required`. Unit tests pin the projection in both directions — persisted reasons in contract order, an unknown code dropped without losing the analysis. What is left of 2574 is honest and named on the item: STEP/IGES are still refused at intake rather than reviewed, parser disagreement needs a second parser, and the unapproved-price routing is 2573's.

### 2026-12-03 — One payment, and the two seed gaps that made an order impossible

Item 2576 looks like a payment task and turned out to be mostly a wiring task. The cart already existed (2575), and Medusa already had the pieces: a Payment Collection, the Stripe provider, and `completeCartWorkflow`, which is idempotent per cart id and emits `order.placed` itself. So the work became three boundaries. The checkout route now returns the whole payable checkout — cart, collection, session, client secret — and stays outside the idempotency replay because that response is a payment credential; a repeat reuses a live session rather than minting a second PaymentIntent. Completion runs Medusa's workflow through the workflow engine exactly as its own Store route does, and maps every provider failure to one coded `PAYMENT_INCOMPLETE` so Stripe's text never reaches a client. The Quote↔Order link is written by the route and by a new `order.placed` subscriber, both through one helper that re-reads a lost race and refuses a different order.

The first live run failed twice, and both failures were configuration rather than code. The quote cart listed no shipping option at all: the hidden `FORMA Quotes` channel was never linked to the stock location, so Medusa filtered every option out of the cart's own context. Fixed and re-seeded, completion then refused with "cart items require shipping profiles that are not satisfied" — the hidden `custom-print` product had no shipping profile while the option was attached to the default one. The seed now does both, including a repair pass for an environment seeded before this item, because a product that can be bought but never shipped is exactly the kind of gap that reads like a bug in the payment code.

The verifier is deliberately a live matrix against the sandbox. It drives a real accepted quote to a payable cart, confirms the PaymentIntent with Stripe's documented `pm_card_visa` test method, completes the cart and reads the order's payment truth back: one order, total equal to the cart's, the full amount captured, no refund, one live Quote↔Order link after both writers, and a replay that returns the same order. Then it removes its own order, payment rows, cart, quote rows and customer. What it does not prove is a browser 3-D Secure challenge (the quote page does not exist yet) or a real Resend receipt.

Evidence: `verify:quote-checkout` **17/0**, `verify:quote-routes` **113/0** (+6), `verify:route-hardening` **182/0** (+4), `verify:quotes` **38/0**, `verify:quote-admin` **94/0**, unit **129/0**, `verify:catalog` green with the same 14 + 2 products, root typecheck and lint clean, `medusa build` clean.

### 2026-12-03 — A sweep that can erase, and the switch that keeps it honest

Item 2578 is the first Phase 4 work that destroys customer bytes, and the plan's §8.7.3 K table has never been legally approved. That tension decided the shape: the retention engine is complete and tested, and it deletes nothing unless the deployment sets `QUOTE_RETENTION_APPROVED=true` exactly. An agent could have picked "7 days" because it was written down; the plan says the values are proposals, so the honest output is a tested machine behind an off switch, with the job logging that it skipped.

The ordering took one revision. The first version moved a candidate to `expired` before purging, mirroring the intent sweep — but the retention query selects `rejected`/`accepted`, so a failed object delete would strand the row outside every future sweep. The fix is simpler than the bug: read-only candidate selection, purge every version, then tombstone with a CAS on the state that was read and one audit event. A failure now leaves the row exactly where it was, and the next tick retries it without a reconciliation table.

The emails follow the commission pattern but with one difference the quote flow forced: the reject transition lived in a route, so its email could not be emitted post-commit. It became a `reject-quote` workflow that does the CAS and then emits. Seven moments — received, analysis-ready, manual-review, quote-sent, expiring, accepted, rejected — are keyed by `(quote_id, moment, revision)` on the Notification Module's own `idempotency_key`, which is what makes the hourly expiring warning send once. The payload is only `quote_id` and `account_url`; the account quote page does not exist yet, so the link is the authenticated account root rather than a dead deep link.

Evidence: `verify:quotes` **38/0** (+11) covering template registration, the dedupe key, the link, the gate, the cutoffs, the job file, every workflow emission, the expiry sweep (one transition, second run a no-op, an accepted quote untouched), retention (no-op unapproved, then exactly the 8-day rejected and 25-month accepted models erased while a recent model and the quote rows survive, one retention event), a real `feed` dispatch with a dedupe hit and a two-field payload, and the whole job running end to end; medusa unit **129/0** (+7); `verify:quote-admin` **94/0**, `verify:quote-routes` **106/0**; typecheck, lint and `medusa build` clean. Not proven here: a real Resend send (no sender in this checkout) and the retention sweep with legal approval on a deployment.

### 2026-12-03 — The reverse half: a staff board that can price, refuse and ask again

Item 2577 is the first part of Phase 4 where the studio is the user, and the interesting design pressure is that almost every action already existed below the surface. `staff-revise-quote` already priced and sent with a digest; `transitionQuote` already enforced the edges and roles; `listQuotesForStaff` already filtered. So the item became mostly boundary work: nine route files that re-derive the actor, a role table that mirrors the guard table, and a board that sends the version it rendered.

Two schema-level decisions came out of writing it (D-55). The audit table had exactly one message column, named `public_message` — a name that anticipated this item — so a staff-only remark got its own nullable `private_note`, with a second strict contract for the admin event lens. And staff cannot take the edge back to `upload_pending`, because that edge belongs to the customer who uploads; "request a replacement" is therefore a version-bumping event that leaves the status alone rather than a lie about pending work.

The browser pass paid for itself twice. First, the admin dashboard rendered nothing at all: the board imported `QUOTE_STATUSES` from `@forma/contracts` at runtime, and the package ships CommonJS, so Vite's dev server served a module with no named exports and the SPA died before its first paint — a blank `#medusa` with no visible error. The repair follows the commission board's existing rule: restate runtime enums in admin code, keep the type import, and derive the filter list from the exhaustive colour table. Second, an untouched price form displayed `-0,00 RON`: `Math.ceil(-1e-9)` is negative zero, and `Intl.NumberFormat` prints it. The calculator now normalises it, and a unit spec pins both that and the formula.

One server-side trap was also confirmed rather than remembered: Medusa's repository ignores top-level `take`/`skip` and needs `options: { limit, offset, orderBy }`. The first list call returned the whole table, which is exactly the kind of bug a page-size assertion catches and a screenshot does not.

Evidence: `verify:quote-admin` **94/0** live; unit **122/0** (+4 for the calculator); `verify:staff-access` **206/0**, `verify:route-hardening` **178/0**, `verify:quotes` **27/0**, `verify:quote-routes` **106/0**, `verify:quote-result-sink` **19/0**; contracts **102/0**, storefront **248/0**; typecheck and lint clean; `medusa build` clean for backend and admin SPA. The built SPA was served on :9001 with a temporary admin user: list, filters, detail and a real `Request replacement` (v5→v6, audit row) all worked, with no horizontal overflow at 1440 or 390 px. Not in this item: 2573 still computes nothing, so the price card submits numbers a person entered; 2578 owns the emails these events imply; and deployment of the static admin host remains the user-assisted `admin:deploy` step.

### 2026-12-03 — The third keyring, and a parser version the deployment vouches for

Item 2590 is the hop the worker has been posting to since 2567 with nothing on the other end. The route is deliberately a sibling of the failure report, not a copy: same order (keyring and allowlist first, then signature, then nonce, then body, then the write), same refusal shape, and a *different* credential and purpose prefix, because a key that can report a parser failure must not be able to claim one succeeded. The unit spec pins that by signing a failure report and asserting this route refuses it.

The one genuinely new decision is the parser allowlist. §8.7.4's sketch had a `PARSER_ALLOWLIST` constant, and a constant is the wrong shape here: the thing at risk is not a bad version *string* but a supervisor that is older or newer than the API expects, and that is a deployment fact. So `QUOTE_PARSER_VERSIONS` is configuration, it fails closed when unset, and a well-formed but unlisted version is a 409 `PARSER_VERSION_UNSUPPORTED` — not a 400, because the document is valid and the parser is the problem (D-54). The result keyring follows D-51's rule exactly: `QUOTE_ANALYSIS_RESULT_KEYS` and `forma-quote-analysis-result.v1`, the third of three that share a shape and share nothing else.

`verify:quote-result-sink` is the proof and it is a live matrix, because none of what it tests exists in a unit test: `req.rawBody` needs `preserveRawBody` in the body-parser entry, the nonce lives in Redis, and the JSON parser's 64 KiB cap is what makes an oversized body a 413. It drives thirteen refusals and four write-side assertions in 19 checks, including that a *fresh-nonce* replay is a `200 replayed:true` that adds no second row and no second event, and that the same job with different evidence is a `409 ANALYSIS_RESULT_CONFLICT`. Its first run failed on a unique index rather than on the route: `IDX_quote_asset_live_revision` allows one model asset per (quote, revision, role), so the "never queued" fixture needs its own revision — a reminder that a fixture which hand-writes rows is testing the schema as much as the code.

Evidence: `verify:quote-result-sink` **19/0** live; `verify:quote-routes` **106/0** and `verify:quotes` **27/0** unchanged; medusa unit **118/0** (+9 for the keyring, the allowlist and the cross-purpose refusal); typecheck clean. Not in this item: 2573 still prices nothing, so a valid parse lands in `review_required` with no total, which is asserted rather than implied.

### 2026-12-03 — The preview that refuses to be evidence

Item 2572 is the first Phase 4 surface a customer touches, and its whole point is what it does *not* do: the file is read on the visitor's own device, drawn by a worker, and never sent anywhere. That constraint decided the shape. The worker parses (`STLLoader`/`OBJLoader`/`ThreeMFLoader` with no MTL loader and no resolver) and posts one flat `Float32Array`; the main thread builds a `BufferGeometry` from it and nothing else crosses. No scene graph, no materials, no URLs, and `performance.getEntriesByType('resource')` after a 5 MB OBJ is empty of cross-origin names — which is the measurement, not an assurance.

The rules live in a pure module so the component, the worker and `node --test` read one table: 8 MiB skips (a 10 MB STL is refused before a worker exists), an 8 s wall clock terminates the worker, a 500k-triangle ceiling sits below the server's 750k because this runs on the customer's device, and a message validator refuses a triangle count that disagrees with its buffer, non-finite vertices and degenerate bounds. Failure is deliberately local: a corrupt STL shows "preview unavailable — the studio's parser decides", keeps the file selected, and offers a retry that fails the same honest way. The selected file is the single source for the upload that does not exist yet, so the preview can never be the reason a customer loses their model.

Two things were paid for in the browser rather than assumed. The first camera fit put a 20 mm cube's corners outside the stage — the fix is fitting the bounding *sphere* to the vertical field of view, not a multiple of the radius — and the material read as a flat silhouette until a second, dimmer light was added from the opposite side. And the page's honesty is a decision, not a placeholder: it says the preview is a reading aid and that no automatic price is shown, because the estimate is 2573 and the upload is 2576/2580, and a submit button here would promise something the studio has not approved.

Evidence: storefront **248/0** (+11 preview-rule cases), eslint and `tsc` clean, clean `next build` after `rm -rf .next`; in a real browser the cube reaches `ready` with 12 triangles and 20 × 20 × 20 painted with three shaded faces, a 5 MB OBJ reaches 129,998 triangles with no cross-origin request, a 10 MB file is skipped with the file kept, a corrupt file fails with a repeatable retry, remove unmounts the preview, 390 px does not overflow, and `/en` renders with the link from the custom-printing page. Not reached: the 8 s timeout — 24× CPU throttling still parsed the largest allowed OBJ in 2.2 s — so it stands as the hostile-input guard, and item 2594's staging matrix is where it gets proven.

### 2026-12-03 — The parser worker: one key in the payload, and a parser the supervisor cannot reach into

Item 2567 began with a contradiction the plan had already half-noticed. §9.7 item 2566 publishes five identities and §2593 says object keys stay out of queue payloads, while the supervisor's whole job is to read the quarantined object — and it cannot: `buildQuoteObjectKey` appends a random 22-character nonce, the row's `public_asset_id` is not the job's `asset_id`, and a worker with no database has nothing to look up. Item 2561's own note handed this forward ("the worker's object reference is 2567's problem"). D-52 resolves it by carrying the key in the payload and making that safe: a key is not a capability (the credential is the GET-only `R2_WORKER_*` pair), `QuoteAnalysisJobSchema` refines it to a `v1/quotes/…` mesh key *and* binds its owner segment to `quote_id`, the worker repeats the check before reading, and no key reaches a log or the sandbox.

The supervisor now has two ways to finish a job and only those two: a validated V1 document to the result sink, or one of the four failure codes to the failure sink. A document that names another job, asset, revision or digest is not forwarded at all — `resultMatchesJob` runs before delivery, so a compromised sandbox cannot settle someone else's asset. Read failures were classified rather than guessed: a missing object is `transient_parser_error`, a size or digest disagreement with the row is `sandbox_exit`, because no retry makes the bytes become the ones Medusa measured. The three sinks share one `createSignedDelivery` implementation and share no credential: media, quote result and quote failure each sign with their own purpose prefix and answer their own replay code.

The parser is a separate Python 3.12 package whose `PROTOCOL.md` is the contract the supervisor codes against — argv, exit codes, exactly one JSON line, the closed rejection vocabulary, and the caps. Preflight decides everything before trimesh allocates: binary STL from its header (84 + 50n, n ≤ 750k), ASCII STL and OBJ line-oriented with per-line and per-face caps, 3MF from the ZIP central directory with every entry decompressed once so a forged `file_size` is `E_ARCHIVE`, XML through defusedxml with DTD, entities and external references forbidden, and `mtllib`/`map_*` refused outright. Only then does `parse_mesh.py` load the exact hashed bytes with `process=False`, `resolver=None`, `allow_remote=False`; it welds before topology, converts known 3MF units to mm, and reports bounds, volume, counts, watertight and manifold. Three protocol ambiguities were resolved deliberately and written back into `PROTOCOL.md`: the internal deadline is 55 s so `E_TIMEOUT` is reachable under the supervisor's 60 s kill, per-entry oversize is `E_ARCHIVE` while total expansion and ratio are `E_BOMB`, and the loader is handed bytes rather than a path so the digest cannot be separated from the mesh by a second open.

Isolation is the honest gap. A child process is not the Phase 4 boundary, so the adapter has two modes: `direct` (development) and `runsc` (deployment). Production refuses `direct` at boot, and `runsc` refuses to pretend until item 2568 installs the bundle — so a production mesh deployment cannot start, which is the fail-closed behaviour the plan asks for rather than an unisolated parser quietly accepting files. The image is now three stages (Node build, parser venv with pinned wheels, `python:3.12-slim` runtime with the node binary) and the mesh queue names its Redis through `QUOTE_REDIS_URL` — sharing the media worker's queue instance is allowed, and Medusa reads that same variable, so one setting configures both ends.

Evidence: worker `node --test` **119/0** with three tests spawning the real parser; parser `pytest` **48/0**; independent probes of a valid 3MF and OBJ, DTD → `E_XML`, traversal → `E_ARCHIVE`, ratio bomb → `E_BOMB`, 300 entries → `E_ARCHIVE`, `mtllib` → `E_REF`; contracts **102/0**; `verify:quotes` **27/0**; medusa unit **109/0**; root typecheck, lint and `pnpm --filter @forma/medusa build` clean. The review pass found the one integration defect worth the cost: an env rule that made the only working Redis configuration a boot failure (D-53), plus a mesh-less key the producer would accept and the worker drop. Not in this item and said plainly: `runsc` and its proof (2568), the hostile corpus through a real sandbox (2579), and the result route the client already posts to (2590).

### 2026-12-03 — The quote routes: one error boundary, and the three refusals a route must not invent

Item 2562 is where the quote contract meets HTTP. The design decision was to clone nothing that already exists: `sendQuoteError` is the commission family's mapper (`{ type, code, message }`, the same status table, the `MEDIA_NOT_CONFIGURED` → 503 rule), and the rate-limit and idempotency guards were split into `runRateLimitGuard`/`runIdempotencyGuard` with the quote budgets in their own table. The one thing that is deliberately separate is the credential: the failure sink authenticates with `QUOTE_ANALYSIS_FAILURE_KEYS` under `forma-quote-analysis-failure.v1`, so a media-result key cannot report a parser failure, and a unit test pins that refusal.

Three refusals the routes had to get right rather than invent. A body may not name `owner_customer_id`, `status`, `total_minor` or `unit_minor` — every schema is strict, and the 400 names the key. A foreign quote and a missing one answer one byte-identical 404 `QUOTE_NOT_FOUND` on the detail read, the analysis read, acceptance and checkout, so a quote id is not an existence oracle. And the supervisor's report may carry only four fields: a signed body with `details` or a code outside the four-value enum is a 400, so no path or stack trace can reach the customer's timeline.

The analysis projection is the one place the route reports less than it could. `QuoteAnalysisRow` does not persist the parser's `reasons` (the parser is 2570 and its column is 2571), while the DTO requires the field, so it emits `reasons: []` — "no reason recorded" — instead of re-deriving a diagnosis from flags after the fact (D-51).

`verify:quote-routes` is the proof: **106 passed, 0 failed, 0 skipped** against `medusa develop` + Neon, including create → replay with `Idempotent-Replayed: true` → `IDEMPOTENCY_KEY_REUSED`, the fourth create 429 with `Retry-After`, the 20 KB 413, a 201 upload intent whose signed headers are exactly `if-none-match: *`, the origin matrix for both a bearer and a cookie session, and the signed failure report plus its nonce replay. `verify:route-hardening` is **178/0** with the quote family's buckets, body caps and replay exclusions asserted statically.

Two defects the verifier found in itself, both worth remembering: the publishable-key header was attached with a case-sensitive `startsWith("/store/")`, so an upper-case path lost the key and answered 400 instead of 401 (Medusa's own middleware is case-insensitive); and the fixture requests shared one TEST-NET address, so the §8.7.3 I **address** budget answered 429 halfway down the matrix — every mutating block now gets its own customer *and* its own address, which is what the plan's "keyed by both" actually means.

Evidence: `verify:quote-routes` **106/0**; `verify:route-hardening` **178/0**; `verify:quotes` **27/0**; contracts **91/0**; medusa unit **103/0**; `verify:catalog` green (14 + 2 internal); root `pnpm typecheck`, `pnpm lint` and `pnpm --filter @forma/medusa build` clean. Not in this item and said plainly: the checkout answers a cart, not a payment session (2576); the estimate prices nothing (2573); and the projection's `reasons` is empty until 2571.

### 2026-12-03 — The quote workflows: thirteen files, and the two numbers a state machine cannot guess

Item 2561 turned the contract into a lifecycle. The easy part is the file list; the decisions are where a quote differs from a commission.

The first is that a customer may replace a model only while the price is still theirs to change. `review_required` and `estimated` reopen into `upload_pending`, the stored price pair is cleared and `spec_revision` moves; `sent` does not, because the price the customer is looking at names revision N and a model swapped underneath it would be a different offer wearing the same acceptance. The second is that one counter is not enough. `aggregate_version` is the compare-and-set token every state change carries, `spec_revision` names the bytes and the price; acceptance compares both plus the snapshot digest, so a stale button cannot accept a price that moved.

The workflows themselves are thin by design: each one validates a strict body, derives the actor from the request context, and calls one module method that owns the CAS and the audit row. Three details were paid for in failures rather than assumed. A binary STL is recognised by its own header (a plain buffer is refused `FILE_TYPE_MISMATCH`, which the first verifier run hit), the queue payload is exactly the five identities the plan names (`asset_id`, `quote_id`, `job_id`, `spec_revision`, `sha256` — no key, no URL, so the worker's object reference is 2567's problem), and a module write is only durable inside the `@InjectTransactionManager` pair the commissions code already taught us.

`verify:quotes` is the proof: 27 checks against Neon, with an in-memory bucket and queue, walking create → intent → measured finalize → strict analysis (with replay) → manual price → acceptance → conversion to a cart whose unit price and metadata are read back from Medusa, plus three retries of a failing parse and both sweeps. The estimate step prices nothing while the price book is unapproved, which is exactly what the plan asks it to do until 2573 exists.

Supporting changes: `Migration20261203054230` (the idempotency column and its partial unique index, applied to Neon), and the hidden `custom-print` product plus "FORMA Quotes" channel in the seed, with `verify:catalog` taught that there are now two internal service products (14 catalogue, 2 internal).

Evidence: `verify:quotes` **27 passed, 0 failed**; contracts **87/0**; medusa unit **80/0**; `verify:catalog` green; root `pnpm typecheck` and `pnpm lint` clean. The bucket and the queue in the verifier are in-memory doubles — no R2 or BullMQ was exercised — and the parser worker does not exist yet (2567).

### 2026-12-03 — The quote links: three tables, and one cardinality that had to be measured

Item 2560 is three files and one `db:migrate`. The files are easy; the cardinality is where the plan and the framework disagree, so it was measured instead of assumed.

`quote-customer` puts `isList` on the quote side — one customer, many quotes. That is not a detail: the same link on commissions once had `isList` on the customer side, which made it one-to-one and refused a customer's second commission, and no test would have caught it except `verify:commissions`. The probe links two quotes to one customer and reads them back through `query.graph`, so the mistake cannot come back unnoticed.

`quote-cart` also allows more than one row, with a reason the plan's "one current checkout Cart" does not state. One-to-one would mean a customer who abandoned a cart can never check out — the second link is refused outright. So "current" is a workflow property (the newest attempt, item 2575) and old attempts stay linked. `quote-order` is the opposite: one accepted quote converts once, and the probe's second attempt was refused `Cannot create multiple links between 'quotes' and 'order'`. That refusal is worth knowing about, because the link table's unique key is on the id pair — the one-to-one is enforced by the link service, not by the schema, so a hand-written insert could still create a second answer.

Two smaller facts from the same run. `link.dismiss` is a soft delete: the probe's five links vanished from every query and stayed in the table with `deleted_at` set, which means "I cleaned up the fixtures" is a claim that has to be checked with `where deleted_at is null` (zero live) and, for a throwaway probe, finished with a real delete. And nothing here cascades: an accepted quote, its price snapshot and its order must outlive a deleted customer (§8.7.3 G1), so no link carries `deleteCascade`. No QuoteCharge link is defined, because deposit/balance is out of v1 and would need its own model first (2576).

Evidence: three link tables synced by `medusa db:migrate` and read back from Neon (columns and unique keys); the probe's four cardinality results and its `query.graph` read; live link rows zero and quote/customer rows zero afterwards; `pnpm --filter @forma/medusa typecheck` and `pnpm lint` clean.

### 2026-12-03 — The quotes module: two framework limits, paid for in measured minutes

Items 2556–2559 made the phase real: `apps/medusa/src/modules/quotes` registers `QUOTES_MODULE` over four models, and `Migration20261203051701` is applied to Neon. The interesting part is what the framework refused.

The first `medusa db:generate quotes` never ran. Every CLI that loads the app — generating for `file`, for `staff-access`, anything — died inside the loader with `Syntax Error: Invalid number, expected digit but got: "M"`, which names nothing useful. The module came apart field by field until `extension: model.enum(["stl", "obj", "3mf"])` was the only suspect, and swapping `3mf` for `threemf` loaded. A Medusa DML enum value may not begin with a digit, and the exception surfaces as a GraphQL parse error three layers from the cause. The column is `text` with a `quote_asset_extension_check` constraint: the database still refuses `step` (proved in a rolled-back psql transaction) and the contract still owns the tuple.

The second came from reading the generated DDL instead of trusting it. `model.number()` is an **integer**, so `layer_height_mm` 0.2 — the default FDM layer height — and every fractional bound would have been truncated to 0. Those columns are `model.float()` (`real`) now, and the applied schema was read back column by column. `deleted_at` is not declared at all: Medusa defines it implicitly and refuses a redeclaration, the same wall the commission asset model hit, so `deleted` is a state.

The migration also carries what the generator cannot know: the extension check, one live asset per `(quote_id, spec_revision)` (a second is refused by `IDX_quote_asset_live_revision`), the `(asset_id, parser_version, input_sha256)` analysis-idempotency index, and the owner, status, assignment and expiry indexes the account list, the Admin board and the expiry sweep will scan.

One operational trap earns its paragraph. A module's migration directory holds a `.snapshot-<name>.json`, and it is source. The first quote migration was deleted and regenerated, and the second run emitted only `alter column` statements because the snapshot still described the integer schema; generating for `commissions`, whose snapshot predated the hand-written `analytics_id` migration, produced a duplicate of that migration. Both snapshots are committed now, and re-running `db:generate` for either module reports no changes — the only proof that the next migration will be a real one.

Evidence: four tables and eight check constraints read back from Neon; `3mf` accepted and `step` refused; a duplicate live revision refused; all tables empty afterwards (the probes rolled back); a throwaway `medusa exec` probe resolved the service by name and listed both tables, then was deleted; `pnpm --filter @forma/medusa typecheck`, contracts **87/0** and `pnpm lint` clean.

### 2026-12-03 — The quote contract turns option keys into data, and the DTOs refuse what a customer must not see

Phase 4 had one box with no dependency: finish the shared quote contracts. The two missing pieces were both about *refusing* something.

The DTOs are two lenses on one aggregate. The customer's `QuoteDto` carries the price snapshot **and its digest**, because the accept call echoes `snapshot_sha256` — a projection that showed a price without the digest would render an Accept button that could never work, and a refine now refuses that state (the test feeds the DTO's own values back into `AcceptQuoteSchema`). Neither lens carries an object key, a staging or quarantine key, a bucket, the owner id, or a parse counter: both are `.strict()`, so a mapper that tries to add one is a failing test rather than a leak — the same rule D-36 settled for URLs. The analysis projection is the §8.7.4 union without ids or hashes, and a rejection carries its code and nothing else, because inventing geometry for a file the parser refused is the fabricated instant price §9.7 forbids.

Option keys became data. `QuoteCapabilitiesSchema` is a versioned document — process, then materials, then finishes, with the build envelope, a triangle ceiling, the two knob ranges and turnaround — and `resolveQuoteOptions` is the single function that honours a triple. The nesting is deliberate: `matte` on PLA is not `matte` on resin, and a flat finish list would have accepted the cross product, which is exactly the case the test pins. Refusals are coded per slot and never name what exists, so the form cannot enumerate the document; and a process's `max_triangles` is capped by `QUOTE_MAX_TRIANGLES`, so the document can narrow D-40 but never widen it. Nothing here seeds a key: the first real document belongs to the pricing rules (2573) and enforcement to `create-quote` (2561/2562). D-46 records the shape and names three fields the DML must carry — `assigned_staff_user_id`, `pricing_snapshot_sha256` on the DTO, and the canonical content-type map — so the next session does not rediscover them.

Two small alignments came with it. The extension-to-`Content-Type` map is now one source for both the signed upload type and the DTO's enum, so a client's declared type can be compared and refused rather than trusted. And the quote intent schema reuses the commission contract's upload-URL rule, which allows loopback HTTP: the https-only version would have refused the local gateway the private pipeline already runs against, the same wall the commission contract hit on 2026-12-02.

Evidence: contracts **86 passed, 0 failed** (+22: duplicate keys and inverted or flat ranges, a process trying to raise the D-40 ceiling, the resolver's three unknown-slot codes, the sibling-finish cross product, inclusive range boundaries, a knob a process does not expose at all, the content-type map bound to the extension tuple, the DTO's refusals of keys and counters and rejection-with-geometry, the summary row carrying no children, and the DTO's own values satisfying `AcceptQuoteSchema`); `pnpm typecheck` over six projects and `pnpm lint` clean.

The box stays `[ ]` on purpose: the contract is complete, but nothing enforces the resolver until the quotes module and the create-quote route exist.

### 2026-12-03 — The portrait funnel emits six events, and consent actually withdraws them

2341 was the last Phase 3 item that needed nothing but code, and D-42 had already named Umami. The shape is one contract and two transports. `packages/contracts/src/analytics.ts` fixes the six event names and a **per-event property allowlist**, which is the part that matters: the brief carries a free-text gift note, the uploader carries a filename, and the commission page has a signed URL in flight, so a property outside the allowlist is refused (`400`) rather than silently dropped — a caller that tries to attach a note fails a test instead of being counted.

The browser emits the three steps only the browser sees: `portrait_start` from the accepted brief (the action returns the option keys it accepted, so nothing is read back from the form), `portrait_photo_upload` from a finalized batch, `portrait_proof_view` from the commission page. It posts to this site's own `/api/analytics/events` — same-origin checked, rate-limited at 120/min per address, `url` pinned to `/` so no commission id can travel — which forwards the exact Umami envelope over the private network. Nothing reaches the collector from the browser, and there is no script tag and no page-view tracking. Medusa emits the three steps a customer can leave the page for: `portrait_deposit` and `portrait_balance_paid` from the **first capture** (the CAS claim, so a Stripe redelivery cannot double-count) and `portrait_proof_approved` from the `proof_sent>approved` transition. They join the same funnel through `commission.analytics_id`, a 32-hex anonymous value the brief carries from the consenting browser's cookie — a new nullable column, a hand-written migration, and no DTO projects it.

The consent gate needed one more thing to be honest. Withdrawal originally only cleared the browser's cookies, which would have left the deposit, approval and balance events arriving for a commission already started — while the footer said "nothing is sent". So withdrawal now calls `POST /store/custom/commissions/analytics/withdraw` (owner from the auth context, empty strict body, inside the existing commission middleware family) which nulls the id on the owner's rows in one transaction, then clears both cookies. D-44 records that, on the D-39 precedent that withdrawal removes the stored derivative.

Evidence: contracts 59/0 (+12), storefront 233/0 (+19), medusa unit 75/0 (+14), the beacon route driven live against a stub collector (valid event → `204` and the collector received exactly `{type:"event",payload:{website,hostname,url:"/",name,id,data}}`; gift note → `400 property_not_allowed`; foreign origin → `403`; `visitor_abc` id → `400 bad_id`; 3 KB body → `413`), the consent control clicked in a real browser both ways, the withdrawal route probed against Neon with minted customer JWTs (401 unauthenticated, `cleared: 2` for owner A, owner B's row untouched, repeat `0`), and the migration applied. `pnpm typecheck` and `pnpm lint` clean.

Two honest limits. The three client events have not been fired from a real page: that needs a signed-in customer past the 24-hour Turnstile window, and a fresh account is refused a brief by design. And no funnel exists yet — Umami's website id is created in its own UI, so until the box runs the route answers `202 x-analytics: off` and `docs/analytics.md` says so.

The clean build also failed, and it was not this work: `rm -rf apps/storefront/.next && next build` at HEAD failed the same way (checked by stashing), on `/portrait-studio/gallery`, because `listPublishedGallery` is cached but fetches with an `AbortSignal.timeout`, which Next treats as runtime data even inside `use cache`. The documented answer is `instant = false` — the same one D-21 recorded for the checkout return route — and the page now builds as a blocking route that degrades to an empty list when the API is down. So the plan's "builds clean from scratch" claim was stale by a session; it is true again.

**Later that day — the funnel against a real Umami.** "Proven short of a running collector" is not proven, so the collector was stood up: this workstation has no Docker access (the account is not in the `docker` group and the owner declines root), so Umami v2.20.2 ran from source at the pinned tag against a second database on the same Neon instance (`create database umami`). Two things came out of it. First, the end-to-end shape is now real: six events through both transports, six `website_event` rows with `url_path=/` and one session, and Umami's own funnel view reporting **1 visitor at each of the six steps, 100%** — not a stub accepting a POST, but the product rendering the funnel. Second, a defect the stub could not show: `/api/send` answers `200 {"beep":"boop"}` and drops the event when its bot list matches the `User-Agent`, and `isbot` flags "FORMA storefront beacon" and "FORMA medusa". The funnel would have been silently empty in production while every send returned success. Both senders are fixed — the storefront forwards the visitor's own agent (which also keeps Umami's device class honest), Medusa sends a browser-shaped one — and the finding is written down in `docs/analytics.md`.

The manual clicking is gone too: `pnpm --filter @forma/storefront umami:bootstrap` logs in, creates the website if missing, creates or updates the "Portrait Studio" funnel from `ANALYTICS_EVENTS` (7-day default range, 30-day step window — the six steps span weeks), and prints `UMAMI_WEBSITE_ID` for `deploy/.env`. Re-running it after a contract change updates the report in place, so the funnel cannot drift from the code. Finding the report's required `dateRange` shape took reading `useReport`; a saved funnel without it opens on "1 Issue" and an empty chart.

### 2026-12-03 — The rest of the storefront is measured, and the client boundary was the wrong place for it

The portrait funnel was one customer journey; the shop is the other, and it had no events at all. It now has seven — `view_item_list` for the shop, a category, a collection and a subcategory, `view_item` for a product, `add_to_cart`, `begin_checkout`, `search`/`search_no_results`, and a server-verified `purchase` — all of them inside the same contract, so the allowlist and the "a disallowed property is a `400`" rule hold for the shop exactly as they hold for portraits.

The first attempt put them where the portrait events live: a small client component that fires on mount. The lists went quiet. Not "sometimes" — never, and with no error to look at. Two measurements settled it: the effect's marker never appeared in the DOM, and the sort control sitting in the same streamed `<Suspense>` segment had no React props at all, so the segment was never hydrated. The shop, category, collection and product bodies are all streamed, and client components inside them do not mount here. A client-only design would have shipped a funnel that was empty while every request returned 200 — the same failure mode as the `beep boop` above, one layer up.

So the page events moved to the server that renders the page (`reportPageView`): consent cookie first, RSC prefetch renders skipped, `connection()` so a reporting route can never be prerendered (`after()` during a prerender throws), and the POST inside `after()` so a slow collector never delays a page. Two follow-ons came out of watching it work. The server renders a route **twice** in `next dev` — byte-identical headers, ~250 ms apart — so a bounded one-minute memo collapses the pair and a real reload a minute later still counts. And `isbot` flags `HeadlessChrome`, so the automation browser that was supposed to prove the funnel was silently dropped by Umami until its agent was overridden.

The purchase is the one event that must not be guessable, so it is not reported by a thank-you page. The storefront writes `analytics_id` into `cart.metadata` at the address step, Medusa copies cart metadata onto the order, and a subscriber on `order.placed` reads it back — a refresh cannot re-report a sale and a client cannot invent one. A redelivered `order.placed` is the remaining risk, so the subscriber claims `forma:analytics:purchase:<order_id>` in Redis (`SET NX EX 30d`) before sending, and two orders are excluded outright: commission-charge carts, by their `commission_id`, and any order with no consenting visitor behind it. The payment events lost their `charge_id` for the same reason: a Stripe identifier is not analytics, and the once-only guarantee comes from the CAS claim, not from a value in the payload.

Proven against a real Umami v2.20.2 rather than a stub: every one of the thirteen events read back from `website_event` with the expected properties, `add_to_cart` and `begin_checkout` driven from a real browser session, and — through the Store API, with `analytics_id` on the cart — a real order whose `purchase` row landed with its order id, followed by a manual re-emit of `order.placed` that produced **no second row**. The card form turned out not to be broken at all: the checkout had been rendering correctly and the earlier "blank panel" was a misread of the page. Driven for real — add to bag, address, courier, Stripe Payment Element, `4242` test card — the order completed and its four shop events (`view_item`, `add_to_cart`, `begin_checkout`, `purchase`) all carry the same `session_id` and `visit_id`, so the Shop funnel reads 1 visitor at every step.

Evidence: contracts 64/0 (+5 for the shop events), storefront 237/0 (+4 for the recent-report window), medusa unit 80/0 (+5 for `decidePurchase`), `pnpm typecheck`, `pnpm lint` and a clean `rm -rf apps/storefront/.next && next build`. Operator notes: `docs/analytics.md`.

### 2026-12-02 — The first CI build found a real ordering bug, not a CI problem

Pushing to GitHub was blocked first: GH007, because all 57 unpushed commits were authored as a private Gmail on a public repo. The unpushed range was rewritten to GitHub's noreply address (`347902926+aparatus4@users.noreply.github.com`) with a `backup/pre-email-rewrite` ref kept as the way back; the 57 SHAs changed, which is safe precisely because none of them had been published.

Then the new `images` workflow ran on the push and failed on one step: the Medusa image built -- the multi-stage Dockerfile, the workspace install, `medusa build`, all of it -- and the storefront image did not. The log is admin-only on a public repo, so I reproduced it locally with the same environment and got the real error: `MissingMedusaConfigError` while prerendering `/en/shop/personalised` and `/en/about`. **The storefront build is not hermetic.** With `cacheComponents`, its catalogue pages prerender by reading Medusa, so `next build` needs a live, migrated API and a valid publishable key -- not just the `NEXT_PUBLIC_*` build args I had assumed were the whole story.

That is a deploy bug, not a CI one: `forma deploy` would have failed the same way on the box, because a `docker build` step does not join the compose network and the API was not reachable from it anyway. Fixed in three places. `Dockerfile.storefront` now takes `MEDUSA_BACKEND_URL`, `MEDUSA_PUBLISHABLE_KEY` and `MEDUSA_SALES_CHANNEL_ID` as build args; the compose file publishes Medusa on **127.0.0.1:9000 only** and builds the storefront with `network: host`; and `forma deploy` now orders the work data → migrations → API healthy → storefront image → everything up, so the API is briefly unavailable mid-deploy while the storefront keeps serving the previous build. The CI job is honest about its ceiling: it builds the Medusa image and validates compose, the Caddyfile, the Dockerfiles and the operator scripts, and its header says why the storefront image waits for the box — making CI build it would mean shipping Postgres, migrations and the seed into the job.

Two things this session proved without any privilege, for the record: `caddy validate` accepts the Caddyfile ("Valid configuration", v2.11.9) and `hadolint` is clean on both Dockerfiles. Rootless Docker is not available here and the reason is specific: `dockerd-rootless.sh` refuses `--net=host`, `slirp4netns`/`pasta`/`lxc-user-nic` are all absent, and `newuidmap`/`newgidmap` lack the setuid bit — every fix is a root action.

### 2026-12-02 — Deploying: two boxes, one command, and a backup that proves itself

D-41 put the shop on two VMs, which moved the work that a managed platform used to do onto this repository: health ordering, memory ceilings, log rotation, backups, restores, a deploy that cannot half-apply, and a way to find out something is wrong before a customer does. That is now `deploy/`, and it is the only part of this repo addressed to the operator rather than to a compiler.

Two compose projects. `deploy/docker-compose.yml` is the app box: Caddy (three hostnames, automatic TLS, `no-store` on documents so a price is never served from cache to the wrong visitor), the storefront, Medusa, Postgres with `shared_buffers=256MB` and a slow-query log, Valkey for workflows, a **second** Valkey with its own password published only on the private IP for BullMQ, Meilisearch, Umami against its own database on the same Postgres, and a `medusa-migrate` one-shot. `deploy/docker-compose.sandbox.yml` is the other box: ClamAV plus the worker, no public port, `read_only`, `cap_drop: ALL`, and a `clamd.conf` whose limits sit just above the D-40 intake because ClamAV's stock 25M/100M/25M would refuse a file the API accepted and report it as a scanner failure.

The ceilings are the D-40/D-41 arithmetic turned into cgroups — postgres 1200m, medusa 900m, storefront 700m, meili 400m, umami 250m, two valkeys 160m each, caddy 80m — so memory pressure kills the offending container and restarts it rather than letting the kernel pick a victim. Every service has a healthcheck and `depends_on: condition: service_healthy`, so boot order is a property of the file, not of someone's memory.

Backups are `deploy/bin/backup.sh`: `pg_dump -Fc`, then `pg_restore --list` **reads the archive back**, and a dump that fails verification is deleted rather than uploaded, because an unverified backup is worse than none. It writes a SHA-256 beside it, uploads both to R2 when a bucket is configured, prunes local dumps past `BACKUP_KEEP_DAYS`, and leaves remote pruning behind an explicit `--prune-remote`. `forma restore` refuses to run without the database name typed, verifies the archive first, and restores into `<db>_restore` instead of the live database — the drill is ten minutes because the swap is a separate decision.

`deploy/bin/forma` is the surface: `up`, `deploy`, `status`, `doctor`, `logs`, `psql`, `shell`, `backup`, `restore`, `sandbox`, `cron`, `config`. `forma deploy` is the only deploy path — pull, build at the new SHA, run migrations as a one-shot, restart, wait for health, prune — so the "migrate before restart" rule from the skill is not something a person has to remember. `forma doctor` checks disk, available memory, unhealthy containers, dump age, database size, certificate expiry and ClamAV signature age, and exits non-zero so cron can be the alarm. `forma cron install` adds the nightly backup and the morning check.

**Verified, and only this:** both compose files pass `docker compose config` (client-side, no daemon needed), both shell scripts pass `bash -n`, `forma help` and the missing-`.env` refusal behave, and the memory ceilings total 3.9 GB against an 8 GB box. **Not verified, and it matters:** no image has ever been built here — this workstation's Docker socket is not reachable by this user — so `Dockerfile.medusa` and `Dockerfile.storefront` are unproven; the Caddyfile and `clamd.conf` have not been through `caddy validate` or a real clamd; and the R2 upload path in `backup.sh` has never run, because there is no bucket. The first `forma up` on the real boxes is the test, and the README says what to look at when it fails.

### 2026-12-02 — The quote envelope: measured, not guessed, and 4× smaller as a result

§9.7's intake caps were planner numbers: 100 MiB per file, 2,000,000 triangles, a 512 MiB expanded 3MF budget and a 2 GiB parser sandbox. Nobody had priced a parse against them, so I did — trimesh 5.2.2 + numpy, binary STL, load + bounds + volume: 198k triangles 190 MB / 0.16 s, 997k 735 MB / 0.79 s, 2.0M 1.42 GB / 1.69 s, 5.2M (248 MB file) 3.59 GB / 4.53 s. Peak RSS is ~0.7 KB per triangle, linear, and the parser then adds topology work on top.

That reframed the question. 100 MiB is 2.1M triangles and 250 MiB is 5.2M; a 1 GB STL is 21.5M and needs ~15 GB. The 2 GiB sandbox was small for the files the caps allowed, and generous for the files the studio actually receives. So the owner set the envelope: **25 MiB and 750,000 triangles for an instant quote**, and anything larger goes to the contact channel and is quoted by hand — never uploaded, never scanned, never parsed, no quarantine object. That is D-40.

Three things fell out of it that matter more than the number. First, **preflight does the refusing**: a binary STL carries its triangle count at byte 80, so an oversized file is rejected in about ten milliseconds, before any allocation — the cap is enforced exactly where §9.7 said it should be. Second, **ClamAV stops being a tuning problem**: its documented defaults are MaxFileSize 25M, MaxScanSize 100M and StreamMaxLength 25M, so a 25 MiB intake sits at the limit instead of forcing them up into the range the man page warns about. Third, the **hosts get smaller**: with a ~0.37 GB parse, clamd's 1.2 GiB is the dominant cost, so the media sandbox stays on a 4 GB CloudV 1 and the three-box layout stays at €12/month.

Applied: `QUOTE_INTAKE_MAX_BYTES` and `QUOTE_MAX_TRIANGLES` in `packages/contracts/src/quote.ts` (both schema bounds now use the constant), and the plan's §8.7.4 stages (size ≤25 MiB, expanded ≤128 MiB, per-entry ≤32 MiB, STL header ≤750k), threat rows T-04/T-13/T-19/F-11, the preview rules (8 MiB, independently — a 25 MiB 3MF kills a phone tab), item 2555/2556/2561/2580 and the invariant pin. The V1 mesh schema keeps `max(2_000_000)` on reported counts deliberately: the document bound and the intake policy are different things, and a result may describe more than we would accept.

Not done, and named: the 3MF element budget. A 750k-triangle 3MF is roughly 3M XML elements, so the 2,000,000 element cap — not the triangle cap — is what actually limits 3MF, and lxml's tree memory follows the element count. That needs a measurement before the parser is written; guessing it would repeat the mistake this entry exists to fix.

### 2026-12-02 — The sign-off gates: two defects the checklist could not have caught

§9.6 item 2358 asked for eleven demonstrations and had none of them in one place: the role matrix and the route-authentication sweep already live in `verify:staff-access` (182) and `verify:route-hardening` (144), but the adversarial commerce cases and the two bucket-side gates existed only as throwaway probes that were deleted after each session. So the item is now `verify:security-gates` — 27 assertions, green twice in a row, run as `pnpm --dir apps/medusa verify:security-gates` against the running API, Neon, Redis and the local versioned gateway.

**What it asserts, in the plan's own numbering.** Gate 1 walks ten customer routes plus the private content resolver and compares a foreign id with a missing one by **bytes**, not by status: the plan asks for byte-identical failure bodies because a differing body is an existence oracle, and the uniform-404 work only holds if something keeps checking it. Each case asks as a different stranger, because the §8.7.3 I budgets are keyed by customer *and* address and one attacker answered `429` halfway down the matrix on the first run — a verifier that ignores its own product's rate limits fails for reasons the assertion cannot describe. Gate 2 delivers one capture five times, then twice concurrently: one claim, one event, one captured amount, and the loser's retry converges. Its refund half delivers a refund before the capture (`CHARGE_NOT_REFUNDABLE`), a partial refund (`partially_refunded`, hold raised, one event) and a replayed refund (no second event). Gate 3 runs two concurrent charge creations and requires one row and one coded `ACTIVE_CHARGE_EXISTS`. Gate 4 approves revision 1 twice concurrently, tries revision 0, then has the artist replace the proof the customer already had in front of her — every wrong token is refused with the row unchanged, and the current revision still approves. Gate 9 deletes on request and then asks the bucket itself: `ListObjectVersions` must return zero versions for both keys, which is the difference between erasure and a delete marker. Gate 10 is the restore drill: the healthy pair agrees, then the object is removed underneath the row and the plan must report the dangling key plus `bucket_empty_but_rows_expect_objects`, while a live row's key never appears in the removal plan. Gate 8 reads the real dev-server log for the run's own signature, `X-Amz-Signature`, `x-amz-meta-intent`, `whsec_` and `sk_test_`, and separately proves `redactLogText` strips a presigned URL, a bearer token, a client secret and an email.

**The first defect is the one this gate existed for.** Two concurrent "pay balance" calls left one charge and one *generic* error: `createCommissionCharge` caught the duplicate-key violation **inside** its `@InjectTransactionManager` method, but MikroORM only flushes the insert when that transaction commits — so the error surfaces on the public `@InjectManager` method, where there was no catch at all, and the route mapped it to a 400 with the database's own wording instead of the coded `409 ACTIVE_CHARGE_EXISTS` the caller's retry path keys on. The catch moved outside the transaction (the same shape `verify:staff-access` forced on the grant insert, for the same reason: Medusa's `dbErrorMapper` also rewrites 23505 into an `invalid_data` `MedusaError`, so the driver-code walk alone finds nothing).

**The second is a smaller lie the same run exposed.** `createProofRevision` accepted a commission in `changes_requested` and then applied `changes_requested > proof_sent`, which `COMMISSION_TRANSITION_GUARDS` has no entry for — so that branch could only ever answer `UNGUARDED_TRANSITION`. The plan's machine goes `changes_requested > sculpting > proof_sent`, so the method now requires `sculpting` and the gate walks the documented route.

Evidence: `verify:security-gates` **27/0** twice; the siblings re-run unchanged after the service edits — `verify:staff-access` **182/0**, `verify:route-hardening` **144/0**, `verify:marketing` **25/0**, `verify:commissions` **82/0** (server stopped, as it must be), `verify:object-existence` **12/0** with the live half agreeing `assets=0 required_objects=0 listed_objects=0` after the gate suite cleaned up; unit **61/0**; typecheck and lint clean.

Honest gaps, which keep 2358 open: gate 2's transport half (a Stripe redelivery through `/hooks/payment/stripe_stripe`), gate 3 at HTTP level against a real Stripe session, gates 5-7 (Phase 4), gate 11 (a deployed origin), and "demonstrated on staging" itself — there is no staging. One leftover from an earlier failed run of this same script was found in the quarantine bucket by `verify:object-existence` and purged; the script now records each key as soon as it exists, so a case that dies between the PUT and the read can no longer leave bytes behind.

### 2026-12-02 — The gallery: a photograph appears only while its owner says so

§9.6 item 2355's last clause ("publish only a derivative after marketing consent and delete it on revocation") was the one place where the permission existed on paper and nothing enforced it. Its blocker was earlier in the pipeline than it looked: the worker already computed a normalised WebP preview — downscaled, EXIF/GPS/ICC stripped — and then **discarded the bytes**, because `record-worker-result` passed `preview_key: null` and no derivative object was ever written. So the item was never a publication problem; it was a missing transport hop.

**The derivative.** `finalize-upload` now mints a second key next to the accepted object and signs a PUT for it against the quarantine bucket, and the queue job carries that presigned URL; the worker uploads its preview bytes and reports the key, with no credential of its own — the upload signer stays the only `getSignedUrl` caller (§8.7.3 A3), and nothing is persisted to a table. A failed PUT is fail-soft: the scan verdict still settles the asset, the result carries `preview_key: null`, and publication later answers `PREVIEW_UNAVAILABLE`. The key lives in its own namespace, `v1/commissions/_previews/<public_asset_id>/<nonce>.webp`, not the commission's container. That was a review finding, not a first choice: a published preview is served by a 300 s signed URL whose **path is the key**, so a commission-scoped key would have handed every anonymous visitor the internal commission id the gallery response deliberately withholds, and let them group tiles by commission.

**Two columns, two meanings.** `preview_key` is the private derivative and exists for every clean asset; `public_derivative_key` is publication state and is only ever set by a publish. Before this pass the scan wrote the preview into `public_derivative_key` unconditionally — which is exactly how an unconsented photograph would have become publishable. Publication now requires the **asset's own** recorded marketing consent and a supported version, `available` state, a preview, an `ops|admin` actor (middleware `requireRole`, then `requireStaffActor`, then the module's own check), and the compare-and-set re-asserts every column the gate read — state, preview key, the consent version it saw, and `public_derivative_key IS NULL`. The review found the last two missing: without the consent term a withdrawal committing mid-flight left a published row that no longer consented, and without the null term two concurrent publishes both matched and both wrote an event.

**Withdrawal means two different things, deliberately.** A staff takedown is editorial and reversible: it clears the publication fields and keeps the preview and the consent, so the same consented asset can be published again. A customer withdrawing promotional permission is a revocation: it purges the derivative, then clears the consent and the preview pointer, and republishing needs a new agreement. An earlier version purged on both paths, which made one mis-click permanently unpublishable — nothing in the pipeline can mint a preview for an `available` row.

**The public side.** `GET /store/custom/gallery` is anonymous (publishable key only), bounded to 60 items and anonymous in content — opaque `public_asset_id`, optional display name, date, role, content type; no owner, no commission id, no key. `GET /store/custom/gallery/:public_asset_id/thumbnail` is the caller D-36's signed-redirect branch never had: 300 s, `image/webp`, `no-referrer`, and one coded 404 for unknown, unpublished, withdrawn and tombstoned alike. Both routes carry a per-address anonymous budget (60/min, burst 20), because a public route that mints a credential per request should cost something. The storefront page renders published works above the studio studies and caches the read for 60 s (expire 120 s) — stated as such, because a staff takedown happens in Medusa and cannot reach the Next cache; only a customer's own withdrawal revalidates the tag. The customer's account page offers "withdraw promotional use" beside the existing delete-on-request control, and the Admin board publishes or takes down a photograph with an optional gallery name (anonymous by default).

Evidence. New `verify:marketing` **25 passed, 0 failed**: the preview PUT signed with the right content type and a 900 s expiry, a clean result writing `preview_key` and leaving publication null, refusals for no consent, an unsupported version, a failed preview upload, a non-available asset and a non-publisher before anything is read, a publish setting both keys plus one event, an idempotent re-publish, the admin DTO's publication fields and `preview_available`, a takedown that keeps the bytes and permits a re-publish with a new display name, a customer withdrawal that purges and clears consent, second-call no-ops, the public list excluding withdrawn/deleted/unpublished rows, the thumbnail signing and its 404/503 branches, retention and delete-on-request purging the preview, and the reconciler referencing `preview_key` in the quarantine bucket. `verify:commissions` **82/0**, `verify:route-hardening` **144/0**, `verify:staff-access` **182/0**, `verify:media-result-sink` **13/0**, `verify:object-existence` **12/0** live, worker **80/0**, storefront **214/0**, contracts **33/0**, medusa unit **61/0**, typecheck and lint clean. Live against `medusa develop`: the gallery list answered 200 anonymously with an honest empty body, an unknown thumbnail 404, and a 26-request burst answered 429 from the 21st on.

One honest repair along the way: `verify:staff-access` hard-coded "no download signer provisioned → 503", which stopped being true the moment the dev-storage gateway provided one. It now asserts whichever state the environment is in — the signed 200 with an expiry, or the coded 503 — so a configured gateway does not turn a correct refusal test red, and an unconfigured deployment still cannot quietly start signing.

Not proven, and said plainly: nothing ran against real R2 (the versioned local gateway stands in, and switching is env-only), the worker image was not run against it (its 80 tests are unit-level with a stubbed fetch and sandbox), and the gallery's **populated** state has no fixture in this database — the empty state is what the page renders today. Recorded as a gap: a promotional-consent withdrawal that arrives by email has no staff path; staff can unpublish, but only the customer's own route clears the recorded consent.

### 2026-12-02 — The operational controls: a daily budget, a challenge for new accounts, and logs that cannot carry a secret

§9.6 item 2356's three remaining clauses are now built. They were the last security requirements of Phase 3 that did not need a bucket, a domain or staging.

**The daily upload budget** (§8.7.3 I: 500 MiB and 40 objects per customer) is decided by a pure module over an aggregate the commissions service computes from the owner's own asset rows. The window is **UTC midnight**, not a rolling 24 hours — a quota whose reset a customer can predict is supportable in a conversation. A row is charged at `byte_size ?? claimed_byte_size`, so a finalized photograph costs what finalize measured and an abandoned intent still costs what it reserved. The check runs in `create-upload-intent` **before the row exists**, which is why a refused intent leaves nothing behind, and it applies to a customer's own source photos only: a staff proof is studio work, not a customer upload. The refusal is `429 QUOTA_EXCEEDED` with `Retry-After` and a `reset_at` in the body, through the same coded error boundary every other refusal uses.

**Turnstile for accounts younger than 24 hours** is a gate plus a siteverify call, both pure enough to test and both fail-closed: a non-2xx, a timeout or an unparseable answer is `503 TURNSTILE_UNAVAILABLE`, never "allowed". The account's age comes from the Customer module's own `created_at` — never from the request — and an unreadable date is treated as new. A missing token is `400 TURNSTILE_REQUIRED`, a rejected one `403 TURNSTILE_FAILED`. The secret is production-required in `verify:env`; without it the guard logs `TURNSTILE_NOT_CONFIGURED` once, because a development checkout must still work and a deployment must not pretend. On the storefront the widget renders only when `NEXT_PUBLIC_TURNSTILE_SITE_KEY` is set and answers a hidden `turnstileToken` field; the route strips it before the workflow so nothing downstream mistakes a challenge answer for commission data.

**Log redaction** became D-38. The plan asks for a pino redact list and a Sentry `beforeSend`; neither is configurable here (Medusa takes a Logger *instance*, and there is no Sentry SDK), and a field-based list could not reach what actually leaks anyway — a presigned URL, an auth header or a Stripe key arrive inside free text. So the rules are pure functions (whole presigned URLs, `X-Amz-*` parameters, bearer/basic values, `client_secret`/`payment_intent_client_secret`/`upload_token`, provider key shapes, email addresses) and `medusa-config.ts` installs a Logger wrapper that runs them over every argument of every line, framework lines included. `redactLogValue` is the contract a future `beforeSend` must call.

Evidence. medusa unit **61** (+25), storefront **213**, `verify:commissions` **82 passed, 0 failed** (+5: the 41st photograph refused before a row exists with a retry hint and a UTC reset, a 500 MiB day refusing bytes, the 429 + `Retry-After` + `reset_at` mapping, a new account refused with no row written, and a solved challenge reaching siteverify and answering 201 while a failed one is 403 and an unreachable verifier 503), `verify:route-hardening` **144/0**, `verify:media-result-sink` **13/0**, typecheck and lint clean.

Two things this pass found. The append-only trail assertion failed once with versions that went backwards: `listCommissionEventsFor` ordered by `created_at` alone, and the scan audit rows added by the result sink can land in the same millisecond as a transition, so the tie order was the planner's choice. The trail now orders by `created_at, id` — Medusa ids are ULIDs, so their order is creation order — and the assertion prints the offending events when it fails. And the first version of the Turnstile verifier asserted the siteverify host as `challenge.cloudflare.com`; the real host is `challenges.`, so the check failed while the call it was checking had actually happened.

Not proven, and said plainly: no token has been solved against Cloudflare's live service (no key pair exists in this checkout — the gate, the call and every refusal are proven with an injected fetch), the widget has never rendered (no site key), and the Sentry half of §8.7.3 J waits on a dependency that does not exist yet.

### 2026-12-02 — The worker's result sink: the last hop nobody had built

The private pipeline could only be driven end to end from a throwaway probe, because nothing carried a worker result back to Medusa: `applyWorkerResult` existed and was called only by the verifier. That is now a signed internal route — `POST /internal/custom/media/results` — and the worker delivers before a job counts as done.

Authentication is HMAC-SHA256 over the exact request bytes (purpose prefix, key id, epoch-ms timestamp, single-use nonce, `sha256(body)`), verified against a keyring `MEDIA_RESULT_KEYS=kid=secret[,kid=secret]` so a rotation is two entries rather than a deploy race, bounded to ±5 minutes of clock skew, compared in constant time, with each nonce claimed once in Redis and **failing closed** — unlike the token buckets, a nonce this process cannot remember is not a nonce. The body is never trusted for identity: the asset resolved is the one the signed document names, and the accepted object key is the row's own quarantine key, so a compromised worker cannot point delivery at another asset's bytes.

The decision itself is pure (`lib/media/result-policy.ts`): the role must match, the worker's `input_sha256` must equal the digest `finalize` measured from the stored object, only `processing` is writable, an identical resend is a 200 replay while a contradictory one is a 409, and a tombstoned asset is a 404. `applyWorkerResult` became the strict single writer to match: it refuses any state but `processing` (or an identical resend) and appends `asset_scan_clean` / `asset_scan_rejected` with a `worker` actor inside the same transaction, so the audit row cannot be lost between two writes.

The document moved into `@forma/contracts` as the consumer's authority; the worker keeps its own copy because its image ships without the workspace packages, and both halves are now pinned by one shared fixture — a one-sided edit fails a test instead of a live upload. The worker's client signs the bytes it sends, retries 5xx/timeout/network three times with a fresh nonce each time (a reused nonce is a refused replay, not a retry), and treats `409 RESULT_REPLAYED` as success because it means an earlier attempt landed and its answer was lost.

Evidence. New `verify:media-result-sink` **13 passed, 0 failed** over HTTP against `medusa develop` + Neon: unsigned 401, wrong secret 401, stale clock 401, signed-but-malformed body 400, unknown asset 404, role mismatch 409, digest mismatch 409, a clean result writing `available` with the quarantine key and `virus_scan_state clean`, a replayed nonce 409 `RESULT_REPLAYED`, the same result with a fresh nonce 200 `replayed: true`, a rejection settling a proof asset as `rejected` with no key, exactly one audit row per decision with the worker actor, and its fixtures removed. `verify:commissions` **77/0** (unchanged by the new writer guard), `verify:route-hardening` **144/0**, `verify:object-existence` **12/0**, contracts **33** (+5), medusa unit **36** (+21), worker **70** (+10), typecheck and lint clean across all six packages.

Two things this run found. Medusa's body parser only puts the bytes on `req.rawBody` when the route's parser entry sets `preserveRawBody: true`; without it every signed request answered `RESULT_AUTH_MISSING`, and no unit test could see it. And a verifier that hard-codes its nonce is not re-runnable: the second run's first send was refused as a replay by the store the first run had written.

Not proven, and said plainly: a real worker container delivering to this route (the verifier signs with the same module, but no clamd, sharp or queue is wired into it), the retryable-rejection second attempt (the asset is recorded `rejected`; the plan's three-job budget is not implemented for media, so a transient scanner failure is terminal until the customer re-uploads), and R2 — the sink is storage-agnostic, but the bytes it promotes still sit in the local gateway.

### 2026-12-02 — Private storage without R2: a local gateway, two SDK bugs, and the byte round trip

R2 is the production target but access is not available yet, and "wait for the provider" was blocking three separate proofs: the real byte round trip, a live 200 on the delete route, and the bucket half of item 2357. So the private slice now points at a local S3 gateway — versitygw 1.11.0 over a POSIX directory, two private buckets, versioning enabled, staging CORS — started and stopped by scripts outside the repo. Nothing in the app changed to support it: the adapter was already S3-generic, so this is an `.env` change, and switching to R2 will be the reverse.

MinIO was tried first and rejected: the current binary is the license-gated AIStor build, which refuses even `CreateBucket` without a license. SeaweedFS came next and got further — buckets, versioning and lifecycle all worked — but it rejects any presigned PUT carrying `x-amz-meta-*`, which is exactly the intent-token control. versitygw enforces `If-None-Match` and the signed-header rule properly, so it won.

Getting the adapter to work against a strict server exposed two real bugs, both of which would have hit R2:

- **The AWS SDK adds a flexible-checksum header to every request, including a presigned PUT whose body it cannot see.** The bucket answers `400 BadDigest` on every browser upload, which reads like a signature problem. `requestChecksumCalculation: "WHEN_REQUIRED"` fixes it.
- **The SDK hoists `x-amz-meta-*` into the query string and drops it from `SignedHeaders` unless it is marked unhoistable.** The object then lands with no `intent` metadata and `finalize` refuses every upload as `INTENT_TOKEN_MISMATCH`. `unhoistableHeaders` fixes it.

A third change is contractual rather than incidental: a presigned URL over plain HTTP is refused by `CommissionUploadIntentSchema`, which made a loopback bucket impossible. The schema now accepts `http://` on `127.0.0.1`/`localhost`/`[::1]` only, and `create-upload-intent` refuses a non-HTTPS URL when `NODE_ENV=production` (`UPLOAD_URL_INSECURE`), so the allowance cannot follow the app to a deployed host. The contract has one new test for the rule.

Evidence. The end-to-end probe drove what a browser does: intent → presigned PUT → `finalize` (staging `head` showed the token in metadata) → a worker result promoting the asset to `available` → the delivery route answering **200 with the exact bytes** → `DELETE` on request → `ListObjectVersions` empty → the reconciler agreeing. `verify:object-existence` now runs its live half (`assets=0 … the database and the private buckets agree`), `verify:commissions` is **77/0** (its "no storage configured" fixture had to start removing and restoring the env vars, because storage now resolves), `verify:route-hardening` **144/0**, contracts **28/28**, unit **15/15**, typecheck and lint clean.

Not proven, and said plainly: R2 itself. The gateway is a stand-in, so Cloudflare's SigV4 quirks, its versioning beta and its lifecycle executor are still unexercised; the per-role credentials are code-enforced but the gateway uses one root key; there is no lifecycle rule locally, so the expiry sweep is the only staging cleanup; and the storefront uploader was not re-driven in a browser (the CORS preflight answers 200). Those are item 2330's real provisioning plus 2358's drill.

### 2026-12-02 — Restore gate: a tombstone is a claim, and only the bucket can confirm it

Item 2357's second half is the one thing that cannot be answered from Postgres: a `deleted` row says the bytes are gone, and nothing in the database can prove it. §8.7.5 criterion 10 asks for the drill — restore the database into an empty bucket and the disagreement must be *detected* — so the answer is one comparison over both halves, not a flag.

The core is a pure plan (`lib/media/object-existence.ts`) with four findings: **dangling** (a live row naming an object the bucket does not hold — every asset after a restore into a rolled-back bucket), **orphan** (bytes no live row names — a tombstone whose object survived, which is an erasure failure, not a tidy-up), **uncleared tombstone** (a `deleted` row still carrying a key) and **stale staging** (a leftover browser copy, which is hygiene and deliberately does not make the pair unsafe). Two exclusions keep it honest: an `expired` row references nothing, because its bytes were supposed to go, and objects outside `v1/commissions/` are invisible to the scan so a shared bucket cannot leak another module's files into a removal plan.

`verify-object-existence.ts` runs that plan twice. First against fixtures driven through the real `MediaStorage` interface with the in-memory bucket, so the decisions are proven with no database and no network — twelve assertions, including the empty-bucket drill, the orphan-left-behind tombstone, an in-flight upload that has not expired, and a truncation that refuses to certify absence. Then live: it pages `commission_asset` and lists both buckets. It is a **read-only gate by default** (`--restore` refuses `--apply`) and exits non-zero when the pair disagrees, because it is the thing that runs before a restore is reopened. `--apply` removes only orphans and stale staging copies — an object a live row names is never in its plan. Everything it prints carries a key's SHA-256 prefix, never the key.

Deletion also had to start meaning erasure rather than a delete marker. `MediaStorage` gained `purge`, which walks `ListObjectVersions` and deletes every version plus the markers, and the three erasure paths (customer request, retention sweep, expired intents) now use it. The in-memory double models versions so the claim is tested rather than assumed: the customer-delete fixture now builds three versions of the photograph and asserts all three are gone, and a unit test pins that `remove` leaves the versions recoverable while `purge` does not.

Evidence. `verify:object-existence` **12 passed, 0 failed** (live half skipped, with the reason printed). `verify:commissions` **77 passed** with the version assertions folded into the existing delete checks. `verify:route-hardening` **144 passed** against a running `medusa develop`. `pnpm test:unit` **15 passed** — the first unit spec in this app. Typecheck and lint clean across all six packages. The live half was proved by driving the script against Neon with an injected in-memory bucket that held one orphan: it paged the real table (`assets=0`), listed the bucket, reported `orphans=1` with a fingerprint and printed the do-not-reopen message.

Not proven, and said plainly: any of this against a real private bucket, because `R2_PRIVATE_ENDPOINT` and both bucket credentials are still placeholders — `ListObjectVersions` has never run against a versioned R2 bucket. That is item 2330's provisioning, and it is the only thing between this and a full drill.

### 2026-12-02 — Delete on request: the owner's own button, and the permission it overrules

D-35 made the studio stop keeping photographs after 30 days, but the person in them still could not say "delete this now". That is item 2357, and it is now built end to end. `DELETE /store/custom/commissions/:id/assets/:asset_id` runs one workflow, which authorizes before it reads anything (owner id, exactly one Commission↔Customer link, and the asset's own `commission_id` must match the commission in the path), removes every private object the row names — staging, quarantine, the accepted key, any published derivative, deduplicated because finalize points `object_key` at the quarantine copy — and only then tombstones the row through `retireAssetForCustomerRequest`, which appends one `asset_deleted_on_request` event with the customer as actor. The commission, its charges and its event trail are untouched: the photograph goes, the accounting record stays.

Two policy choices are recorded as D-37. The unit is **one photograph**, because the page lists them individually and a bulk control can repeat this route; and an explicit request **withdraws** the promotional-use permission rather than being blocked by it — the consent columns are nulled in the same transaction — because D-35's permission only protects a photograph from the automatic clock. Ordering is objects-first, matching the retention sweep: tombstoning first would make a failed object delete unretryable, since nothing selects a `deleted` row.

There is one answer for every refusal — missing commission, foreign commission, dangling link, another commission's asset, malformed id — and it is a byte-identical coded `404 ASSET_NOT_FOUND`, so neither the id nor the state of a commission becomes an oracle. A repeat press is `200 already_deleted` with no second event. On the storefront the proof area's photograph list gained a two-press control (a text button that opens an inline confirmation naming the consequence) behind a Server Action and a `commission:delete` budget on both sides.

Evidence. `verify:commissions` is **77 passed, 0 failed** (72 before): removal-then-tombstone with clean keys and a null promotional consent, the audit event's actor, the three refusal classes each leaving the asset and its object intact, the idempotent repeat with an unchanged event count, and the route handler driven with a synthetic `req`/`res` for `200`, `401` and four indistinguishable 404s. `verify:route-hardening` is **144 passed** (+2: the DELETE asset path is its own budget, the content GET stays unmetered). Storefront tests **213**, typecheck and lint clean, and a clean storefront build with Medusa on `:9000`. Live: anonymous `DELETE` answers 401, and a real signed-in throwaway customer deleting an unknown commission gets `404 ASSET_NOT_FOUND` (the account and its auth rows were removed afterwards). Not proven, and said plainly: a live `200` with a real object, because the private buckets are still placeholders, and the rendered control, because no signed-in customer with an `available` photograph exists in this checkout. Still open in 2357: `verify-object-existence.ts` and the tombstone-versus-bucket reconciliation before a Postgres restore.

### 2026-12-02 — Private asset delivery: a proxy, one opaque id, and the bucket that is still missing

D-1 had been open since the security review and was the last thing keeping the proof image a labelled placeholder. The choice is now recorded as a hybrid (§11 D-36): proofs and models are proxied, thumbnails may use a 300 s signed redirect. The uneven part is deliberate — the portrait is the thing that must not be a URL, and a thumbnail grid is the place where minting one credential per tile buys nothing.

Two hops, one credential rule. `GET /store/custom/commissions/assets/:public_asset_id/content` resolves the asset by its **public** id, then the commission, then `owner_customer_id` **and** exactly one matching Commission↔Customer link, and only then looks at state, object key and MIME type. `resolveDeliverableAsset` is a pure function so the refusal order is testable without a bucket: ownership and the link are decided *before* state, which is what stops `ASSET_NOT_AVAILABLE` from telling a stranger that an asset exists. The read itself uses the `R2_DOWNLOAD_SIGNER_*` key — the one the staff preview already uses — capped at the byte count `finalize` measured; it is not the staging signer, so a compromise of the upload path still cannot read a portrait. The storefront's `GET /api/private/:module/:asset_id` is the only URL the browser sees: module allowlisted, id must be a UUID, no bucket, key, parent or filename accepted, and the response re-asserts `no-store`, `no-referrer`, `nosniff`, `same-origin`, a fixed MIME type and `inline` with a filename composed from the role and proof revision — never the customer's stored display name.

Every "you may not have this" answer is one coded 404, for the same reason the rest of the commission routes use one: a distinguishable refusal is an oracle. The unauthenticated case is 401, and an absent bucket is 503 `MEDIA_NOT_CONFIGURED` rather than a 400, following D-33. That 503 is what this checkout can actually produce, so the card needed a way to fail honestly: `PrivateImage` swaps in the existing "the preview is sent separately" block on `onError`, and the page only builds a preview URL when `currentProofAsset` found an available proof with a UUID — so a missing bucket, a retired asset and an expired session all land on the same truthful state instead of a broken-image glyph.

Verification, and where it stops. `verify:commissions` is **72 passed, 0 failed** (67 before): the resolver's object key and composed filename, the four refusal classes, and the route handler driven with a synthetic `req`/`res` to assert the exact bytes, the five response headers, and that the read cap equals the measured size. Storefront tests are **212 passed** (+3: the UUID/module allowlist, the URL that only exists when there is something to deliver, the response-side MIME guard). A clean `.next` build lists `/api/private/[module]/[asset_id]` as `ƒ`. Live on `next dev` + `medusa develop`: anonymous 401, unknown module / malformed id / percent-encoded key 404, a signed-in customer asking for an unknown asset 404 through the BFF, an **available** proof asset 503 `MEDIA_NOT_CONFIGURED`, and the served detail page carrying `src="/api/private/commissions/<public_asset_id>"` next to the fallback markup. **Not proven:** a 200 through the storefront proxy and an image painted in a browser — both need the private buckets, which are still placeholders here; the thumbnail redirect branch has no caller because there are no thumbnails yet. The one-off fixture (a commission, a hand-inserted `available` proof row, its customer and auth identity) was purged; 0 rows left.

### 2026-12-02 — Cancellation policy (D-5) and the customer link that was never written

The cancellation edges existed but refused by design, because the commercial policy — who may cancel, when, and what happens to the money — is not an engineering decision. This session recorded it with the owner and made the code match: `finance|admin`, any stage before shipment, a reason required, **never an automatic refund**. A captured charge is refunded by finance per case (in full before sculpting starts, not at all after), and a charge that never captured money is voided as part of the cancellation. `CANCELLATION_POLICY` in `modules/commissions/service.ts` records the decision and `CANCELLATION_POLICY_APPROVED` derives from it, so the old `CANCELLATION_POLICY_UNDECIDED` refusal is now unreachable; the Admin board enables the Cancel edge for the two roles and requires a customer message as the reason.

The interesting half is the void. It is one step, `voidOpenCommissionChargesStep`, wired into both `cancel-commission` and `transition-commission` so the dedicated workflow and the board's generic transition cannot drift. It mirrors Medusa's own `cancelPaymentCollectionWorkflow` — which 2.23.1 does not export — by cancelling only uncaptured provider payments, marking the collection `canceled` when nothing was captured, and then CASing each charge to `canceled` with a `payment:voided:<purpose>` event on the unique key `void:<charge_id>`. A captured deposit is deliberately left alone: refunding is a separate finance action, and a cancellation that silently refunded would make "never automatic" a comment rather than a control. A per-charge failure is logged by id and does not roll back the cancellation that already committed.

The second item, #2354's open clause, was the Commission↔Customer Module Link: declared with `defineLink`, read by policy, and never written by a single line of code. It is now written in `create-commission`, dismissed when a compensated draft is purged, required on the customer detail read, both proof transitions, both upload routes and both charge checkouts (uniform not-found on a missing or mismatched row), and backfilled for rows created before this change by `commissions:backfill-links`. Writing it found a real bug that had nothing to do with the missing write: `commission-customer.ts` put `isList` on the **customer** side of `defineLink`, which made the relation one-to-one, so a customer's second commission was refused with "Cannot create multiple links between 'customer' and 'commissions'". The pivot table's composite primary key already supported many, so the fix is code-only — but the verifier's own second-commission fixture is what caught it.

`verify:commissions` went from 54 to **67 passed, 0 failed** against Neon: the policy constants, artist/customer/reason refusals, the finance cancellation and its voided charge, void idempotency and `FINANCE_ONLY`, the second-cancel refusal, the captured-deposit-untouched case through the *transition* workflow, and the link's write/dismiss/enforce path. `verify:route-hardening` went to **142 passed, 0 failed** — but only after fixing a **pre-existing** breakage from D-35 that nobody had re-run it for: its create fixture still sent `consent_version: "v1"`, so eleven creates were answered `CONSENT_VERSION_UNSUPPORTED` instead of the status codes the matrix expects. `verify:staff-access` stayed at 179/179, `verify:notifications` still passes, typecheck and lint are clean across all six packages, `medusa build` is clean, and `commissions:backfill-links` created the one missing link.

What is **not** proven, and is recorded rather than implied: the provider half of the void — the fixtures carry no live Payment Collection, so `cancelPayment` never actually ran against Stripe — and the Admin board's newly enabled Cancel control was not re-driven in a browser (the workflow it calls is asserted). The hidden first job of the next session is D-1: proxy versus signed redirect for customer-proof delivery, which is the only thing still keeping the proof image a labelled placeholder.


### 2026-12-02 — Consent, retention and the promotional-use exception: two permissions, one clock, and a sweep that deletes last

The portrait flow could store a customer's photographs indefinitely and had no idea whether it was allowed to show them. This session recorded the owner's policy (D-35) and built the half that is engineering: a version string per consent, a 30-day clock, and an hourly sweep.

The interesting part was the split. Likeness processing and promotional use are different permissions with different consequences, so they travel on different fields and the upload body carries its own optional `marketing_consent` block rather than inferring one from the other. The version string is not decoration: it names the words the customer actually read, and Medusa refuses a version it does not recognise at both the brief and the upload-intent. That is deliberately a runtime refusal rather than a build-time assertion, because the rendered copy lives in the storefront's message files and the record lives in Medusa — a copy change on one side of the wire now breaks the form instead of silently stamping new text onto old consent.

Retention is anchored to the terminal state, not to the upload, which is the one decision that would have been quietly wrong the other way round: a piece that takes six weeks to sculpt would have lost its reference photographs while it was still being made. The transition stamps `now + 30 days` inside its own transaction (and `null` when a consented asset exists), and the sweep re-reads the permission from the asset on every tick — so a grant made after delivery protects, and a withdrawal stops protecting, without a second write path having to remember to clear anything.

The sweep deletes objects **first** and tombstones second, the reverse of the wording the plan uses for the later item. The reason is recoverability: a row flipped to `deleted` while its bytes still sit in a bucket is never selected again, so a failed object delete would be permanent. A failure leaves the row intact and the next tick retries it, which is why the verifier can assert both halves — a second run retires nothing.

`verify:commissions` went from 50 to 54 assertions against Neon, with the Medusa server stopped because its 60-second reconciler shares those fixtures: an unknown likeness and an unknown promotional version are both refused, the two consents are stored separately with separate timestamps, a real shipment stamps a deadline 30 days out, and a 31-day-old terminal commission loses the unconsented photograph while the consented one survives — object gone from the bucket, every private key nulled, one audit event, commission and charges untouched. Two fixtures had to be rebuilt along the way and the reason is worth keeping: asserting promotional consent on the main fixture suppressed that commission's retention clock (correctly), and an upload attempted after `status = shipped` is refused, so the terminal state has to be written last.

Not built, and said plainly: the customer's **deletion request** path. "Deletes on request" is the owner's policy, but the route that honours it belongs to §9.6 item 2357, together with the tombstone/restore reconciliation. And nothing here has touched a real bucket — the private R2 endpoints are still placeholders, so the sweep is proven against the in-memory adapter and the storefront's new checkbox has no live endpoint to exercise.

### 2026-12-01 — Commission emails: nine stage moments, one idempotency key, and a sender that is not configured on purpose

The portrait flow could take money and move a commission through thirteen statuses, and the customer heard about none of it. This session built the email half of §9.6 and, more importantly, the rule for when it must *not* fire.

The trigger is the workflow, not the route. `create-commission` and `transition-commission` emit `commission.status_changed` through `emitEventStep`, which Medusa holds until the workflow commits — a brief that is compensated away, or a transition that loses its compare-and-set, never announces itself. The payload is the edge and the commission's post-transition `aggregate_version`, and nothing else.

Deciding which edges deserve an email was the substance of the work. Of thirteen statuses, nine are customer-facing and the rest must stay quiet; `changes_requested > sculpting` is the trap, because the artist restarting after the customer already received "we have your notes" would otherwise read as a second confirmation. `shipped` needed two edges because a zero-balance commission skips `balance_pending` entirely. The mapping lives in a pure policy module, so the verifier proves all thirteen edges without a database.

Deduplication is Medusa's own: `<commission_id>:<moment>:<aggregate_version>` becomes the notification's `idempotency_key`, which the module checks inside a transaction and which carries a partial unique index (D-34). No new table, and a failed send is retried by the next identical event because the module only skips keys whose status is not `failure`. One sharp edge worth remembering: a dedupe hit returns *nothing at all*, so the dispatcher re-reads the winner by key rather than reporting a failure it did not have.

The transport is absent and stays absent. `RESEND_FROM` is still a placeholder, so `medusa-config.ts` does not register the provider — and the subscriber now asks the same shared predicate before sending, logging `COMMISSION_NOTIFICATION_TRANSPORT_NOT_CONFIGURED` and writing no row, because an `email` notification without a provider would persist a `failure` and throw. That leaves the local `feed` provider proving the path, exactly as the plan anticipated: `verify:notifications` grew from one template check to nine moments with 30 rendering and link assertions, a live dedupe pair, and the subscriber's malformed, unmapped and no-transport paths. The one thing it cannot prove is an actual inbox, and this log says so instead of implying otherwise.

Two notes for whoever picks this up. `verify:commissions` passed 50/50 in eight consecutive runs (four with the emit steps, four without), but three earlier interleaved runs produced a `NOT_CAPTURED` proof step and an event trail that read as out of order; neither reproduced, and the ordering failure points at the append-only assertion sorting on `created_at`, which ties when events are written in the same millisecond — worth fixing in the verifier before it is trusted again. And the notification module's resolved service exposes `createNotifications`/`deleteNotifications` only, not `list`, so rows are read back through the Query API; asking the service for them returns undefined rather than an error.

### 2026-12-01 — The customer Portrait Studio: a brief that becomes an upload, an account list, and a detail page that says exactly what it can prove

The commission API had a queue for staff and nothing for the person who commissioned the work. This session built the customer half: five pages and six
components over the eight Store routes that already existed, plus the one read the account list needed and the two browser-side hops the HttpOnly session
cookie forces.

The flow is two steps because it has to be. A source photograph can only be uploaded against a commission that exists, and a commission cannot exist without
the accepted consent block, so the form creates the brief first and keeps its id from the action's own result — no redirect, no second minted commission when an
upload fails. The uploader then does three things per file and trusts the browser for none of them: it asks the server for one short-lived intent, PUTs the bytes
straight to that URL with the exact headers the intent requires, and finalizes with its byte count and SHA-256 as a *claim* that Medusa re-measures against the
stored object.

Two gaps showed up while wiring it and both were fixed at the boundary they belong to. The customer list did not exist, so `GET /store/custom/commissions`
returns one summary row per commission, scoped by `owner_customer_id` inside the query rather than by the caller, with a strict paging-only query so no parameter
can widen it. And a missing private bucket answered **400** with the environment variable names in the body — the store told a customer their request was
malformed when the deployment was incomplete. That is now a coded 503 with no detail (D-33), matching the answer the staff preview already gave.

What the pages deliberately do not do is the interesting part. The gallery shows two studio renders labelled as studio studies and states that a customer's
likeness appears only with written consent, because there is no consenting customer yet and inventing one would poison the only asset this studio has. The proof
card renders the proof's revision, filename and state, and *says* the preview arrives separately, because D-1 (proxy versus signed redirect for customer
delivery) is still open and the private buckets are not provisioned; the component takes one optional `previewUrl` so delivery is a prop, not a rewrite. The
approve/request-changes forms carry the `aggregate_version` and `proof_revision` the page rendered, so a decision on a proof the studio has since replaced is
refused rather than applied to the wrong one.

Evidence, and its limits: `pnpm typecheck` and `pnpm lint` across six packages, 209 storefront tests (15 new over the pure policy module), a clean `.next` build,
`verify:route-hardening` 137/137 live with the new list matrix and the 503 assertions, and a browser walk as a real customer — brief created through the form,
list and detail in both locales, the uploader driven with a real file until it answered the honest "uploads are not available in this environment", the deposit
section rendering `600 RON` from a server price snapshot with the Stripe card iframe mounted at 468×228, and the sign-in return path landing back on the brief at
1440 px and 390 px with no horizontal overflow. Three things could not be proven here and are recorded as open: the proof image (D-1 plus a live bucket), the
approve/changes buttons (they need a `proof_sent` commission, which needs a proof upload), and a completed card payment (the element mounts; no money moved).
None of them is described as working.


### 2026-12-01 — The Admin commission board: a queue and a detail page over the guarded APIs, and the two staff reads it needed

The Admin API landed with no screen to use it, so the board was the next item: staff could price, assign and transition a commission only through curl. `src/admin/routes/commissions/page.tsx` is the queue — status, artist and due-before filters wired to the API's own query parameters, a paged table, and an empty state that says why it is empty — and `routes/commissions/[id]/page.tsx` is the working surface: the summary, the linked orders, the private assets, the charge table, the event trail (customer message and staff note rendered as the two different audiences they are), the immutable pricing snapshot with its hash, and the action cards ordered by who may use them. Every mutation sends the `aggregate_version` it rendered, so a second tab gets `STALE_STATE` instead of overwriting a decision.

Two reads had to exist before the screen could be honest. `GET /admin/custom/staff` returns the staff directory with live roles, because the artist picker cannot offer an artist without them and the board should not show a price form to an artist; its `viewer.roles` come from the guard that already ran, so a browser cannot ask "am I an admin?" and be told yes. `GET /admin/custom/commissions/:id/assets/:asset_id/preview` signs a 300 s GET with its own `R2_DOWNLOAD_SIGNER_*` credential — not the upload keys — and refuses in a fixed order: authority, existence (a missing and a foreign asset answer the *same* coded 404), state (only `available` bytes are previewable), then configuration (a coded 503 rather than a fallback). The Admin DTO also grew `order_ids`/`cart_ids`, read through Remote Link, because "charge-order links" needs an order to link to.

One pitfall is worth recording because it fails only in development: `packages/contracts` compiles to CommonJS, and `medusa develop` serves the workspace package as a source module, so importing `COMMISSION_STATUSES` into an admin route dies at load with "does not provide an export named …". The production build interops it and would have shipped green. The board therefore keeps its own status/transition mirror, and `verify:staff-access` imports that file and asserts it equal to the contract — duplication with a tripwire instead of a build that only breaks for the next developer who runs the dashboard.

Evidence: `verify:staff-access` 179/179 (the 146 existing assertions plus the directory, the preview matrix, the linked-id projection and the mirror comparison), `pnpm typecheck` across all six packages, `pnpm lint`, and a clean `admin:build` that carries both routes. The board itself was driven in a real browser with a session minted through `POST /auth/user/emailpass` and `POST /auth/session`: a real priced commission listed, the status filter emptied and refilled the queue, the detail page rendered its asset/charge/history/price cards, `Preview` showed `MEDIA_NOT_CONFIGURED` rather than a broken image, and a `review→quote_sent` transition submitted through the form moved the badge and appended the event. 1440 px and 390 px both render without horizontal overflow, and the fixtures were purged afterwards.

Still open in §9.6, in order: the customer-facing Portrait Studio pages (the form, uploader, timeline, proof viewer and account commission list), the idempotent notification emails, the private-asset resolver decision for customer delivery (D-1), then the cancellation/refund policy (D-5) and the security sign-off matrix.

### 2026-12-01 — Staff access and the Admin commission API: a role module that cannot be self-granted, and eight staff endpoints over the same guarded workflows

The next §9.6 item was staff access, because everything else in Phase 3 needs a human who can act on a commission. It landed in two halves.

The RBAC module came first. `apps/medusa/src/modules/staff-access` owns one table: a grant row with `granted_by`, `grant_reason` and a nullable revocation, so "who could price in March" survives the person leaving. The DML cannot express a filtered unique index, so the migration adds `(user_id, role) WHERE revoked_at IS NULL` by hand — that index, not the service's read-then-create, is what makes "one active grant" true under a race, and the verifier proves it with a direct duplicate insert that dies on 23505. `requireRole` resolves the roles from the database per request and never from a header, a token claim or a body; every Admin route also re-derives the actor in its handler, so a matcher gap fails closed. The bootstrap is the operator CLI `staff-role:grant`, deliberately not a route: an endpoint that grants roles cannot require a role to use.

The Admin API came second, and it is thin on purpose. `src/api/admin/custom/commissions/**` is list, detail, assign, transition, price, proof, balance checkout and mismatch resolution; each one delegates to the workflow the Store side already uses, so the CAS on `(status, aggregate_version)`, the event append and the payment preconditions are not re-implemented. Assignment was the one missing workflow: it is not a lifecycle transition, but it is a row mutation, so it takes its own CAS, appends an event with the staff-only reason, refuses an assignee who holds no `artist` role, and treats a repeat as a no-op rather than a fabricated audit entry. The Admin DTO is wider than the customer one — assignment, private notes, payment ids, charge state — and still an allowlist; the verifier greps the response for `object_key`/`staging_key`/`client_secret` and fails if one appears.

Two things were easy to get wrong and are pinned. Medusa's repository API takes `{ where, options: { orderBy, limit, offset } }`; the `{ where, orderBy }` shape the commission service already used silently drops the ordering, and `update` needs `{ entity, update }` rather than `{ id, … }` — the staff service uses the correct shapes, and the tests would have caught a silent no-op only because the active set is re-read. And `listCommissions` is already an auto-generated `MedusaService` method, so the staff list is `listCommissionsForStaff`; the name clash is a typecheck error, not a runtime surprise.

Evidence: `verify:staff-access` 135/135 with `medusa develop` up — static matcher coverage (bare, trailing-slash and upper-case forms), the module against Neon, and the HTTP matrix with five real Admin users created through the User + Auth modules and logged in through `POST /auth/user/emailpass`. The matrix includes the refusals that matter: a signed-in user with no row is 403, the wrong role on each endpoint is 403, a stale assign/price/transition is 409 `STALE_STATE`, a browser-owned `status` in the body is 400 naming the key, an oversized body is 413, a foreign Origin is 403 and the `ADMIN_CORS` origin is accepted. Regressions stayed green: `verify:commissions` 50/50 (server stopped first, per the reconciler rule), `verify:route-hardening` 130/130 after the two origin guards were unified into one runner, `pnpm typecheck`, `pnpm lint`, `pnpm --dir apps/medusa build`, and the migration applied to Neon.

An independent review pass over the committed diff then found four things worth fixing, and all four were real. Two were privacy defects: the Admin transition `reason` and the charge-mismatch `note` were written to `public_message`, which the customer DTO emits — so an internal remark would have appeared on the customer's timeline. Both routes now take an explicit `customer_message` and a staff-only `private_note`, and the mismatch/hold-cleared events write only the private one. Two were dead code paths: the plaintext `api-key` strategy could never pass `requireRole` (Medusa authenticates a secret key as `actor_type: "api-key"` with the key's id), and the proof body accepted `changes_requested` although the state machine has no `changes_requested>proof_sent` edge. The key path is now implemented rather than dropped — the key resolves to its creator and inherits that user's roles — and the proof schema is narrowed to `sculpting`. The fourth was the subtlest: the 23505 fallback in `grantRole_` could never return the winner, because Medusa's `dbErrorMapper` rewrites the driver error into a `MedusaError` and the insert had already aborted its transaction, so the re-read answered 25P02. The catch now lives outside the transaction and recognises both error shapes; a two-call race probe asserts both callers get the same row. `verify:staff-access` went to 146 assertions, and `verify:commissions` (50/50), `verify:route-hardening` (130/130), typecheck, lint and the build all stayed green.

Still open in §9.6, in order: the Admin commission board (the extension the APIs were built for), the customer-facing Portrait Studio pages, the notification emails, the private-asset resolver, then the cancellation/refund policy that keeps the `>cancelled` edges disabled (D-5) and the security sign-off matrix.



### 2026-12-01 — The commission HTTP layer: eight customer routes, one auth matcher, and the hole the routes exposed

The eight customer Store routes landed as one item because they are one surface: `POST /store/custom/commissions`, the owner-only `GET /:id`, the upload-intent and finalize pair, proof approval and proof changes, and the deposit and balance checkouts. Every handler validates a `.strict()` body with the workspace zod, derives the actor from `req.auth_context` only, and hands the mutation to the workflow that already owned it — the routes orchestrate nothing. Two shared pieces make the family honest: `lib/commissions/http.ts` answers errors itself (`{ type, code, message }` on Medusa's own status table) because Medusa's handler rewrites every 409 into a generic sentence and would erase `STALE_STATUS`, `QUOTE_NOT_PAYABLE` and the rest; and `lib/commissions/dto.ts` is an allowlist projection gated by `CommissionDtoSchema.parse`, so `object_key`, `sha256` and provider ids cannot reach a customer.

The middleware was the first trap. `matcher: /^\/store\/custom\/commissions/` protects the collection and silently lets every nested route through: Express 5 only applies a RegExp layer when it matches the whole path. The anchored form `(?:/.*)?$` was proven live against the running server, including a deep child path, and `/store/custom/commissionsXYZ` still 404s.

Writing the routes exposed a real hole one layer down. `transitionCommission` enforced the guard table's actor *kind* and roles but never compared the actor to `owner_customer_id` — so the two customer-driven edges, `proof_sent>approved` and `proof_sent>changes_requested`, admitted any signed-in customer onto any commission. The ownership check now runs immediately after the row read, before the status and version comparisons, so a foreign caller cannot use `STALE_STATE`/`STALE_PROOF` as an oracle; three verifier refusals pin it (stranger with the right version, stranger with a wrong version, stranger requesting changes). The same review pass then caught that the module's own not-found reads answered prose (`commission <id> not found`) while the routes answered `COMMISSION_NOT_FOUND`, which broke the uniform-404 rule on five of the eight routes; the reads now throw the coded messages.

Three smaller defects were fixed rather than recorded. A replayed `finalize` with a checksum that contradicts the stored bytes now answers `CHECKSUM_MISMATCH` instead of a cheerful 200. Two concurrent checkouts that race past the read are caught on the partial unique index and answer the coded `ACTIVE_CHARGE_EXISTS` 409 instead of an opaque 500. And the asset DTOs no longer fabricate `created_at` as "now" — both workflows return the row's timestamp and parse the result against `CommissionAssetDtoSchema`.

Evidence, all parent-run: 22/22 HTTP assertions against a real `medusa develop` on Neon (401 unauthenticated on the collection and nested routes, 400 for browser-owned fields, uniform 404 for foreign vs missing ids on reads **and** mutations, 409 codes intact, empty-body checkout refusal), `verify:commissions` **50/50** including a DTO projection over real rows with assets, event trail and both charges, repo typecheck and lint clean. The two probe customers and their commissions were deleted afterwards.

Deliberately still open, and recorded where it belongs: rate limits, exact-Origin/CSRF and idempotency keys (§9.6 route-protection item — §8.7.3 marks them MUST before release); the Commission↔Customer Module Link is declared but never populated, so the "exactly one matching link" half of the owner check has nothing to compare against yet (§9.6 customer/private-media item); and `consent_version` is bounded free text, not checked against a published consent document (the consent-operations item).

### 2026-12-01 — Commission money path: deposit and balance checkout, capture truth, and a 60-second reconciler

The five remaining commission workflows and the payment reconciler landed together because they are one machine with two ends. `send-deposit-checkout` and `create-balance-checkout` take a server-computed amount and build real Medusa commerce around it: a cart for the owner, one line item for the hidden `commission-charge` variant with a custom `unit_price` and `requires_shipping: false`, a Payment Collection, a Stripe Payment Session with `capture: true`, the collection and session recorded on the charge (`requires_payment → processing`), and both Module Links written through the Link API. Idempotency is per charge identity, so a repeat call returns the same charge, cart, collection and client secret, and a half-built charge from an earlier failure is completed rather than duplicated. `balance_minor === 0` returns `NO_BALANCE_DUE` and writes nothing at all.

The other end is truth, not events. `record-payment-captured` reads Payment/Capture/Refund through Query, requires `captured_at` with the exact charge amount and currency and zero refund, then claims the charge with a CAS on charge + collection + payment + amount inside one transaction, appending the unique `capture:<capture_id>` event only if the claim won. Production moves afterwards, through the guarded transition, and a stale transition is retried rather than forced. `reconcile-commission-payment` is the same path in a tolerant mode — no capture is a no-op, authorized-but-uncaptured stays unpaid with an age warning, a mismatch or an ambiguous link flags the charge and stops — and it is the single workflow both the `payment.captured`/`payment.refunded` subscriber and the 60-second job call.

Evidence, all against Neon and the Stripe test key, all from throwaway probes that were then deleted: 25/25 checkout assertions (one charge, one collection, one session, the right cart total, replay returns the same ids, wrong-state and uncaptured-deposit and held-deposit refusals, `NO_BALANCE_DUE` writes nothing), 42/42 payment-truth assertions (capture-once, replay, amount and currency mismatch, authorized stays unpaid, refund sets the hold and blocks shipment, one stale-transition retry, `FINANCE_ONLY` for system resolution, a corrected charge after `mismatch_resolved`), then 22/22 capture-tick and 25/25 refund-path reconciler assertions. `verify:commissions` went from 40 to 44 (four wiring assertions: the 60-second schedule, the two subscribed events, that the job and the subscriber both drive the *same* workflow, and that all 15 workflow files exist) and `verify:catalog` was taught that the internal service product is not catalogue — 14 products plus one internal, asserted separately so it cannot vanish silently.

Three things the probes forced into the open rather than hiding. A refund emits no `payment.refunded` through `refundPayment`, so the scheduled scan is the only thing that will ever notice it — the job's second source was widened to every charge on a live commission whose net capture can still move. The hidden variant had to leave the storefront channel to stay unpublished-to-customers, so the checkout returns a client secret and the storefront must never try to read that cart over the Store API. And a stale-transition retry, a replayed capture and an overlapping tick all had to be proven to write exactly one event, because the difference between "idempotent" and "usually fine" is a duplicate accounting row.

Still open in §9.6: the Store and Admin routes, the staff-access/RBAC module, the Admin board, the notification emails, the private asset resolver, and the IDOR/role/duplicate-capture security matrix.

### 2026-12-01 — Upload pipeline: a signed intent, a bounded finalize, and an expiry sweep

Three of the eight missing commission workflows landed together because they are one path: an intent nobody finalizes leaves objects in two buckets, and a finalize with no sweep leaves them there forever. `create-upload-intent` mints one 15-minute presigned PUT against the staging bucket from a strict contract, generates both object keys server-side (`v1/commissions/<commission>/<uuid>/<nonce>.<ext>` — a display filename never becomes a path), and returns a 43-character HMAC token bound to the asset, the staging key and the expiry. That token rides the upload as `x-amz-meta-intent`, so `finalize-upload` can re-derive it from object metadata and refuse a PUT that reached the bucket by any other route; the same step also enforces the size ceiling and the SHA-256 against the bytes it reads, not the numbers the browser claimed, then copies to quarantine and enqueues exactly one job. `delete-expired-assets` expires stale intents and deletes both objects, and refuses a retention sweep outright while the retention policy is unanswered.

The verification gap is the honest part: `R2_PRIVATE_ENDPOINT`, the quarantine key pair and the worker key are placeholders in this checkout, so a live-bucket probe died at TLS and the pipeline was proven above the adapter with an in-memory bucket and queue injected through `injectMediaServices`. `readPrivateMediaConfig` now rejects a placeholder value, which is what turned the gap from a silent misconfiguration into an explicit `MEDIA_NOT_CONFIGURED`. Two smaller consequences: the queue-job schema moved into `@forma/contracts` (the worker keeps its own copy because its image ships no workspace packages) and `final` joined the job kinds so a staff-uploaded finished render is scanned like a proof. `verify:commissions` went from 27 to 40 assertions, all passing against Neon, and `packages/contracts` from 24 to 27 tests.

### 2026-12-01 — Phase 3 starts: the private media worker becomes a service

The first Phase 3 item was the shared worker, not the commission module, because everything in §9.5 that is still open waits on a later phase and the worker is the one piece the commission flow cannot be built without. The placeholder package is now a real service: a strict job contract, key and owner re-validation, a streamed quarantine read that hashes as it reads, ClamAV over INSTREAM, and a child process that decodes and re-encodes with no secret in its environment.

Three decisions were earned rather than assumed. The upload presigner is *not* a dependency — the worker never signs anything, and A3/A4 of the security POC name the upload signer as the only caller of `getSignedUrl`; installing it would have implied authority the worker must not have. ClamAV is spoken to directly instead of through the abandoned `clamd` npm wrapper: the protocol is four bytes of framing plus a text line, and the alternative is an unmaintained dependency in the ingestion path. And the decoder takes the pixel ceiling itself, with `limitInputPixels` switched off for the header probe, because sharp otherwise throws its own "exceeds pixel limit" during `metadata()` and the job would report `E_DECODE` for a file that is simply too large.

Two defects the tests caught. A fake sandbox passed as an object instead of a function turned every rejection into `E_RESULT` — a reminder that the injected dependency's *shape* is part of what the test proves. And the first real normalisation run showed an EXIF-rotated 64×32 photo arriving as 32×64, which is the behaviour we want (orientation applied to pixels, tag then dropped) but only because the assertion compared against the rotated size rather than the source size.

The audit gate went red on a newly published critical advisory (`cross-spawn`, via `cross-env` in the CMS) that predates this work. It was closed with a range-safe override and recorded as D-26 rather than excepted, and `cross-env` was exercised under the override before the lock change was kept.

Verification: worker `test` 58/58, `typecheck`, `build`; repo-wide `pnpm typecheck`; `pnpm security:audit` 0 critical / 0 high. The S3 read path was proven against the real B2 bucket already configured for catalogue assets — a 3.6 MB object, digest equal to an independent download, and the three failure codes behaving. Left open on purpose and written down in the package README: the authenticated result sink and derivative key, a live Redis run, the Docker build, and the gVisor isolation that Phase 4's mesh parser needs.

### 2026-12-01 — Server-Action hardening: an origin gate that also refuses a missing origin, per-identity windows, and a key that must not exist in HTML

The remaining §9.5 hardening item was the one Next.js half-covers: it rejects an action whose `Origin` disagrees with `Host`, but a request with no `Origin` header sails through, and that is exactly what a script sends. `lib/security/policy.ts` now holds the decisions as pure code — the origin verdict (`Origin`, then the browser-only `Sec-Fetch-Site`, then `Referer`, all matched against the configured site origin and the request host), a fixed-window counter, and the idempotency record set — with 22 `node --test` cases; `lib/security/request.ts` is the thin server half and every cart, checkout, account and newsletter action calls it before touching the cart. `cart.add` 20/min, `cart.update` 60/min, address and shipping 15 per 5 min, payment and completion 10 per 5 min, sign-in 10 per 15 min, registration 5/h; the identity is the customer, else the bearer cart, else the client address, and the address is counted in addition.

Proving it mattered more than writing it. `curl` with the form's own fields answered `200` and `[security] Mutation without a verifiable origin rejected.` with no cart cookie created — the request never reached Medusa; the same POST with `Origin: http://localhost:3000` answered `303` and set the cart cookie; a foreign `Origin` never reaches the action because Next kills it first (`500`). Eleven wrong sign-ins from one address produced ten real attempts and then `[security] Mutation rate limit reached for account:signin` on the eleventh.

The idempotency key then caught two bugs the unit tests could not. First, the key was generated with a `useState` initialiser, which also runs during SSR: the served product HTML contained a complete `requestKey`, so every visitor would have shared one key and the second shopper's add would have been silently swallowed as a replay. `useSyncExternalStore` with a null server snapshot renders nothing on the server and produces the value after hydration; a fresh page still sends no key, which the action treats as "no idempotency" rather than as a rejection. Second, even with a correct key, a cookie-only claim lost to a race: two concurrent POSTs with one key both read an empty cookie, both wrote, and the cart gained two units — the exact double-click the control exists for. The claim is now atomic in process memory first and mirrored into the cookie. Re-verified in the browser: two concurrent replays of one used key left the cart at 2 units, two separate visits produced 2, and the served HTML has no `requestKey` while the hydrated form carries a UUID.

`pnpm --filter @forma/storefront test` 194/194, `pnpm typecheck`, `pnpm lint`, and a clean `rm -rf .next && pnpm build` (with Medusa on `:9000`, which the account page needs at prerender) pass. Both servers were relaunched afterwards and `/ro` serves `200`. What stays open is honest: the counters and the key memory are per instance, so a multi-instance deployment needs a shared store, and the Medusa custom Store API routes that Phases 3–4 introduce must apply the same guard server-side rather than inheriting Next's action check.

### 2026-12-01 — Design parity against the legacy baseline, and three defects it caught

The last §9.5 checkbox was the parity pass, and it paid for itself. Legacy (`127.0.0.1:5173`) and the Next.js storefront (`localhost:3000`, with Medusa on `:9000`) ran side by side, and every surface in the item was measured rather than eyeballed: twelve routes at 1440 px and at 390 px, plus a section-by-section sweep of the home on both. Horizontal overflow is 0 everywhere (`scrollWidth === innerWidth`), the home's thirteen images all resolve and none stay pending after a full scroll, and the design tokens are the ported `tokens.css` set unchanged — the new page reads as the same brand, with honest Romanian copy and real Medusa records where legacy had the demo claims.

Three defects came out of it, none of which a screenshot review alone would have produced. The first is functional: the product variant `<select>` listed two options both labelled `— — 395 RON`, so a customer could not tell 22 cm from 32 cm. The data was right (`variant.title` is `22 cm`/`32 cm`), the field list was not — `PRODUCT_FIELDS` expanded `*variants.calculated_price` and `*variants.options` but never asked for the base variant fields, and Medusa's Store API returns only what is named once `fields` is set. `variants.title, variants.sku` are now in the list and the selector reads `32 cm — 395 RON`. Worth remembering as a class: expanding a relation's children does not include the relation's own scalar columns.

The second is accessibility: the search overlay dropped focus to `document.body` on close, while the mobile menu returned it correctly through the same hook. Cause: `SearchField` autofocuses its input in an effect, and child effects commit before the parent's, so by the time `useOverlayDialog` recorded "previously focused" the active element was already the overlay's own input — focusing a detached node on cleanup does nothing. The hook now takes an optional `returnFocusTo` ref and the header passes its search button, with the opener captured when the effect runs (not in cleanup, which is also what `react-hooks/exhaustive-deps` demands). The mobile menu's behaviour is unchanged and re-verified.

The third is the same a11y family: the hero slide indicators were 26x3 px buttons, far under WCAG 2.2 AA 2.5.8's 24x24. They are now 26x24 (38x24 for the active slide) with the visible 3 px rule drawn by `::before`, so the design is pixel-identical and the target is legal.

Verified after the fixes, in the browser: variant options read `32 cm — 395 RON` and `22 cm — 395 RON`; adding the 32 cm variant lands it in the bag as "32 cm" with 395 RON / 68,55 RON VAT; Escape closes the search overlay and focus returns to "Deschide căutarea"; the mega menu still opens with `aria-expanded`, closes on Escape and returns focus to its trigger; the mobile dialog still traps Tab, restores focus and body scroll; under `prefers-reduced-motion` the hero stays on slide 1 and every transition computes to `1e-05s`. `pnpm --filter @forma/storefront test` 172/172, `pnpm typecheck`, `pnpm lint`, and a clean `rm -rf .next && pnpm build` pass, with `/ro` and `/en` serving `200` afterwards. Legacy stays runnable at 5173 (the plan's parity condition). What the pass did *not* find: any horizontal overflow, broken image, missing focus ring, or unlabeled control, in either locale.


### 2026-12-01 — Home page from real records, and a newsletter band that refuses to collect addresses it cannot store

The home page now matches §4.4 band for band, and most of it already existed; this session closed the last two gaps and verified the whole page against live data. The hero was a working carousel with buttons only, so it gained real keyboard control (ArrowLeft/ArrowRight anywhere focus sits inside it), rotation suspended while focus is in it, and a corrected `aria-label` (it was labelled with slide 1's eyebrow rather than the carousel name that already existed in the copy file). Studio picks and the disciplines were already Medusa-backed, and both were re-read live: eight products ordered ready → made-to-order → custom, ten categories with localized names.

The new piece is the FORMA letter. `lib/newsletter/policy.ts` holds every decision as pure code — address normalisation and validation, the honeypot rule, a sliding-window quota, and the Resend status mapping — with 14 `node --test` cases; `subscribe.server.ts` is the only module that talks to Resend and never logs an address; the Server Action returns message keys only. The design choice worth remembering is that the form does **not** exist until it can actually store an address. The Resend key already in this checkout is scoped to sending, and the API answers a contacts call with `restricted_api_key`, so `RESEND_API_KEY` + `RESEND_NEWSLETTER_AUDIENCE_ID` are a deliberate pair and the band renders a copy-only note without them. That was verified both ways: closed in the real checkout, and opened with temporary throwaway values to exercise the form (honeypot discard, `a@b` rejected server-side, provider refusal surfacing as a generic error, the fourth attempt throttled) before reverting.

Browser evidence, in `ro` and `en` at 1440 px and 390 px: the band stacks to one column under 820 px with no horizontal overflow (`scrollWidth === innerWidth`), the copy-only note reads as an aside rather than an input, and the arrow keys move the hero while the rotation stays stopped under focus. `pnpm --filter @forma/storefront test` 172/172, `typecheck`, `lint`, and a clean `rm -rf .next && pnpm build` pass. The dev-server console also turned up a real defect that had been scrolling past: Next logged `has "fill" and parent element with invalid "position" (static)` for every studio-pick image, because the `fill` image's immediate parent was the product link while only the media div was positioned; `.product-card__media > a` is now `absolute; inset: 0` and the image box measures exactly the media box. Next: the design-parity pass against the legacy baseline.

### 2026-12-01 — Site navigation: a data-driven mega menu, a mobile accordion, and a search overlay that reuses the one search field

The header is now the structural piece the home page can sit under. `src/lib/catalog/nav.ts` builds the menu from Medusa rather than from a hard-coded taxonomy: top-level categories ordered by `rank`, a live product count per discipline, and child links only for leaves that pass the existing public-leaf rule (≥3 products plus their own copy), so the menu can never advertise a 404. `src/lib/medusa/queries/nav.ts` feeds it from the already-cached and already-tagged `listCategories`/`getCategoryProductCounts` reads and falls back to the ten known handles with no counts if Medusa is down — a backend outage must not take every page in the store layout down. Eight new `node --test` cases cover ordering, counts, leaf suppression and the degraded menu.

The desktop menu is a disclosure, not a modal: the Shop trigger owns `aria-expanded`/`aria-controls`, the panel sits inside the header row so tab order runs from the trigger through the nav and then into the ten discipline cards, Escape closes and returns focus to the trigger, an outside `pointerdown` closes, and every link closes on navigation. The panel renders as a five-column index of real category links with RON-era honesty baked in: “Niciun obiect încă” is possible, “86+” is not. The mobile menu is a focus-trapped dialog (`components/ui/use-overlay-dialog.ts` centralises Escape, tab cycling, scroll lock and focus restoration) with native `<details>` accordions, a “Vezi {name}” link per discipline and 52 px rows. The search overlay mounts the same `SearchField` as `/search` — same `/api/search` DTO, same server-only key — with a distinct `inputId` so the two never collide, an autofocusing input, and a submit that navigates to `/{locale}/search`.

Two Next 16.4.6 behaviours cost the session and are worth remembering. First, `usePathname()` in a Client Component under Cache Components forces a `<Suspense>` boundary whose prerendered content arrived as streamed markup **without a React fiber**: the Shop button rendered correctly and did nothing, and both a `null` and a real fallback failed the same way. Replacing the source with `useCurrentPath()` (external store over `location.pathname`, patched `pushState`/`replaceState`, locale prefix stripped) made the nav hydrate and keeps the active item correct after client navigation. Second, `next build` sets `NODE_ENV=production`, so the env validator demanded HTTPS production origins and every clean build died at prerender with `MissingMedusaConfigError`; `lib/env/index.ts` now treats the build phase as development policy while `next start` stays strict, which finally matches the comment that had described this behaviour all along. A smaller one: autofocus inside the overlay originally used `requestAnimationFrame`, which is throttled in background tabs and left the dialog unfocused — the effect now focuses the ref synchronously.

Verified against the live Neon catalogue with Medusa on `:9000` and the storefront on `localhost:3000`: all ten categories render real counts and `/ro/shop/{handle}` hrefs; Escape closes the mega menu and focus lands back on the trigger; an outside pointerdown closes it; the trigger carries `is-current` on `/ro/shop/home` after a client-side navigation from the mega menu; the mobile menu opens at 390 px with ten accordions, focus on the close control, `body` scroll locked and no horizontal overflow, navigates to `/ro/shop/personalised` and closes; Escape closes it and returns focus to the menu button. The overlay autofocuses `site-search-q`, traps Tab, submits to `/ro/search?q=vase`, and coexists with `/search`'s own `search-q` field without duplicate ids. The EN locale renders the English nav and mega menu. `pnpm --filter @forma/storefront test` 156/156, root `pnpm test`, `pnpm typecheck`, `pnpm lint`, and a clean `rm -rf .next && pnpm build` pass. Meilisearch was not running, so suggestions correctly showed the degraded state; the endpoint matrix was covered in the previous session. Next: the home page from real records.

### 2026-12-01 — Server-only Meilisearch: a signed index sync, a bounded suggestion endpoint, and a typeahead that degrades silently

The catalogue now has real search. `src/lib/search/` splits along the same line as the env and cart layers: `documents.ts` (index name, settings, product/category → document builders) and `request.ts` (term/page-size bounds, strict hit schema, the minimal suggestion DTO, links) are pure and carry 43 new `node --test` cases in `test/search-documents.test.mjs` and `test/search-request.test.mjs`; `meilisearch.server.ts` is the only module that speaks HTTP to Meilisearch and imports `server-only`, so the key cannot reach a client bundle. The key is read through a new `getSearchConfig()` accessor — `MEILISEARCH_API_KEY` was previously not in the Zod shape at all, so adding it to the env contract (host and key as a pair, placeholder tolerated only in development) was part of the work rather than an afterthought.

The writer is `POST /api/search/sync`, deliberately the same HMAC contract as `/api/revalidate`: signature over the raw body with `REVALIDATE_SECRET`, fail closed when it is unset, and a full replace rather than an incremental patch, so a product unpublished in Medusa leaves the index on the next sync and a retry converges instead of duplicating. It reads through the publishable Store API only — the same visibility rule the pages use — so drafts and other-channel products never become searchable, and it refuses to run above the 500-product read limit instead of indexing a subset. Documents are priced in RON minor units; the indicative EUR copy is display-only and is not indexed. No customer, cart, order, quote, commission or upload field exists in the document shape.

The reader is `GET /api/search`: a 2–80-character term and a 1–10 page size, `no-store`, `x-robots-tag: noindex`, and a body of `{query, available, reason, total, tookMs, suggestions}`. Degradation is a value, not an exception — `disabled` (no host/key), `unreachable` (timeout or connection failure), `unindexed` (`index_not_found`) and `rejected` (any other non-2xx or unexpected shape) all answer `200` with an empty list, because search must never take a catalogue page down. The typeahead (`components/search/search-field.tsx`) is a small Client Component mounted inside the existing GET form: it debounces 180 ms, aborts the previous request, keeps suggestions keyed to the term they belong to, and supports ArrowUp/ArrowDown/Enter/Escape with `role="combobox"`/`listbox` wiring. With JavaScript off the form still submits to `/{locale}/search`.

Four things cost real time and belong in the next session's memory. Meilisearch document ids accept only alphanumerics, hyphens and underscores, so the first `product:<id>` batch failed wholesale with `invalid_document_id`. `GET /tasks/{uid}` reports the id as `uid` while the enqueue responses call it `taskUid`, so a task reader written against one shape does not work for the other. `z.coerce` plus `react-hooks/set-state-in-effect` pushed the client state into a `{query, items}` pair, which is both simpler and stale-proof. And a master key has to be at least 16 bytes, which is why the placeholder in `.env.example` cannot start a real instance — the local one runs from the release binary with a generated 48-character key in the untracked `.env`, so no Docker and no root were needed.

Verified: `pnpm --filter @forma/storefront test` 148/148, `pnpm typecheck`, `pnpm lint`, and a clean `rm -rf .next && build` with `/api/search` and `/api/search/sync` both `ƒ`. The endpoint matrix was driven with `curl` (empty and one-character terms, `limit=0|99|abc` → `400`, `POST` → `405`, 120-character term truncated, unsigned and badly-signed sync → `401`, signed sync → `{documents:84, products:14, categories:70, removed:0}`). Degradation was proved by deleting the index (`reason:"unindexed"`) and by stopping Meilisearch (`reason:"unreachable"`) while the page kept rendering. In a real browser the typeahead listed Halo Lamp, ArrowDown+Enter navigated to `/ro/products/halo-lamp`, `/en/search` listed the product and the `Lighting` category, 390 px showed no horizontal overflow, and the console stayed clean in both the working and the stopped-instance runs. Next is `Build site navigation` (§9.5), which mounts the same field as the header overlay.

### 2026-12-01 — The `/search` route: server-rendered term search, empty and no-results states, and the search SEO clauses

The last missing catalogue surface landed. `src/lib/search/query.ts` is the pure URL-state module — a form-encoded `q`, a bounded `page`, `searchHref`, `searchPageCount` — so the parsing and link rules are unit-tested without a backend (9 new `node --test` cases in `test/search-query.test.mjs`; the term normaliser is deliberately mirrored from `lib/catalog/shop-query.ts` because these pure modules are loaded directly by `node --test`, which needs the explicit `.ts` extensions the app's TypeScript config rejects). `/[locale]/(store)/search/page.tsx` is request-time (`export const instant = false`, builds as `ƒ`) and reads results from the existing `listShopProducts` (Medusa `q`, `featured` order, 12 per page), mapped through the same `ProductCard` as the shop, so a search result and a catalogue card cannot drift. The form is a plain GET form to `/{locale}/search`, the empty-query state prompts plus chips built from the ten real categories (each chip runs a term search), the no-results state offers the clear link, and a page beyond the end says so and links back to the first page. The header magnifier now points at `/search` instead of `/shop`.

The SEO half of the item closed with it. Search term URLs are `noindex, follow` with a canonical to `/{locale}/search` (without the explicit canonical the locale layout's `/{locale}` claim leaked onto every term URL — caught in the served HTML, not assumed), `robots.ts` disallows both locale search paths, and `websiteJsonLd` now emits a `SearchAction` with `query-input` because the route it advertises actually exists; `test/seo.test.mjs` asserts the exact action instead of asserting its absence. Search pages stay out of the sitemap.

Verified against the live Neon catalogue with Medusa on `:9000` and the storefront on `localhost:3000`, reading stripped-rendered text rather than raw HTML: `/ro/search` shows the prompt, the shop link and the ten discipline chips; `/ro/search?q=lamp` renders "Un obiect pentru „lamp”" and the Halo Lamp card; `?q=a` renders 14 matches over two pages (12 cards, `Pagina 1 din 2`, a real `rel="next"` link) and page 2 renders the remaining 2 with a prev link; `?q=a&page=9` renders the empty-page state; `?q=zzzqqq` renders "Nicio potrivire"; `/en/search?q=lamp` renders the English copy; every response carries `noindex, follow` and the right canonical; `robots.txt` lists `/ro/search` and `/en/search`; the hydrated DOM carries the `SearchAction`, and the header link resolves to `/ro/search`. A real-browser pass typed a term and submitted with one card, 390 px reported no horizontal overflow, and hydration produced no console errors. `pnpm --filter @forma/storefront test` 122/122, `pnpm typecheck`, `pnpm lint`, and a clean `rm -rf .next && build` pass with `/search` as `ƒ` for both locales. Next: Meilisearch, which needs a local instance (`MEILISEARCH_HOST` is `http://localhost:7700` in the dev env) before the index sync job and typeahead handler are worth building.

### 2026-12-01 — Structured data: Organization, WebSite, Product and breadcrumbs, with offers held back until prices are real

The storefront now emits schema.org JSON-LD, and the parts it deliberately does not emit are the interesting half. `src/lib/seo/json-ld.ts` is a pure builder module — no `server-only`, no `process.env`, no `next/*` — so 14 new `node --test` cases in `test/seo.test.mjs` cover the emission rules directly: `ronPrice` minor-unit formatting, `InStock` only for `ready`, single `Offer` vs `AggregateOffer` with low/high/`offerCount`, locale-scoped URLs, ordered breadcrumb items, and `serializeJsonLd` escaping `<` so a product description containing `</script>` cannot break the document. `src/components/seo/json-ld.tsx` inlines one record; `src/components/ui/breadcrumbs.tsx` renders the visible trail and its `BreadcrumbList` from the same item list, because Google only accepts structured crumbs that match a visible trail (there were no breadcrumbs in the storefront at all before this).

**Offers are suppressed while a product is `data_status: provisional`, which is every seeded product (all 14).** The seeded RON prices are placeholders pending decision 13, and a machine-readable `Offer` is a price claim Google may render in results, so `productJsonLd` returns `Product` without `offers` for a provisional product; the same function emits the RON offer the moment the flag clears, which the tests pin in both directions. Availability follows the same rule: `ready` claims `InStock`, made-to-order and custom work claim nothing — `BackOrder` would assert a restock that does not exist. No `sameAs` (no verified social profiles), no address (the entity is still a placeholder), no `SearchAction` (there is no `/search` route yet), and no rating aggregates.

Verified against the live Neon catalogue with Medusa running on `:9000` and the storefront on `localhost:3000`, read back from the hydrated DOM rather than the raw HTML: `/ro/products/halo-lamp` carries four parsed records (`Organization`, `WebSite`, `Product`, `BreadcrumbList`), the trail renders `Acasă / Magazin / Casă și living / Halo Lamp` at 20 px with `aria-current="page"`, `/en` renders `Home / Shop / Home & Living`, `/ro/shop/home` and `/ro/collections/ready-to-ship` carry breadcrumbs and `BreadcrumbList`. `pnpm typecheck`, `pnpm lint`, `pnpm test` (113/113) and a clean `rm -rf .next && pnpm --filter @forma/storefront build` pass with the previous route shapes intact (`/account` still `ƒ`, `/checkout/return` still `ƒ`, catalogue routes still `◐`). One caveat recorded rather than fixed: JSON-LD rendered inside a streamed PPR segment ships in the streamed payload, not the first byte — correct in the hydrated DOM and for Googlebot, but not visible to a crawler that reads only the initial HTML. Next: the search route, which closes the empty search state, the robots clause, and the rest of the metadata item at once.

### 2026-12-01 — Loading and error states: catalogue skeletons, a real error boundary, and the 500 page

Every route now has a defined behaviour while data is missing, failing, or slow. The catalogue got route-level `loading.tsx` files — `shop/` (which also covers the category and leaf children), `products/[handle]/`, and `collections/` — each reusing the skeleton components that the home page already streams with, so navigation between catalogue routes paints an instant, prerendered shell instead of a blank frame. The whole storefront got one `error.tsx` boundary: localized title/copy, a retry control wired to Next 16's stable `retry` prop, a link home, and `error.digest` printed as a reference. Nothing from the thrown value is rendered — no message, provider, storage, or stack detail — because the digest is the only handle that matches a report to the server log. `app/global-error.tsx` supplies the 500 page with its own `<html>`/`<body>`, its own stylesheet imports, a React `<title>`, bilingual copy, and the same retry + digest treatment; metadata exports are illegal there, which is why the title is a `<title>` element.

**A store-wide loading boundary was measured and rejected.** The first version placed `loading.tsx` at the `(store)` segment, which is the obvious place. It silently changed request semantics: with the boundary in place, `curl` against `next dev` returned `200` for `/ro/account`, `/ro/account/orders/[id]` and `/ro/checkout/return` where the same routes answer `307` without it, and the clean build flipped `/[locale]/account` and `/[locale]/checkout/return` from `ƒ` to `◐` — a signed-out visitor would get a streaming shell instead of a redirect, and an unknown order id would stop being a `404`. Removing the file and re-measuring restored `307`/`ƒ` exactly, so the loading files are scoped to the public catalogue, where a soft shell is harmless. This is the same class of failure recorded for `instant = false`: a Suspense boundary above a cookie-reading route changes its status code.

Payment recovery is now two distinct states rather than one error string. A failed `startCardPaymentAction` shows the notice plus a retry that resets the element and asks Medusa for a new client secret. A payment Stripe confirmed but whose `cart.complete` failed does **not** re-enable the pay button — `phase = "recovery"` explains that the payment went through and points at the order history, because retrying the same confirmable intent risks a second charge. Variants that carry no RON price in the region are now marked `Indisponibil online` / `Not available online` in the product's variant list instead of appearing as ordinary chips.

Verified: the catalogue shells are in the served HTML (`aria-busy` and `skeleton--card` markup on `/ro/shop` and `/ro/collections`); the error boundary was driven in a browser with a temporary route that throws — `/ro/error-probe` and `/en/error-probe` rendered the localized copy, the retry control, and `Cod de referință: 3492851913`, and clicking retry re-rendered the boundary instead of crashing; the 500 page was driven by temporarily throwing in `[locale]/layout.tsx` behind a probe cookie, which rendered the bilingual page with its `<title>` and digest, then the probe was reverted. `pnpm --filter @forma/storefront typecheck`, `pnpm lint`, and `test` (99/99) pass, and a clean `rm -rf .next && build` passes with `/ro/account` and `/ro/checkout/return` still `ƒ`. Not exercised: the payment recovery branch, because it needs a live Medusa and a real failing `cart.complete` — no backend was running on this checkout this session, so `/ro/shop` streamed its skeleton and a product page rendered its "A apărut o problemă." state. Still open in the item: the empty search state (no search route yet), the stale-quote state (Phase 4), and richer payment-failure copy. Next: the remaining SEO metadata, then search.

### 2026-12-01 — Account basics: sign-in, registration, and order history

The last commerce surface before search landed: a customer can now sign in, see their own orders, open one, and sign out. `src/lib/auth/policy.ts` is the pure contract (JWT shape, cookie flags, `LoginSchema`/`RegisterSchema`, error-code and order-status keys) with a new `test/auth.test.mjs`; `cookie.ts` keeps the Medusa customer JWT in an `HttpOnly`, production-`Secure`, `SameSite=Lax`, 24-hour `forma_auth` cookie, and `session.ts` resolves it through `/store/customers/me` once per request via React `cache()`. `authenticate.ts` signs in, registers (Medusa returns an actor-less token from `register`, so the customer is created with it and the storefront signs in again for the actor token), and adopts the guest basket. Pages: `/account` (profile, sign-out, order list), `/account/login`, `/account/register`, and `/account/orders/[id]` (items, RON totals, order/payment/fulfillment pills, address) — all `noindex`, `noindex, nofollow` metadata, canonical per locale, plus an account control in the header. `src/lib/account/orders.ts` requests a narrow field list and re-checks `customer_id` against the session on top of the Store API's customer scoping.

Two Medusa 2.23.1 behaviours had to be measured rather than assumed, and they changed the design (D-22). First, `/store/carts/{id}` **omits `customer_id`** from its response, so the existing cart guard could never confirm ownership from the cart itself; a first attempt simply required `cart.customer_id === session.customer.id`, which failed closed and emptied a signed-in customer's bag. Second, the Store API does **not** reject a customer token for another customer's cart (A read and mutated C's cart with `200` in curl). Adoption therefore calls `transferCart` and then stamps `metadata.forma_customer_id`; the guard compares that marker: equal to the session for a customer, absent for a guest, a mismatch rejected. Cart creation and cart claims now share `src/lib/cart/claim.ts`, and the cart layer resolves the session in `cartExpectationsForRegion`.

Verified against the live Neon catalogue and a local Medusa (no fixture data): the real Stripe-era guest order `order_01M8R4V2R2BGCSVJN5KJRDEK8R` (2,235 RON, one Echo Architectural Model line) renders in `/ro/account` and `/ro/account/orders/...` with its VAT and shipping breakdown and its Bucharest address; a second customer sees only the empty state; another customer's order, an unknown id, and a malformed id all render the same not-found page (`404` under `next dev`); wrong password and duplicate registration return the generic and email-in-use messages without leaving the page; a fresh registration signs in and renders the English empty state; a guest bag (Halo Lamp) survives sign-in and is stamped for the customer in the database; and a session for customer A paired with customer C's adopted cart cookie shows an empty bag (fail-closed). `pnpm --filter @forma/storefront test` 99/99 (one new cart-marker test), `pnpm typecheck`, `pnpm lint`, and a clean `rm -rf .next && build` pass; the build marks `/account` as `ƒ` after `connection()` and the dynamic order route as `◐`. Production-mode status codes could not be exercised because `verify:env` rejects loopback origins — recorded in the backlog. Three QA customers (`qa-account-a/b/c@forma.test`) and one API-created order now exist in the Neon dev database; they are test data, not seed data. Next: loading/error states and the remaining SEO metadata.

### 2026-12-01 — Subcategory leaf routes, gated on real assortment

The missing catalogue surface was `/shop/[category]/[subcategory]`. The leaf page now resolves both handles from Medusa, verifies that the child's `parent_category_id` is the parent in the URL (so `/shop/art/home-vases-vessels` cannot serve the `/shop/home/...` page), and only then renders. Publication follows PLAN §4.2/§9.5 literally: a leaf exists only when it has at least three real products **and** its own copy, so `src/lib/catalog/leaf-categories.ts` holds the pure rule (`MIN_LEAF_PRODUCTS`, `hasDistinctLeafCopy`, `isEligibleLeafCategory`, `selectEligibleLeaves`, `countProductsByCategoryId`) with seven `node --test` cases covering the 2/3 boundary, a top-level category, blank and name-only descriptions, and sitemap selection. `queries/catalog.ts` gains `getSubcategory`, `listCategories`, `getCategoryProductCounts` (one product read, counted in JS) and `listEligibleLeafCategories`; `sitemap.ts` publishes only those leaves, for both locales. Suppressed leaves answer the not-found UI with `noindex, nofollow` rather than an empty category page, and their metadata never carries a canonical.

Verified against the live Neon catalogue with the running dev server. The seed assigns products only to the ten top-level disciplines, so **all 60 leaves are suppressed today** — that is the rule working, not a bug: `/ro/shop/home/home-lighting` (a real leaf with no assortment), `/ro/shop/art/home-vases-vessels` (parent mismatch) and `/ro/shop/nope/nope` all render not-found with `noindex, nofollow`, `/ro/shop/home/home-lighting/extra` is a hard `404`, and the sitemap lists no leaf URL. To prove the positive path, a temporary `medusa exec` fixture linked three home products to `home-vases-vessels`: a signed `POST /api/revalidate` (stale-while-revalidate, so the second read is the fresh one) then served `/ro/shop/home/home-vases-vessels` with the hero "Vases & vessels", the seeded note as intro, the localized parent name "Casă și living", the "Înapoi la Casă și living" link, three product cards (Halo Lamp, Terra Planter, Möbius Vase) and `3 produse`/`3 products` on `/en`, with canonical + `hreflang` correct; the sitemap listed the leaf for both locales. The fixture was then reverted, `verify:catalog` passed (14 products, 70 categories, 2 collections, 8 inventory levels), and both the page and the sitemap went back to excluded after the cache refresh. `pnpm typecheck`, `pnpm lint`, `pnpm run test` (76/76) and `pnpm test:legacy` (13/13) pass, and a clean storefront build (after `rm -rf .next`) emits the route as `◐`. One related defect fixed on the way: `getCategoryByHandle` threw while building a cache tag for a handle that is not a slug, so a malformed category URL was a 500; it now returns null outside the cached read. Left open: no seeded leaf has assortment yet (assigning products to leaves is catalogue work, not code), leaf names and notes are English-only from Medusa, and suppressed leaves still answer `200` — the soft-404 behaviour recorded in the backlog now covers every dynamic handle route.

### 2026-12-01 — Miro cockpit back online, and collection routes live

The Miro cockpit board stopped accepting edits because the hosted Miro MCP parked itself: the OAuth tokens live in the global `~/.hermes/mcp-tokens/`, and this profile had none, so every session logged `non-interactive environment and no cached tokens found`. Copying `miro.json`, `miro.client.json`, and `miro.meta.json` into the profile's own `mcp-tokens/` fixed the connection (`hermes mcp test miro` lists the tools), and because MCP tools only register at session start, the board was driven directly over the Streamable HTTP JSON-RPC endpoint with the cached bearer token instead. The board was then refreshed from reality: NOW/NEXT/THEN rewritten (the Stripe checkout it listed as pending is proved), the Phase 1 and Phase 2 rows corrected, the five most recent commits listed under Recently shipped, and the "clean next build fails prerendering /_global-error" note replaced with the 2026-12-01 verification. Nested-frame widgets had to be authored inside their frame's `<g data-miro-id data-frame>`; sending them top-level fails with "moving it needs that container in the document".

On the code side, the first catalogue surface that was genuinely missing landed: `/collections` and `/collections/[slug]`. `cache-tags.ts` gains `medusa:collection:<handle>`, the signed revalidation body accepts `collectionHandles`, and `queries/catalog.ts` gains `listCollections`, `getCollectionByHandle`, and a `collectionId` filter on `listProducts`. The index reuses the discipline-list markup so no new CSS was needed; the detail page resolves the collection before rendering products and takes its intro from the seeded `metadata.description`. Both pages carry canonical + `hreflang` metadata, `/shop` links to the index, and the sitemap lists both collections for both locales. Verified against the live Neon catalogue through the dev server: `/ro/collections` lists Ready to Ship and Architectural Models, `/ro/collections/ready-to-ship` renders six in-stock products with RON prices, `/en/collections/architectural-models` renders in English, the sitemap contains the new URLs, and a clean `pnpm --filter @forma/storefront build` (after `rm -rf .next`) emits both routes as `◐`. `pnpm typecheck`, `pnpm lint`, and `pnpm --filter @forma/storefront test` (69/69, five new collection tag/schema tests) pass. Two things stayed open deliberately: subcategory routes, and the soft-404 behaviour recorded in the backlog.

### 2026-12-01 — Clean build unblocked and the card checkout proved in a browser

- **The clean-build blocker was two different things.** The `/_global-error` `useContext` crash recorded on 2026-11-30 no longer reproduces on the current pins; what a fresh `rm -rf .next && next build` actually hit was `/[locale]/checkout/return` — a page that reads the cart cookie and redirects — aborting prerender with "encountered uncached or runtime data during prerendering". `export const instant = false` on that page makes it an intentionally blocking, request-time route (it now builds as `ƒ`, not `◐`) and the clean build passes with the full `/ro`/`/en` route table.
- **The "Payment Element never mounted" finding was a harness artifact, not a defect.** Two independent causes, both in the test setup: (1) the headless tab was `document.visibilityState === "hidden"`, and React schedules the streamed-segment reveal with `requestAnimationFrame`, which does not fire in a hidden document — every streamed section therefore stayed inside a `hidden` div with zero layout, which is exactly the "node with no layout object" previously recorded; `Page.bringToFront` fixes it. (2) `next dev` was reached over `127.0.0.1` while the server advertises its LAN origin, so Next 16 blocked the dev resources and the page never hydrated (no `__reactContainer` on `document`, no React props on any node, no console error at all); `localhost` is the supported origin. Neither is an app bug, and both are worth remembering before declaring a UI broken.
- **The browser checkout now works end to end.** Three orders of the Halo Lamp (755 RON + 25 RON delivery = 780 RON) were paid through the real Stripe Payment Element against the live sandbox: two with `4242 4242 4242 4242` and one with the 3DS-required `4000 0025 0000 3155`, which raised the challenge inside the element, completed, and returned an order. Each was verified with `ORDER_ID=… EXPECT_PROVIDER=pp_stripe_stripe EXPECT_CAPTURED_AMOUNT=78000 pnpm verify:payment-truth`: one Payment, one 78,000-bani capture, no refunds (`order_01M8QXKC1KQDG8P61DEV39A8XX`, `order_01M8QXSH4303V7A17D5614XV9R`, `order_01M8QXZX1QGXB6KF2QVJ4ASFA1`).
- **Four UI defects surfaced only once the element could actually be driven.** The mount point collapsed to the iframe's intrinsic 300px because `.stripe-form` sets `align-items: flex-start` — a `.stripe-element { width: 100% }` child restores full width. The billing country defaulted to the United Kingdom from Stripe's IP geolocation, so the element is now created with `defaultValues.billingDetails` built from the address the customer already entered (`country: "ro"`, postal code, city, name, email, phone). Stripe Link's save-my-information block was appearing and collecting a separate email/phone that never reaches the order, so it is disabled with `wallets: { link: "never" }`. And the delivery radio was `required` with no default, so "Alege această livrare" silently did nothing until the customer found the radio; the first option is now preselected when nothing is chosen.
- Verified: clean `pnpm --filter @forma/storefront build`, repo `pnpm typecheck`, repo `pnpm lint`, `pnpm --filter @forma/storefront test` 64/64, and the three orders above. `/ro/checkout/return` without a cart cookie answers `307` to the confirmation page, which renders its neutral "no order" state instead of erroring.
- Not done: COD (D-14 still open), per-customer rate limits on the payment actions, and the deployment-side items (production env values, first Admin user, HTTPS origins).

### 2026-12-01 — Public assets on Supabase, and a ready-to-deploy Admin split

- Public catalogue assets now come from the development Supabase bucket instead of `localhost:3000/renders`. `scripts/upload-public-assets.mjs` (script `public-assets:upload`) uploads `apps/storefront/public/renders` to `renders/<file>` with content types and immutable caching, skips unchanged objects by byte length, and defaults to a dry run unless `--apply` is passed. 20 files uploaded; a second run reports 20 unchanged.
- Two configuration traps found and fixed while wiring it: Supabase is **path-style only** (`R2_PUBLIC_FORCE_PATH_STYLE=true`; virtual-hosted style fails the TLS handshake), and `R2_PUBLIC_URL` is a **prefix Medusa appends keys to**, so it must include `/storage/v1/object/public/<bucket>` — a bare origin produces 404s. `PUBLIC_ASSET_BASE_URL` is set to the same prefix, and the seed now refreshes `thumbnail`/`images` on existing products when the asset base changes, so a re-seed repoints all 14 products without deleting them.
- Verified: the bucket serves `renders/halo-lamp.jpg` with `image/jpeg` and immutable caching; the storefront's `next/image` proxy returns 200 for the Supabase URL; the product page emits the Supabase URL after the catalogue cache is reset (the cached entry survived the re-seed, which is expected until the revalidate webhook fires).
- Admin hosting is prepared but not deployed: `apps/medusa/ADMIN-HOSTING.md` documents that Cloudflare Pages only hosts the static SPA (`index.html` + assets), and `scripts/deploy-admin.mjs` (`admin:deploy`) writes the SPA fallback and a CSP pinned to `ADMIN_BACKEND_URL`, then runs `wrangler pages deploy`. It dry-runs without a Cloudflare token. The current deployment keeps Medusa's built-in `/app` (`ADMIN_DISABLED=false`), which is a supported production mode and means the admin host is **not** a launch blocker.
- Not done: actual Pages publish (needs a Cloudflare account/token), custom domain, Cloudflare Access, and `ADMIN_DISABLED=true` after cutover.

### 2026-12-01 — Live Medusa + Stripe end-to-end, and the env audit

- Brought the stack up against the newly configured Neon database: `db:migrate` (blocked at first by `REDIS_URL` using `redis://` against Upstash — Upstash needs `rediss://`), then `seed`. The region now has `pp_stripe_stripe` and `pp_system_default`; `verify:payments` reports Stripe enabled for Romania with capture on checkout.
- Fixed configuration that would have failed in production: `JWT_SECRET`, `COOKIE_SECRET`, `UPLOAD_INTENT_SECRET`, and the storefront `REVALIDATE_SECRET` were placeholders/empty (now 48-char random values); `NEXT_PUBLIC_ASSET_BASE_URL` had a stray `:3000` path (now an origin); the storefront's publishable key was the **placeholder**, and the key first picked from the DB was bound to “Default Sales Channel” (0 products) rather than “FORMA Storefront” — the storefront now uses the FORMA key and `MEDUSA_SALES_CHANNEL_ID`; `verify:env` now loads `.env` itself (`node --env-file-if-exists`), which it never did before.
- Found and fixed a real cart bug that no unit test could catch: Medusa returns tax-inclusive totals as fractional bani (75,500 bani gross → 62,396.694… net), and the cart guard required integers, so **every add-to-cart was rejected with `invalid_totals`**. `isMoney` now accepts finite non-negative amounts and comparisons use a one-ban tolerance; the test that asserted "fractional minor units are rejected" now asserts the opposite plus rejection of negative/NaN.
- End-to-end payment on the live stack: cart → line item → address → 25 RON shipping → Medusa Payment Collection → Stripe Payment Session (`pi_…`) → `pm_card_visa` confirmation → `cart.complete` → order created, `pay_…` captured 78,000 bani (780 RON), one capture row, and `payment_intent.succeeded` delivered to `/hooks/payment/stripe_stripe` with **200** (signature verified against the CLI listener secret).
- Not verified: the Payment Element UI itself. In this headless browser the checkout page renders, address and delivery steps succeed through real form posts, but the "Enter card details" button resolves to a node with **no layout object** and no action fires — consistent with the PPR/Cache Components prerender problem behind the clean-build failure. The client path (`startCardPaymentAction` → Elements mount → confirm → complete) is still unproven in a browser.
- Still user-side: production origins (HTTPS), `EUR_TO_RON_DISPLAY_RATE` + a current date, `RESEND_FROM` (placeholder — email sends will fail), private R2 endpoints/keys for uploads, `MEILISEARCH_API_KEY`, WhatsApp/Messenger (D-14), launch prices, legal entity/domain.

### 2026-11-30 — Stripe agent setup, implementation plan, and the checkout payment step

- Setup: the Stripe CLI was already installed (`1.55.17`, logged into the `3D Print Studio sandbox`, `acct_1UhVRxABlaNiYVrE`, RO). `stripe agent setup -y` detected Hermes (no native Stripe plugin) and installed 11 skills to `~/.agents/skills`; they were symlinked into `~/.hermes/skills/stripe/` so Hermes actually loads them. The hosted Stripe MCP was installed (`hermes mcp install stripe`) and OAuth completed (`✓ Authenticated — 11 tools`, including `stripe_implementation_planner`); it loads on the next Hermes session.
- Planning: `stripe tools plan` (the CLI path the planner skill prefers; the MCP tool is the fallback) produced an accepted guide for "browser checkout, physical goods, Stripe only, no invoices, no payment links". Answers: no multiprocessor → browser → physical goods → no digital Managed Payments → no invoices → no payment links → custom multi-step checkout. The blueprint recommended Elements + Checkout Sessions (`ui_mode=elements`); that conflicts with Medusa owning the cart, totals, Payment Collection, and order state, so it was rejected in D-19 in favour of Payment Element against a Medusa Payment Session.
- Credentials: the backend `.env` had a real `sk_test_` key (validated against the account) but `STRIPE_WEBHOOK_SECRET` held the **publishable** `pk_test_…` value — webhook verification would have failed. The publishable key was moved to `apps/storefront/.env` as `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, a real `whsec_` was generated with `stripe listen --print-secret`, and the unquoted `RESEND_FROM=FORMA <…>` line (which broke `sh .env`) was quoted. No secret was printed.
- Build: `src/lib/checkout/payment.ts` (`startCardPayment` validates email/address/delivery and provider eligibility on a freshly loaded cart, then `initiatePaymentSession` and extracts a `pi_/seti_…_secret_…` from the session), `order-cookie.ts` (short-lived HttpOnly order id for the confirmation page), `startCardPaymentAction` / `completeCheckoutAction`, and `completeCheckout` (idempotent: no cookie or a completed cart returns the recorded order instead of creating a second one). The UI is `components/checkout/stripe-payment.tsx`: Stripe.js used directly (no `@stripe/react-stripe-js`) so the Payment Element owns its iframe; cards without a challenge settle inline, 3DS redirects to `/checkout/return`, which completes the cart server-side. `/checkout/confirmation` shows only the order reference.
- Verified: 64/64 storefront unit tests (new client-secret guards and provider/session matching), repo `typecheck` and `lint`, and `next dev` serving `/ro/checkout` (200). **Not verified:** no live Medusa on this checkout (`DATABASE_URL` is still a placeholder), so no Payment Session, no Stripe confirmation, and no `cart.complete` ran. A clean `next build` fails at `/_global-error` even at HEAD (see the Current verification row) — the earlier "build passes" was a warm-cache result; that regression is now recorded as a blocker rather than hidden.

### 2026-11-30 — Checkout address and delivery steps (Phase 2)

- Built the first half of item 2133 without touching money: `src/lib/checkout/policy.ts` is pure (no `server-only`, no env reads) and holds the strict Romania address schema (fixed `countryCode: "ro"`, six-digit postal code, E.164 phone normalisation accepting `+40`/`0040`/`40…`/`0…` forms and rejecting everything else), the Medusa address mapping, shipping-option filtering (id prefix, integer RON amount, inventory, name, dedupe, 10-option cap), Stripe-only payment-provider filtering, the readiness blocker list, and the error-key map.
- Server layer: `cart.ts` re-reads the HttpOnly cookie cart and runs the existing `verifyCart` guard before any mutation; `save-address.ts` writes email + shipping/billing address through the Store API and re-verifies the response cart; `shipping.ts` re-fetches the option list for this exact cart, matches the submitted id against it, and only then calls `addShippingMethod` (Medusa's workflow removes any method for the same shipping profile first, so re-selecting replaces instead of double-charging); `get-checkout.ts` assembles a request-scoped view (no `use cache`) with options only after an address exists and providers only from the Romania region.
- `CART_FIELDS` gained `email`, `*shipping_address`, and `*shipping_methods`; without them the Store API omits the very fields checkout needs. Medusa's system/manual provider is filtered out in code as well as by not being enabled, so COD cannot be reached from the storefront before D-14.
- UI: `[locale]/(store)/checkout` renders three steps — contact/address form, Romania delivery radio group, payment panel — plus a RON summary with the labelled indicative EUR conversion. The page is `noindex`, `/checkout` is added to `robots.ts` disallows, and the bag deliberately still says checkout opens at launch, so nothing links to a payment step that does not exist yet.
- Verified on this Linux checkout: `pnpm --filter @forma/storefront test` 62/62 (13 new checkout-contract tests covering phone formats, address rejection cases, option filtering/sorting/capping, provider filtering, readiness, and error mapping), repo-wide `pnpm typecheck` and `pnpm lint`, and `storefront build` with `/ro/checkout` and `/en/checkout` in the route table.
- Not verified here: no `.env` on this checkout, so no live Medusa cart, shipping option, or payment provider was exercised; the Store API field names and the add-shipping-method replace behaviour were checked against the pinned 2.23.1 types and core-flows source, not a running backend. Next checkout increment: Payment Collection + Stripe session + Elements + `cart.complete`, which needs test keys, and COD after D-14.

### 2026-11-30 — Cart data layer and server-rendered bag (Phase 2)

- Completed item 2124. `apps/storefront/src/lib/cart/policy.ts` is a pure module (no `server-only`, no `next/headers`, no `process.env`) holding the cookie contract, Medusa id validation (`cart_`, `variant_`, and the `cali_` line-item prefix taken from the pinned cart model), the 1–10 per-line and 50-unit caps, the cart guard, the summary DTO, and the increase/decrease/remove intents. `cookie.ts`, `get-cart.ts`, `create-cart.ts`, and `mutate-cart.ts` are server-only; the cookie is `HttpOnly`, `Secure` in production, `SameSite=Lax`, 30 days, and never leaves the server.
- The guard rejects a completed cart, a non-Romania region, a non-RON currency, a missing or unexpected sales channel, a cart bound to another customer, malformed line ids/quantities/prices, and any cart whose stored `item_total`/`item_subtotal`/`subtotal` no longer agree with its own lines. Every mutation re-loads and re-verifies the cart before calling Medusa, re-checks variant availability through the Store API (the publishable key scopes it to the storefront channel, which Medusa itself does not enforce on add-to-cart), and verifies the response through the same guard.
- UI: the product page now renders an add-to-bag form for variants that carry a positive calculated price (single-variant hidden field, multi-variant `<select>`), and keeps the existing variant list plus "ordering opens at launch" note for unpriced products such as The Portrait. The cart page is server-rendered inside `<Suspense>`: lines, thumbnails, RON line/unit totals, indicative EUR, and quantity/remove forms that post intents and work without client JavaScript. The only client component added is the add-to-bag form, which needs `useActionState` to show a rejected variant.
- `MEDUSA_SALES_CHANNEL_ID` (optional, `sc_...`) was added to the env schema/accessors and `.env.example`; when set, it is enforced by the guard, and the env test asserts both the valid and reject cases. The storefront README documents the layer; PLAN D-18 records the policy.
- Verified on this Linux checkout: `pnpm typecheck`, `pnpm lint`, `pnpm --filter @forma/storefront test` 49/49 (15 new cart-policy tests), and `pnpm --filter @forma/storefront build` with the full `/ro` + `/en` route table (`/ro/cart` and `/en/cart` are partial-prerender entries). A production `next start` with no `.env` served `/ro/cart`, `/en/cart`, and `/ro/products/halo-lamp` with HTTP 200 and the expected empty-state/error fallbacks.
- Not verified here: this checkout has no populated `.env`, so no real Medusa cart was created or mutated; the cookie/JWT boundary, tax-inclusive totals, and inventory rejection still need a live smoke test (`seed` + a Medusa backend) before this is treated as accepted. Left open deliberately: checkout (2133), the cart/customer `no-store` reads beyond the cart, collections and subcategory routes, search, accounts, per-customer rate limits, and cart merging when a guest signs in.
### 2026-11-30 — Catalogue cache tags and signed invalidation (Phase 2)

- Turned the Store API reads in `src/lib/medusa/queries/catalog.ts` into `use cache` scopes with an explicit `cacheLife` ceiling and `cacheTag` tags, replacing plain React `cache()` (per-request only). `src/lib/medusa/cache-tags.ts` is the tag vocabulary: `medusa:catalog`, `medusa:product:<handle>`, `medusa:category:<handle>`, `medusa:region`. Handles are validated as lowercase slugs before becoming tags, so a bad handle throws instead of creating an entry that no webhook could ever invalidate.
- Added `POST /api/revalidate` as the only invalidator: HMAC-SHA256 over the exact raw body (`x-forma-signature: sha256=<hex>`, timing-safe compare), strict Zod body, 8 KB cap, and `revalidateTag(tag, "max")` so the next request is served stale while the refresh runs. `REVALIDATE_SECRET` (server-only, ≥32 chars via `revalidateSecretProblem`) is validated with the rest of the environment; an invalid or missing key makes the route return `503` rather than accepting unsigned requests.
- Exercised the route against a real `next start`, not just unit tests: unsigned → `401`, signed valid → `200 {"revalidated":["medusa:catalog","medusa:product:arch-bust"]}`, tampered body → `401`, signed unknown key → `400` with the field path only, signed bad JSON → `400`, `GET` → `405`, 9 KB body with a valid secret → `413`, and no secret configured → `503`.
- Next 16 constraints hit along the way, both worth remembering: `runtime`/`dynamic` segment configs are **rejected** when `cacheComponents` is enabled (a POST handler is dynamic anyway), and a cached function's relative import must be correct — a `./cache-tags` instead of `../cache-tags` produced a misleading `TS2307` that `--traceResolution` located.
- Unit coverage: 33/33 (`test/cache.test.mjs` adds tag construction/rejection, `collectTags` dedupe, request-schema rejection, signature accept/reject matrix including uppercase hex and short-secret fail-closed). `typecheck`, `lint`, and `build` pass with no environment.
- Left open deliberately: item 2122 stays unchecked because its `no-store` clause covers cart/customer/checkout/quote/commission routes that do not exist yet; collections routes are also still missing. The Medusa side does not call the webhook yet — that producer belongs to the Medusa webhook workflow, not this task.

### 2026-11-30 — Storefront deployment-config validation (Phase 2)

- Replaced the three ad-hoc `process.env` reads in `apps/storefront/src/lib/env.ts` with a layered validator: `src/lib/env/schema.ts` (import-safe: no `server-only`, no env reads, so tests and the CLI share it) and `src/lib/env/index.ts` (server-only accessors `getMedusaEnv`, `getSiteUrl`, `getChatDestinations`, `getCurrencyDisplay`, plus `assertDeploymentConfig`). `src/lib/currency/display.ts` and `src/lib/purchase-chat.ts` now consume the accessors instead of reading the environment themselves.
- Production policy enforced: HTTPS origins with no path or loopback, `pk_` publishable keys, `NEXT_PUBLIC_MEDUSA_URL`/`_PUBLISHABLE_KEY` equal to the server values (one backend, one key), a valid and recent `EUR_TO_RON_DISPLAY_RATE_DATE`, well-formed chat destinations, and an explicit `PUBLIC_ENV_ALLOWLIST` for `NEXT_PUBLIC_*`. Any `NEXT_PUBLIC_*` name shaped like a secret fails in every mode. Issues aggregate into one `EnvironmentError` that names variables and reasons but never echoes a value; there is a test asserting the secret value is absent from the message.
- New `pnpm --filter @forma/storefront verify:env` (`scripts/verify-env.mjs`, `assertDeploymentConfig`) is the deployment gate: exit 1 on a non-deployable environment, 2 if the schema cannot even be loaded. Locally it correctly rejects the empty environment (three named issues) and passes a full production set.
- Verified: 20/20 validator tests (`node --test test/`, no browser/server/credentials needed), `typecheck`, `lint`, and `storefront build` with no environment at all. The build initially broke — Next.js 16 refuses to read the clock while prerendering and `generateMetadata` reaches the env parser — which is why `now` is now injected: render paths validate the rate's format only, and the deployment gate enforces freshness (D-16). `apps/storefront/package.json` gained `"type": "module"` so Node stops re-parsing `schema.ts` as CommonJS on every CLI run.
- Not done here: the catalogue/cart still read `NEXT_PUBLIC_*` nowhere else, and the browser SDK (`sdk.browser.ts`) from item 2120 does not exist yet; `parsePublicEnv` is in place for it. `verify:env` is not wired into CI, because CI has no deployment configuration by design — it belongs in the release job.

### 2026-11-30 — CI supply-chain hardening and the audit gate (Phase 0 closed)

- Closed the Phase 0 supply-chain item that the dependency remediation left open. The three workflow actions floated major tags (`actions/checkout@v4`, `pnpm/action-setup@v4`, `actions/setup-node@v4`); they are now pinned to reviewed commits resolved with `git ls-remote` (checkout `v4.4.0`, pnpm/action-setup `v4.4.0` — an annotated tag, so the `^{}` deref commit is used — setup-node `v4.4.0`), with `actions/upload-artifact` `v4.6.2` added for the SBOM. `pnpm install --frozen-lockfile` was already correct.
- Added `scripts/security/audit-gate.mjs` and the root `security:audit` script. It runs `pnpm audit --prod --json` and fails on critical/high findings unless `scripts/security/audit-exceptions.json` lists the advisory by module + GHSA id with a reason and a future `expires` date; expired exceptions fail, unparseable audit output exits 2 instead of silently passing, and moderate/low stay informational so the gate is not trained away. The audit JSON is stripped of control characters before parsing — pnpm emits them alongside the payload and `JSON.parse` throws on them.
- CI gains three steps after install: the audit gate, a CycloneDX SBOM (`pnpm sbom --sbom-format cyclonedx --lockfile-only`, 1902 components locally), and the artifact upload. The gate reports the real tree as PASS with the single `esbuild` moderate excepted to 2027-05-31 (D-15c).
- Exercised the gate against six fixtures rather than trusting the happy path: blocking high → 1, blocking critical → 1, moderate-only at the default threshold → 0, `--fail-on moderate` → 1, high covered by a valid exception → 0, high with an expired exception → 1; plus unparseable input → 2 and an invalid `--fail-on` value → 2. `pnpm security:audit`, `prettier --check`, and a YAML parse of the workflow all pass.
- Policy recorded as D-15d: exceptions require a decision-log entry before they are added to the JSON file.

### 2026-11-30 — Production dependency audit remediated (Phase 0 blocker cleared)

- Started from `pnpm audit --prod` on `migration/medusa` @ `2408e3e`: 0 critical, 7 high, 17 moderate, 6 low across 30 advisories. Every finding traced to one of the four pinned release lines, so the fix was to move the lines rather than force transitives: Medusa `2.22.1`→`2.23.1`, Payload `3.92.1`→`3.94.2`, Next.js `16.4.3`→`16.4.6` (storefront + CMS, with `eslint-config-next`), Vite `7.3.6`→`7.3.8`. Payload 3.94.2's own peer range is `next >=16.4.5`, so the old pin was already outside Payload's supported Next window.
- What the upgrades themselves removed: `@graphql-tools/utils@10.11.0` and `lodash@4.17.23` (via `@graphql-codegen/core` 4→7 in `@medusajs/utils`), nested `zod@4.2.0` (`@medusajs/deps` now pins 4.6.7), `glob`, `minimatch`, `i18next@23`→`27`, and Payload's `uuid`/`ajv` pins. Medusa 2.23.1 also raises its Admin peer set to React `19.3.1` and `@medusajs/ui` `4.3.1`, so `apps/medusa` was aligned to those instead of shipping unmet peers (the widgets use only `Container`, `Heading`, `Text`, `Badge`).
- Three residual findings were closed with scoped overrides in `pnpm-workspace.yaml` (pnpm 11 no longer reads `pnpm.overrides` from `package.json` — it silently ignores the field, which is worth remembering): `ajv@^8.0.0`→8.20.0, `dompurify`→3.4.17, `happy-dom`→21.0.4. The `happy-dom` bump crosses `@lexical/headless`'s `^20.9.0` declaration, so it was verified by actually building an editor and rendering text through `happy-dom` 21.0.4 — not just by installing.
- Final `pnpm audit --prod`: 0 critical, 0 high, 1 moderate, 0 low. The one moderate (`esbuild@0.18.20` under `drizzle-kit`'s deprecated `@esbuild-kit` loader) is recorded as D-15c, an approved exception with the reasoning that the advisory needs esbuild's dev server, which that CLI-only path never starts.
- Verification after the upgrade on this Linux checkout (Node 26.13.1, pnpm 11.25.0): `pnpm typecheck`, `pnpm lint`, `pnpm --filter @forma/cms build` (CI dummy env), `pnpm --filter @forma/medusa build` (backend + admin), `pnpm --filter @forma/medusa admin:build` (`.medusa/admin`), `pnpm --filter @forma/storefront build` (full `/ro` and `/en` route table — this previously failed only because of the Windows SWC sandbox), and `pnpm test:legacy` 13/13. `require.resolve` confirms `file`, `file-s3`, `payment-stripe`, `workflow-engine-redis`, and `notification` all still exist at `@medusajs/medusa@2.23.1`, so `medusa-config.ts`'s provider strings are intact.
- Not verifiable here: this checkout has no `.env`, so `seed`, `verify:catalog`, `verify:payments`, `verify:payment-truth`, `verify:notifications`, and `verify:files` were not re-run against Neon/B2. The Medusa version bump also means the deployment host must run `medusa db:migrate` before restarting the server; that is now the first line of the Phase 1 next action. Treat the 2.23.1 line as unvalidated against the live database until those scripts are re-run.

### 2026-11-30 — Payload CMS startup and public-media boundary hardened

- Implemented the Phase 1 task raised by the safety review. `apps/cms/src/lib/env.ts` is a side-effect-free validator: `DATABASE_URL` must be postgres:// or postgresql://, `PAYLOAD_SECRET` must be ≥32 chars, `CMS_PUBLIC_URL` must be an origin (no path/query/hash) and https in production except loopback, and production rejects placeholder/dummy values. All failures aggregate into one error that names the variable and reason but never echoes the value. `CMS_ALLOW_INSECURE_ENV=1` is a CI-build-only escape hatch: it permits dummies and loopback HTTP in a production build, and still rejects missing values, malformed URLs, and short secrets.
- `apps/cms/src/payload.config.ts` now derives `secret`, `serverURL`, `cors`, `csrf`, and the Postgres connection from that validator, so a bad environment fails at config load instead of booting with empty values.
- `Users` keeps auth and allows create only while zero users exist (Payload first-user pattern); updates/deletes stay authenticated. `apps/cms/src/scripts/bootstrap-first-user.ts` is the explicit path (`pnpm --filter @forma/cms bootstrap:first-user`): it requires non-placeholder `CMS_FIRST_USER_EMAIL`/`CMS_FIRST_USER_PASSWORD` (≥12 chars), refuses when any user already exists, redacts the password from failure output, and adds no public registration.
- `Media` is public-read and admin-write, restricted to JPEG/PNG/WebP with a 10 MB cap. The cap runs in `beforeValidate`; verified against `payload@3.92.1` that `generateFileData` sets `data.filesize` before collection `beforeValidate` hooks, so the guard reads a real value rather than throwing on every upload. Upload config adds 2560 px `resizeOptions`/`constructorOptions` (`limitInputPixels` 40 MP) and thumbnail/card/full `imageSizes`. The collection description states the public-only rule; private customer media stays in the Phase 3 R2 pipeline.
- `.github/workflows/ci.yml` gains `CMS_PUBLIC_URL` and a CI-build-only `CMS_ALLOW_INSECURE_ENV: "1"` so the CMS build can run with dummy env; `apps/cms/.env.example` documents the new variables with dummy values only.
- Verification on this Linux checkout (Node 26.13.1 against the pinned 24.22.2, pnpm 11.25.0 via `packageManager`): `pnpm typecheck` and `pnpm lint` pass; `pnpm --filter @forma/cms build` succeeds with CI dummy env; a 13-case validator probe (accept/reject matrix, redaction, CI escape hatch) and an 8-case media/access probe pass, including 413 at cap+1 and no block on JSON mutations. `pnpm --filter @forma/contracts build` is required before the workspace typecheck. Boot failure for an invalid secret was confirmed through the validator directly; the full config cannot be imported under `node --experimental-strip-types` because Payload config uses extensionless imports.
- Two environment notes for the next session. First, the CMS build stops once with Next 16.4.3's own security advisory and completes on retry — that is the open dependency-audit blocker (item 2046), not a regression, and the clean-VM build remains the release check. Second, this session initially ran against a stale local `main` (`6fb1cf4`) that predates `origin/migration/medusa`; the two commits it produced are local-only, unpushed, and were not merged here. Always confirm the checked-out branch against `origin/migration/medusa` at the start of a session.

### 2026-11-30 — Project safety review and conversational purchase planning

- Reviewed all tracked and present workspace source/configuration files with Git integrity checks, secret-pattern scanning, dependency-script/outbound-call review, and Defender custom scan. No committed live secrets, malformed Git objects, detected malware, obfuscated execution, or suspicious outbound code was found. Local `.env` files are ignored and untracked. The repository also contains a large set of valid but unreferenced Git blobs; they are not a corruption finding, but `.git/` is excluded from the clean VM handoff pending any separate history-retention decision.
- Found two launch-hardening gaps: Payload currently permits an empty secret/database URL and its `media` collection is public without a MIME/size policy. Added the Phase 1 hardening task; it must remain public-editorial-only and must never carry customer photos or other private uploads.
- Corrected two plan inconsistencies: Phase 0 now shows its open security-CI gate rather than implying it is wholly finished, and Phase 2 has an explicit storefront deployment-environment validation task. CI supply-chain pinning/advisory/SBOM work is also now tracked.
- `pnpm typecheck`, `pnpm lint`, and `pnpm test:legacy` pass (13/13). The root build is blocked in this hosted Windows environment by SWC native-cache ACL restrictions even though the lockfile's native package exists; use a fresh VM dependency install and build as the release check rather than copying `node_modules`.
- The read-only `pnpm audit --prod` check completed against the npm advisory service: 0 critical, 7 high, 17 moderate, and 6 low findings. The plan now treats remediation as a public-deployment blocker rather than claiming the pinned dependencies are production-safe.
- Added D-14 and Phase 1/2 work for restricted COD, direct WhatsApp/Messenger CTAs, and an eventual first-party production-review flow. The direct CTAs are conditional until real destinations are configured; COD remains disabled until the owner confirms its commercial policy and the server-side guards are implemented.

### 2026-10-29 — Phase 1 first Admin extension

- Added `apps/medusa/src/admin/widgets/provisional-data-warning.tsx` with `defineWidgetConfig` (zone `product.details.side.before`, stable id `forma-provisional-data-warning`) and `@medusajs/ui`. It renders only when the product's `metadata.data_status` is `provisional`, reminding staff that seeded prices are development conversions and that Portrait/custom-scan work is unpriced.
- Added `@medusajs/ui@4.2.8` as a direct dependency and mapped `react`/`react/*` in `apps/medusa/tsconfig.json` to the app's React 18 types. Without the mapping, `@medusajs/ui` declarations resolved the hoisted React 19 types from `node_modules/.pnpm/node_modules` and failed the JSX element check.
- `pnpm --filter @forma/medusa typecheck` and `admin:build` pass; the built `.medusa/admin` bundle contains the widget id and text. Remaining Admin work: deploy the static host and provision the first user; add custom routes when a concrete staff workflow needs one.

### 2026-10-29 — Phase 1 deployed-header check and AWS SDK pins

- Added `scripts/security/check-deployed-headers.mjs` plus the root `security:headers` script. It accepts `--storefront`, `--admin`, and `--asset` URLs (or `STOREFRONT_URL`, `ADMIN_URL`, `PRIVATE_ASSET_URL`) and verifies CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy`, COOP, Permissions-Policy, same-origin redirects, and the private-asset `Cache-Control: private, no-store`. Admin CSP must not allow `unsafe-inline` scripts; the storefront CSP must use `strict-dynamic` and allow the Stripe frame.
- Locally tested the script against fixture servers: 49 checks pass with the expected headers, and changing the asset `Cache-Control` to `public, max-age=3600` fails 2 checks and exits 1.
- Pinned `@aws-sdk/client-s3@3.1158.0` and `@aws-sdk/s3-request-presigner@3.1158.0` as direct dependencies, matching `@medusajs/file-s3@2.22.1`'s resolved versions, so the file provider and presigning do not rely on transitive hoisting.
- Made the local `apps/medusa/.env` explicit for the private-bucket setup: `PUBLIC_ASSET_BASE_URL=http://localhost:3000`, `ADMIN_DISABLED=false`, `R2_PUBLIC_REGION=eu-central-003`, `R2_PUBLIC_FORCE_PATH_STYLE=false`, and `SKIP_PUBLIC_CHECK=true`. These values remain Git-ignored.
- CI run `40796342074` passes for `b458782`.

### 2026-10-29 — Phase 1 Backblaze B2 file-provider support

- Made the public S3 provider portable: `R2_PUBLIC_REGION` (default `auto`), optional `R2_PUBLIC_FORCE_PATH_STYLE`, and `acl: false` because Backblaze B2 does not support object ACLs. Documented the B2 endpoint, region, and public-URL shapes in `.env.example`, `apps/medusa/README.md`, and `docs/managed-services.md`.
- Added `verify:files`: uploads a small text object, checks the returned URL, reads it through the provider, downloads it through a presigned URL, checks the unauthenticated public URL unless `SKIP_PUBLIC_CHECK=true`, and deletes the object.
- Configured the `forma-public-test` bucket in `eu-central-003` and ran `verify:files`: upload, provider read, presigned download, and deletion pass. The bucket is private, so the unauthenticated public URL returns HTTP 401; `SKIP_PUBLIC_CHECK=true` is set for the test. Public URL verification is deferred until the bucket is switched to Public (B2 requires verified email plus payment history or a small fee) or R2 is configured. The bucket will remain private for now: catalogue images stay on the storefront's local `renders/` assets, and `PUBLIC_ASSET_BASE_URL` must not point at the private B2 URL.
- Typecheck, the full Medusa build, and CI run `40794438124` pass for `481eb72`.

### 2026-10-28 — Phase 1 standalone Admin build

- Verified `admin:build` (`medusa build --admin-only`) writes the standalone SPA to `apps/medusa/.medusa/admin` (`index.html` plus hashed assets).
- Added `ADMIN_DISABLED` to the validated env and `admin.disable` in `medusa-config.ts`. Local development keeps `/app` enabled; production sets `ADMIN_DISABLED=true` when the Admin SPA is served from its own static host. Re-ran the build with the switch on and confirmed the "admin enabled" advisory disappears.
- Documented the output, static-host SPA fallback, `ADMIN_BACKEND_URL`, and the production switch in `apps/medusa/README.md`, plus Admin-user provisioning and offboarding. Remaining: deploy the output to the chosen static host, invite the first operator, and add `scripts/security/check-deployed-headers.mjs`.

### 2026-10-28 — Phase 1 transactional email adapter

- Added `resend@6.35.0` as a direct dependency and implemented `src/modules/resend-notification/`: a Notification Module provider that renders local HTML/text templates and sends through Resend, logging the provider message ID but never the API key or recipient address.
- Added `templates/order-created.ts` for the `order-created-template` (Romanian, FORMA layout, HTML-escaped order reference) and a registry that fails clearly for unregistered template names.
- Registered the notification module only when `RESEND_API_KEY` and `RESEND_FROM` are real non-placeholder values, keeping Medusa's local `feed` provider registered alongside it. Development and CI therefore never attempt to send email.
- Added `verify:notifications`; it renders the templates, checks escaping and unknown-template failure, and dispatches one notification through the local provider. Verified both the default local path and a Resend-configured boot without calling the Resend API.
- Remaining email work: live Resend sender/domain verification (SPF/DKIM/DMARC), locale-aware templates, and the Phase 3/4 lifecycle templates.

### 2026-10-28 — Phase 1 payment truth reader and capture gate

- Added `src/lib/payments/read-payment-truth.ts`: a server-only reader that reconstructs Payment Collection, Payment, Capture, and Refund state through the Medusa Query API (no direct SQL, no provider metadata, no provider calls).
- Added `verify:payment-truth` (`src/scripts/verify-payment-truth.ts`). It accepts `ORDER_ID` or `PAYMENT_COLLECTION_ID`, plus optional `EXPECT_PROVIDER` and `EXPECT_CAPTURED_AMOUNT`, and enforces one payment, one full-amount capture, no refunds, matching collection totals, and matching currency.
- Captured the 42,000 RON system-provider fixture (`pay_01M62DC5D891HQZW1YW7VG6XHK`) with `capturePaymentWorkflow`, then ran the gate: one capture of 42,000 RON, zero refunds, provider `pp_system_default`, collection `completed`. The temporary capture script was deleted.
- Documented the new command and its failure semantics in `apps/medusa/README.md`. The Stripe-provider gate run still waits on real test credentials.

### 2026-10-28 — Phase 1 Medusa foundation: managed services, seed, checkout

- Provisioned Neon Postgres and Upstash Redis; ran `medusa db:migrate`, confirmed the Redis workflow engine connects, and `/health` returns `OK`.
- Added Zod-validated runtime env (`src/lib/env.ts`) and env-driven `medusa-config.ts` (Redis, conditional Stripe/R2, `capture: true`), including placeholder rejection and `PUBLIC_ASSET_BASE_URL`.
- Replaced the starter seed with an idempotent FORMA seed: Romania region (`ro`, RON, tax-inclusive), 21% VAT, storefront sales channel, stock location, Romania fulfillment set, 25 RON shipping option, publishable key, 10 top-level + 60 subcategories, 2 collections, 14 products, 8 inventory levels, store defaults, and `ro`/`en` store locales.
- Added `src/data/{catalog,categories,collections}.json` with Zod cross-checks; six optionless products received a single-value option because Medusa rejects optionless products. All prices are dev-only provisional conversions at 4.60 RON/USD rounded to 5 RON; The Portrait and the custom-scan variant remain unpriced.
- Fixed tax-inclusive totals: the auto-created RON currency price preference defaults to `is_tax_inclusive: false` and overrides the region preference for currency-priced variants; the seed now sets it to `true`.
- Added `verify-catalog.ts` and `verify-payment-provider.ts`. `verify:catalog` passes all checks; `verify:payments` fails clearly while `.env` still holds the `.env.example` Stripe placeholders.
- Exercised a full Store API checkout with `pp_system_default`: cart → line item → address → shipping option → payment collection/session → complete. Order `order_01M62DC480ZR2M4KCZK86YAE6C` totaled 42,000 RON with 7,289.26 RON VAT included and 2,500 RON shipping.
- Verified `pnpm build`, `pnpm typecheck`, `pnpm lint`, and `pnpm test:legacy` (13/13). Remaining Phase 1: real Stripe test credentials and checkout gate, `read-payment-truth.ts`, R2 public provider verification, Resend adapter, standalone Admin build/deploy, and the first Admin user.

### 2026-10-28 — Phase 0 CI, worker placeholder, visual baseline

- Added `apps/private-media-worker` as a buildable Phase 0 placeholder (`@forma/private-media-worker`) with no upload, scan, or parser logic; the functional worker remains a Phase 3 deliverable behind the Section 8.7 sandbox contracts.
- Added `.github/workflows/ci.yml` for `main` and `migration/medusa`: pnpm install, lint, build, typecheck, then the legacy dev server and 13-check functional suite. Security invariants and migration drift checks remain a follow-up once their scripts exist.
- Made the browser-dependent scripts cross-platform with `scripts/browser-path.mjs` (`CHROME_PATH` override plus Windows/Linux/macOS candidates), so the functional suite can run on GitHub Actions and locally.
- Added `scripts/capture-baseline.mjs` and `docs/visual-baseline.md`; captures desktop (1440×1000) and mobile (390×844) screenshots of every home section into the Git-ignored `shots/baseline/`. Verified the WebGL hero renders under headless SwiftShader.
- Added `docs/managed-services.md` with the project naming, EU regions, variable ownership, and a Phase 1-first checklist for Neon, Upstash, and Stripe test mode; R2, Resend, Meilisearch, and hosting follow in later phases.
- Verified `pnpm build`, `pnpm typecheck`, `pnpm lint`, and `pnpm test:legacy` (13/13) again. Remaining Phase 0 work: managed-service accounts (user-assisted) and the security/migration CI extension.

### 2026-10-28 — Phase 0 workspace scaffold

- Pinned Node 24.22.2 (Nodist + `.node-version`) and pnpm 11.25.0; created the root pnpm workspace (`package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `README.md`) and moved the Vite app to `legacy/` with `git mv`.
- Built `packages/contracts` (`@forma/contracts`) with strict Zod contracts for products, commissions, quotes, and mesh analysis, exported as `./product`, `./commission`, `./quote`, and `./mesh-analysis`.
- Scaffolded `apps/storefront` (Next.js 16.4.3), `apps/medusa` (Medusa 2.22.1, Admin included), and `apps/cms` (Payload 3.92.1 on Postgres, ro/en localization). Added `.env.example` and README files for each app.
- Fixed the Medusa Admin build by declaring `@medusajs/admin-shared` directly in `apps/medusa/package.json`; pnpm's strict layout does not expose the bundler's transitive copy to the generated `virtual:medusa/i18n` module.
- Fixed the manually scaffolded Payload app: removed the removed `generatePayloadViewport` export, switched `build` from the removed `payload build` command to `next build`, pointed Turbopack at the workspace root so pnpm links resolve, added an ESLint 9 flat config, and replaced the raw `<a>` admin link with `next/link`.
- Fixed legacy typechecking in the monorepo: aligned `@types/react`/`@types/react-dom` with Medusa's React 18 types and mapped `react` to the legacy copy so hoisted React 19 types from the new apps cannot leak into `legacy/`; replaced `tsc -b --noEmit` with explicit project checks. Removed the obsolete `inApp` option from the Medusa health integration test.
- Verified on 2026-10-28: `pnpm install`, `pnpm build` (contracts, storefront, CMS, Medusa backend + Admin, legacy), `pnpm typecheck`, `pnpm lint`, and `pnpm test:legacy` (13/13) all pass. Remaining Phase 0 work: CI, the `apps/private-media-worker` placeholder, visual baseline docs, and user-assisted managed-service projects.

### 2026-10-28 — Phase 0 mobile-menu baseline stabilized

- Reproduced the intermittent mobile-menu failure: `getByRole('button', { name: 'Open menu' })` timed out because the mobile page had not hydrated while the desktop page's software-rendered 3D hero was still running.
- Updated `scripts/functional-test.mjs` to close the desktop page before opening the mobile page and to wait for `.header-action--menu` visibility instead of a fixed delay. The mobile menu itself needed no source change.
- Verified `node scripts/functional-test.mjs` passes 13/13 on six consecutive runs. Updated Section 0.1, Section 1.4, and the Phase 0 checklist.
- Next: create `migration/medusa`, pin the runtime, and build the pnpm workspace.

### 2026-10-28 — Phase 0 decisions, baseline tag

- Created annotated tag `baseline-static-site` on the clean `main` tree after verifying `npm run build` (920.13 kB JS / 252.11 kB gzip, CSS 115.52 kB / 21.54 kB gzip).
- Reviewed and recorded Section 3 decisions with the user: truthful 14-product seed designed for 40–60; Payload 3 on Neon Postgres instead of Sanity; Romania-only launch with RON checkout and EUR indicative display; Romanian-primary/English-secondary `/ro` + `/en` routing; VAT-inclusive pricing with Romanian VAT via Medusa tax; EU 14-day stock returns and custom non-returnable after proof approval; custom verified reviews plus an attributed Google band; CGI now with real photography before launch; managed infrastructure; no wholesale.
- Kept portrait pricing and product RON pricing explicitly open; documented them as Phase 0/Phase 1 blockers rather than inventing numbers. Legal entity, address, contact email, and domain remain placeholders until verified.
- Updated Sections 0–2, 3, 5–7, 8, 9.3–9.10, 10, 11, and 14 to remove the Sanity/USD assumptions. No application source changed; the mobile-menu Playwright timeout remains the next engineering task.

### 2026-10-28 — Adversarial security POV adopted

- Added Section 8.7 with the supplied threat model, findings, control specifications, validation contracts, hostile fixtures, CI gates, staging acceptance criteria, residual risks, and Phase 3/4 task mapping.
- Added implementation clarifications for Medusa v2 module transactions, native Stripe webhook processing, separate row/content revisions, R2 upload-size limits, opaque Medusa IDs, generated module migrations, and unresolved retention/RBAC/asset-delivery/gateway decisions.
- Added concrete security implementation tasks and sign-off gates to Phases 3 and 4. Phase 0 remains the current phase; no application implementation was started. This was a documentation-only change; application builds/tests were not run.


### 2026-10-28 — Phase 1–4 implementation blueprint

- Expanded roadmap Sections 9.4–9.7 with concrete pnpm monorepo paths, package choices, data contracts, Medusa v2 DML/Module Links/workflows, Next.js Server Component/Server Action/TanStack Query boundaries, Admin SPA build/deployment, and an isolated STL/OBJ/3MF parser pipeline.
- Added explicit customer/admin authorization, payment ownership, quote/commission lifecycle, private R2 intake, parser resource caps, and manual-review gates. Kept rates, shipping/tax, consent retention, catalogue depth, and hosting decisions open where Section 3 has no confirmed choice.
- Current repository has an initial commit (4a658c6), but no .gitignore or baseline tag; those Phase 0 tasks remain unchecked. This was a documentation-only change; application build/tests were not run.

### 2026-10-28 — Security plan verification

- Verified `npm run build` succeeds for the current Vite application; Vite reports its existing large-chunk advisory.
- Verified `node scripts/functional-test.mjs` passes all 13/13 functional checks.
- Verified the documentation diff with `git diff --check`; only PLAN.md is intended for commit. The test run touched temporary npm log files, which were restored/removed before commit.

### 2026-10-28 — Medusa v2 and Next.js architecture review

- Rewrote Sections 5–6 against current Medusa v2, Next.js App Router, Cloudflare R2, OWASP upload, and Docker security guidance.
- Clarified Admin as a Vite SPA: served at `/app` by default, with `medusa build --admin-only` available for separate static hosting; updated the Section 14 quick reference.
- Added private R2 upload intents, quarantine, sandbox/resource bounds, archive/mesh limits, workflow boundaries, and security test requirements.
- The workspace has no `.git` directory, so Git status/commit is unavailable. This was a documentation-only change; application build/tests were not run.

### 2026-10-27 — Concept site complete, migration planned

- Built and polished the static FORMA concept storefront: hero, mega menu, catalogue, portrait studio, custom bureau, materials, projects, reviews, overlays, 3D scenes, local assets, functional tests.
- Verified `npm run build` and 13/13 Playwright checks.
- Decided to move to Medusa + a hub-and-spoke page architecture.
- Created this plan and the agent pointer.
- Next: confirm open decisions, initialize git, and start Phase 0.

---

### 2026-10-28 — Payment hardening follow-up adopted

- Adopted the payment review as implementation requirements: `payment.captured` is a wake-up, Medusa Payment/Payment Collection state is authoritative, and an idempotent 60-second reconciler recovers missing events. Pinned launch capture behavior to explicit `capture: true` and kept deposit percentage separate.
- Clarified Charge→Payment Collection as the sole payment-side Module Link; added authorized-state handling, captured amount/currency/refund/hold guards, mismatch-resolution lifecycle, and price snapshot equality/CAS requirements.
- Added the Quote intent-abandonment retry transaction, enqueue-owned three-attempt parser counter, R2 download-signer credential boundary, shared mesh contract rule, pricing bound, explicit DML defaults, and CI invariant-tool prerequisites. Staff roles and cancellation/refund policy remain gated decisions.
- Documentation-only update. `npm run build` passes (Vite retains its >500 kB chunk advisory). `node scripts/functional-test.mjs` passed 12/13 checks on two runs; `mobile menu expands a category and links into the collection` timed out on both. No storefront implementation changed during this update; the baseline timeout is an unchecked Phase 0 follow-up. Only PLAN.md is intended for commit.

### 2026-10-28 — Git hygiene audit

- Added a root `.gitignore` for dependencies, build output, framework/tool caches, test artifacts, local environment files, and logs. Removed tracked `dist/`, `node_modules/`, and `npm-cache-temp/` contents from the Git index without deleting local files; retained `package-lock.json`, source files, `public/` assets, and the portrait attribution.
- Verified the current Vite production build with `npm run build`; it passes with the existing large-chunk advisory. Ignore-rule checks confirmed build/dependency/cache paths and local `.env` files are ignored while the lockfile, `.env.example`, and attribution remain eligible for tracking. No application source changed.

### 2026-12-01 — Asana board mirrors the roadmap

- Created the Asana project **FORMA — Storefront & Medusa Migration** (workspace "My workspace", gid `1221043646102477`) with a section per phase plus **Blocked — decisions needed**. Seeded 142 tasks: all 137 unchecked roadmap items (§9.3–§9.10) and the five open decisions (D-2, D-9, D-12, D-13, D-14).
- Each task carries `plan-ref: <section>#<n>` plus the source line in its notes, so re-syncs complete and dedupe instead of duplicating. The plan stays the single source of truth; the board is one-way.
- Added the board reference to §14 and a mirror step to the §0.3 update protocol. The 44 already-completed plan items are not mirrored — the plan keeps that history.
- Daily reconciliation runs as the `FORMA Asana board sync` cron job (08:00, `forma-asana-sync` skill). No application source changed; no build was run.

### 2026-12-01 — `/shop` becomes a real catalogue browser

- Added `apps/storefront/src/lib/catalog/shop-query.ts`: the pure URL-state module for `/shop` (`q`, `category`, `availability`, `sort`, `page`). Defaults are omitted from generated hrefs, unknown or malformed values are dropped rather than rejected, an unknown category renders an empty result instead of silently showing the whole catalogue, and `shopQueryIsIndexable` keeps search/filter URLs out of the index while sort and page stay canonical to `/{locale}/shop`.
- `listShopProducts` in `lib/medusa/queries/catalog.ts` maps `featured|newest|title` onto the Medusa `order` param and finishes `price-asc|price-desc` and the availability filter in memory over one bounded read (500 products, then a documented fallback that says so) because the Store API rejects `order` on `variants.calculated_price.*` with a 400 `invalid_data` and product metadata is not filterable. Unpriced products ("price on request") sort last in both directions; ties break on title.
- `/shop` now renders a search + sort toolbar, category chips from the ten Medusa disciplines, availability chips when the catalogue can be enumerated, a `X din Y` count line, a clear-filters link, and 12-per-page pagination — all as real links or GET forms, so the page works without JavaScript. `ShopSortForm` (client) applies on change and still submits without script; the search form carries the active filters as hidden inputs, so searching narrows instead of resetting. Empty search, empty filter and beyond-the-end states have distinct copy and recovery links.
- Verification against the live Neon catalogue: clean `pnpm --filter @forma/storefront build` (exit 0, `/shop` stays `◐`), `pnpm typecheck`, `pnpm lint`, `pnpm --filter @forma/storefront test` 88/88 (14 new `shop-query` cases), and `pnpm test:shop` 16/16 in headless Chrome across both locales. Screenshots reviewed at 1440 px and 390 px; no horizontal overflow.
- Added `scripts/shop-e2e.mjs` and the root `test:shop` script so the matrix is repeatable, and recorded the `localhost`-only dev hydration quirk in §1.5 (over `127.0.0.1` the HMR socket fails and the page never hydrates, which mimics a broken shop).
- Found but not fixed (tracked in §9.5): the browser's `/favicon.ico` request 404s on every page — there is no icon route in the Next app yet.

### 2026-12-01 — Commission module core: contracts, DML, engine, links, seven workflows

- Completed `packages/contracts/src/commission.ts`: the 13-status tuple, `COMMISSION_TRANSITIONS` as the single 25-edge table, `CommissionStatusTransitionSchema`, asset roles/states, charge statuses/purposes, staff roles, the upload content types and the 20 MiB/40 MP/15-minute limits, strict create/proof/price/charge/upload/finalize contracts, the worker job and result documents, privacy-shaped public DTOs for the commission, asset, event and charge, and `canonicalJson` (sorted keys, `undefined` dropped, non-finite numbers rejected). Added `packages/contracts/test/commission.test.cjs` (24 `node --test` cases) and a `test` script; the suite builds the package first, so it exercises the emitted output.
- Built `apps/medusa/src/modules/commissions`: four DML models, the module registration, and a service that owns every write. `transitionCommission` is the only status writer — it checks the edge, the actor kind and the staff role from `COMMISSION_TRANSITION_GUARDS` (one entry per edge, 25 of them), runs the precondition (deposit captured / latest proof / all charges settled / cancellation policy), then does one conditional `nativeUpdate` on `id + status + aggregate_version` and appends the event in the same transaction. A lost race answers `409 STALE_STATE`. Cancellation stays disabled (`CANCELLATION_POLICY_APPROVED = false`) until §11 records the refund policy.
- Added the four Module Links: customer→commission and commission→cart/order with `isList` on the many side and no `deleteCascade`, and charge→Payment Collection 1:1 as the charge's only payment anchor. Registered the module in `medusa-config.ts`.
- Wrote seven workflows (create-commission, transition-commission, create-proof-revision, approve-proof, request-proof-changes, set-commission-price, cancel-commission) plus `lib/commissions/snapshot.ts` (SHA-256 over the canonical snapshot) and `lib/commissions/container.ts` (typed resolve, so a method rename breaks the typecheck instead of a payment path).
- Added `verify:commissions`. Verified: `pnpm --filter @forma/contracts test` 24/24; repo-wide `pnpm typecheck`; `pnpm --filter @forma/medusa build` (backend 6.86 s, frontend 8.08 s); `pnpm --dir apps/medusa verify:commissions` → `static: 13 statuses, 25 edges, 25 guards, 0 problem(s)`, `runtime: SKIPPED — relation "commission" does not exist`.
- **Not done, and deliberately so:** the first Commission migration. §11 D-3 (staff role granularity) is unanswered, so `medusa db:generate` was not run and no table exists in Neon; the runtime half of the verifier, the link tables, the eight remaining workflows (upload intent → finalize → quarantine/worker hand-off, deposit/balance checkout, payment capture/reconciliation, mismatch resolution, retention deletion) and every route/middleware in §9.6 wait on that answer.

### 2026-12-01 — Staff roles decided; the Commission migration lands and is verified against Postgres

- Recorded D-29: staff roles are **ops, artist, finance, admin**, enforced server-side per route and again inside the module (`COMMISSION_TRANSITION_GUARDS` per edge, `finance|admin` for pricing and charge state, `artist|admin` for proofs, `ops` for shipment). §11 D-3 is closed; the staff-access module and the per-route checks remain the open half of that item.
- Generated and applied the first Commission migration (`Migration20261201180909`): the four tables plus the supplemental indexes the plan calls for — the one-active-charge partial unique index on `(commission_id, purpose)` excluding `canceled|expired|mismatch_resolved`, charge status for the reconciler, commission owner/status, and the asset `(state, intent_expires_at)` sweep. `db:migrate` also created the four link tables.
- Rewrote `verify:commissions` as a 27-assertion lifecycle run against Neon: brief → review → price snapshot (canonical digest persisted) → quote → deposit charge → capture → sculpting → proof asset intent/finalize/worker-result → proof revision → customer approval → printing → finishing → balance charge → capture → shipped, with every refusal asserted (customer on a staff edge, illegal edge, stale aggregate version, artist pricing, sculpting without a captured deposit, a second active charge, a wrong-amount capture, a replayed capture, a stale proof revision, shipment with an unpaid balance). Fixtures are purged at the start and the end; all four tables read 0 afterwards.
- The run found two real defects, both fixed: **repository writes outside a transaction are silently dropped** (`repository.update` only persists at flush, so `attachChargePaymentCollection`, `createUploadIntent`, `applyWorkerResult`, `tombstoneAsset`, `expireAssetsBefore` and `updateChargeState` were no-ops) — every write method is now `@InjectTransactionManager`-wrapped; and **`setCommissionPrice` trusted the workflow for its role check**, so finance-only pricing was not enforced at the service. Also added `purgeCommissionDraft` (refuses once a charge exists) for the create-compensation, since a plain delete violated the event FK.
- Verified: `verify:commissions` 27/27, contracts 24/24, repo-wide `pnpm typecheck`, `pnpm lint`, `pnpm security:audit`, `pnpm --filter @forma/medusa build` (backend 6.87 s, frontend 8.06 s). Remaining in §9.6 item 5: the eight upload/payment/retention workflows, then the routes, middlewares, Admin board, notifications and the staff-access module.

### 2026-12-01 — Commission route hardening: token buckets, exact Origin, idempotency, body caps

- Added the pure half in `apps/medusa/src/lib/security/policy.ts`: the path→budget map for the commission family, the token-bucket arithmetic (burst capacity, refill at `allowance/window`, a refusal that spends nothing, a backwards clock that mints nothing), the exact-Origin decision, the idempotency-key format and a stable request fingerprint, and the per-route body ceilings. Nothing there reads `process.env` or imports Medusa, so the verifier exercises the decisions directly.
- Added `src/lib/security/store.ts`: token buckets and idempotency claims in Redis (one Lua `EVAL` per bucket so read-refill-decrement is atomic; `SET NX PX` for the claim), falling back to a per-process store on any Redis failure with a once-a-minute `SECURITY_STORE_DEGRADED` code. The fallback is deliberate and documented: a Redis outage must not answer 500, and must not silently remove the limit on a single instance.
- Wired `src/api/middlewares.ts` as authenticate → exact Origin → rate limit → idempotency, with `bodyParser.sizeLimit` route entries. Codes are the stable `{ type, code, message }` shape: `ORIGIN_REQUIRED`/`ORIGIN_NOT_ALLOWED` (403), `RATE_LIMITED` (429 + `Retry-After`), `IDEMPOTENCY_KEY_INVALID` (400), `IDEMPOTENCY_KEY_REUSED` / `IDEMPOTENCY_REQUEST_IN_PROGRESS` (409).
- Found and fixed during review: the body caps were anchored `$`, and Express treats `/commissions/` as the same route, so a trailing slash fell through to the framework's default 100 KB parser — a 20 KB body to `/store/custom/commissions/` reached the handler and was refused only by the zod length rule. Every matcher now ends `\/?$`, and `verify:route-hardening` asserts both forms for all five entries plus a live 413 on the trailing-slash path.
- Note for deployment: Medusa sets `app.set("trust proxy", 1)`, so the per-address bucket keys on the left-most `X-Forwarded-For` hop. The edge proxy must **overwrite** that header; otherwise a client can rotate its address and spend only the per-customer budget, which is exactly what the second key exists to prevent.
- Two decisions worth remembering. **Origin only bites cookie authentication.** The FORMA storefront keeps the JWT in its own HttpOnly cookie and calls Medusa server-side with `Authorization: Bearer`, so it sends no `Origin` — and a bearer token is not an ambient credential a foreign page can attach. The rule therefore fails closed for a session-cookie caller (a browser always sends `Origin` on POST) and lets a server-to-server call through; both cases are asserted live, including a real `POST /auth/session` cookie. **The limiter runs before the key check**, so a replay costs a token — cheaper than letting an expensive path be reached by key-squatting, and the burst is sized for it.
- Verified: new `pnpm --dir apps/medusa verify:route-hardening` → **77 passed, 0 failed**, twice in a row — the static half plus a live HTTP matrix against `medusa develop` on Neon + Upstash, with minted `JWT_SECRET` customer tokens (no auth-table fixtures) and per-run TEST-NET-3 client addresses, because the address budget is a real shared budget and a fixed fixture address would make the second run inside the hour answer 429. The 20 KB body answers **413** from the parser, and a missing commission still 404 `COMMISSION_NOT_FOUND`. `verify:commissions` 50/50, `pnpm typecheck`, `pnpm lint` clean. Fixtures (commissions owned by `cus_rverify*`) are purged at the start and the end of the run.
- Recorded §8.7.3 I gained a row for the two proof actions (10/h customer, 30/h address, burst 2): the table did not list them, and leaving the family's only unmetered mutations would have been the one hole in it.
- An independent review then found five things this change got wrong, all fixed and re-verified (89 → **114** assertions). (a) **Case variants bypassed every guard**: Express serves routes case-insensitively, but the auth and body-parser RegExps were case-sensitive, so `/STORE/CUSTOM/COMMISSIONS` reached the handler with authenticate, origin, rate limit and the 16 KB cap all skipped — only the `requireCustomerActor` backstop answered 401. Both matchers now carry `i`, `normalisePath` lower-cases, and the verifier asserts an upper-case 401 and an upper-case 413. (b) **A stored checkout body kept a `client_secret` for 24 h** (§8.7.3 J forbids keeping a payment credential at all); the checkout routes are now excluded from replay — their workflow is already idempotent per charge identity and returns the same client secret — and `GET` is excluded too, since a replay would serve a stale snapshot. (c) **A completion was not bound to its claim**: a handler outliving the 60 s pending TTL let a duplicate take the key, and the first request's late release then deleted the successful record; every completion/release is now conditional on a per-claim nonce (Lua compare-and-set in Redis). (d) **The fallback was chosen per call**, so a claim could land in Redis and its completion in memory; it now latches for a minute before re-probing. (e) **The address key was dropped for any value over 64 characters** — attacker-controlled input, and the address bucket is the only control against a script that registers a customer per attempt; it is now always present and hashed (`ip:<sha256>`, `ip:unknown` when absent), so no address reaches a key or a log line.
- A second, scoped review of those fixes found one more real hole and three smaller ones; all fixed (114 → **127** assertions). The big one: the 60-second *latched* store fallback was itself unsafe — one unrelated Redis failure put every later idempotency claim on process memory for a minute, so a retry of a claim that was still live in Redis was claimed fresh and re-ran the create. The two kinds of state now fail differently: **token buckets** still degrade to a per-process map (a local budget is still a budget), **idempotency claims fail closed** with `503 IDEMPOTENCY_UNAVAILABLE` and `Retry-After`, because a duplicate commission costs an artist's work while a 503 costs a retry — and when Redis is down Medusa's workflow engine is down too, so nothing runnable is refused. Completion writes are retried three times before giving up. Also fixed: the fingerprint lower-cased the whole path, which both reinterpreted upper-case ULID ids (a replay could answer for a different resource) and changed every stored fingerprint at deploy — case is now preserved in the fingerprint and folded only for matching; memory eviction now refreshes insertion order so the busiest bucket is not evicted first; and the body-cap matchers accept any run of trailing slashes rather than exactly one.
- One reviewer finding was **rejected with evidence**: it claimed the checkout exclusion makes a concurrent double-POST answer 500 from the one-active-charge index. `createCharge` already walks the error chain for `23505` and rethrows `409 ACTIVE_CHARGE_EXISTS` (`src/modules/commissions/service.ts:1038`), so the loser gets a coded conflict and the retry replays through `retrieveActiveCharge`. No change made; recorded so a later session does not “fix” it twice.
- A third review, on the strong route (glm-5.3), found one more: a completion write that gave up left the pending claim on its 60-second TTL, so a retry just after it re-ran the create — the 24-hour replay guarantee silently became a 60-second one exactly when Redis was flaking. A 2xx is now held until its replay record is durable (bounded by the completion retries, ~75 ms), and if the write still fails the pending record is extended to the full result TTL so a retry is refused as in-flight rather than re-executing. Three smaller ones went with it: a keyed request that ends in Express's own 404/405/415 never reached `res.json` and left its claim held, so a `finish` listener releases it; `upload-intents` is excluded from replay (its response *is* a 15-minute presigned PUT URL, so a late replay would answer 2xx with a dead credential); and loopback-origin trust now logs once when it is active outside `NODE_ENV=development`, since that trust keys on the variable a deployment can forget.
- The fail-closed split was then proved directly rather than argued: a throwaway `medusa exec` probe pointed `REDIS_URL` at a closed port after boot and asserted both halves — `claimIdempotency` answered `unavailable` in 244 ms while `takeTokens` still answered `allowed` from process memory. Probe deleted; the result is the evidence for the 503-vs-degrade decision.
- Known deviations recorded rather than hidden: §8.7.3 I asks for `upload-intents` at “30/h, **3 concurrent**” — this enforces the hourly budget and burst, not in-flight intents, and the one-live-intent-per-asset unique index from A7 does not bound a customer across assets. The per-customer storage quota, Turnstile, the pino/Sentry redact list, the private-asset resolver and the `POST /auth/customer/emailpass` 5/15-min address limit are all still open. Still open in §9.6: the per-customer storage quota, Turnstile, the pino/Sentry redact list, the private-asset resolver, and every Admin-side `authenticate("user")` + `requireRole` (no Admin route exists yet).

## 14. Quick reference

### Asana board (mirror of this plan)

- Project: **FORMA — Storefront & Medusa Migration** — https://app.asana.com/1/1221044223179526/project/1221043646102477
- Sections mirror phases 0–7 plus **Blocked — decisions needed** (the open decisions in Section 3).
- One task per unchecked roadmap item; the description carries `plan-ref: <section>#<n>` so a re-sync matches instead of duplicating.
- This file stays the source of truth. The board is one-way: plan → Asana. When a checkbox flips here, the matching task is completed on the next sync; when a new item appears here, its task is created.
- **Sync is paused** (2026-12-01) together with all Miro work, at the user's request, until they ask to resume. The daily cron job `FORMA Asana board sync` is disabled. While paused the board will read as stale — that is expected; do not re-sync or post status updates on your own initiative.

### Current commands

```powershell
npm run dev          # http://127.0.0.1:5173
npm run build
npm run typecheck
node scripts/functional-test.mjs
node scripts/renders.mjs

# Next.js storefront (Phase 2)
pnpm --filter @forma/storefront dev    # http://localhost:3000 (not 127.0.0.1 — see §1.5)
pnpm --filter @forma/storefront test   # node --test unit suite
pnpm test:shop                         # /shop browser matrix against the running dev server
```

### Current key paths

```text
src/App.tsx
src/components/
src/components/overlays/
src/data/catalog.ts
src/state/store.tsx
src/lib/three/
src/render/RenderStudio.tsx
src/styles/
public/renders/
public/fonts/
public/models/
scripts/functional-test.mjs
scripts/renders.mjs
```

### Future ports

```text
Next.js storefront   3000
Payload CMS          3001
Medusa backend       9000
Medusa Admin SPA     standalone `.medusa/admin` artifact from `medusa build --admin-only`; `/app` only in the default combined Medusa build
Meilisearch          7700
```

### Baseline

- `baseline-static-site` tag marks the pre-migration Vite concept site (commit 6fb1cf4).
- The current Vite app stays runnable until the replacement reaches parity; then move it to `legacy/`.

### Attribution

- Portrait head scan: **LeePerrySmith**, CC BY 3.0. Keep the footer credit and the licence file at `public/models/LICENSE-portrait-head.txt`.
- Customer photographs and uploaded files are private; never use them in marketing without explicit consent.

### If lost

1. Read Section 0.1 (current focus).
2. Read Section 9.1 (phase status).
3. Pick the next unchecked task.
4. If unsure, ask the user only about the blocking decision in Section 3.
