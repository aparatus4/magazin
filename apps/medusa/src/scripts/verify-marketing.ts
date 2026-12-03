import { createHash, randomBytes } from "node:crypto"

import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import {
  MARKETING_CONSENT,
  SOURCE_PHOTO_CONSENT,
} from "../config/commission-consent"
import { resolveCommissions } from "../lib/commissions/container"
import {
  createCommissionCustomerLink,
  dismissCommissionCustomerLink,
} from "../lib/commissions/customer-link"
import { toAdminCommissionDto } from "../lib/commissions/admin-dto"
import { clearInjectedMediaServices, injectMediaServices } from "../lib/media"
import {
  injectMediaDownloadSigner,
  PREVIEW_URL_TTL_SECONDS,
} from "../lib/media/download-signer"
import { MediaResultSchema, type MediaResult } from "@forma/contracts/commission"
import {
  COMMISSION_OBJECT_PREFIX,
  planObjectReconciliation,
} from "../lib/media/object-existence"
import {
  createMemoryMediaQueue,
  createMemoryMediaStorage,
} from "../lib/media/testing"
import { createUploadIntentWorkflow } from "../workflows/commissions/create-upload-intent"
import { finalizeUploadWorkflow } from "../workflows/commissions/finalize-upload"
import { recordWorkerResultWorkflow } from "../workflows/commissions/record-worker-result"
import { deleteCommissionAssetWorkflow } from "../workflows/commissions/delete-commission-asset"
import { deleteExpiredAssetsWorkflow } from "../workflows/commissions/delete-expired-assets"
import { DELETE as withdrawConsentRoute } from "../api/store/custom/commissions/[id]/assets/[asset_id]/marketing-consent/route"
import { GET as galleryRoute } from "../api/store/custom/gallery/route"
import { GET as thumbnailRoute } from "../api/store/custom/gallery/[public_asset_id]/thumbnail/route"
import {
  COMMISSION_ADMIN_ROLE_ROUTES,
  COMMISSION_STORE_ROUTE_MATCHER,
  PUBLIC_GALLERY_ROUTE_MATCHER,
} from "../api/middlewares"
import { STAFF_ROUTE_ROLES } from "../lib/staff-access/policy"
import type { CommissionActor } from "../modules/commissions/service"

/* eslint-disable no-console */

/**
 * `pnpm --dir apps/medusa verify:marketing`
 *
 * The marketing-derivative gate end to end, against real `commission_asset`
 * rows and an in-memory private bucket (§9.6 item 2355, §11 D-39).
 *
 * What this proves, in the order the gate happens:
 *
 *  - finalize mints a `.webp` preview key in the same owner container and signs
 *    a quarantine PUT for it;
 *  - the worker's result carries that key into `preview_key`, and
 *    `public_derivative_key` stays null (the bug this item exists to fix);
 *  - publish refuses with no consent, an unsupported version, a non-available
 *    asset and a missing preview — each with a positive control beside it;
 *  - publish sets both keys and `marketing_published_at`, writes exactly one
 *    `asset_marketing_published` event, and is idempotent;
 *  - staff and customer withdrawal purge the object **before** clearing the
 *    row, and a second call is a no-op;
 *  - the public list excludes withdrawn, deleted and consented-but-unpublished
 *    rows; the thumbnail route answers one coded 404 and a 503 without a
 *    signer;
 *  - delete-on-request and the retention sweep purge the preview.
 *
 * Fixtures are prefixed `marketing-probe` and every row this script created is
 * deleted at the end, even when an assertion fails.
 */

const PHOTO = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64"
)
const PREVIEW = Buffer.from(
  "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEAAUAmJaQAA3AA/vuUAAA=",
  "base64"
)
const PREVIEW_SHA = createHash("sha256").update(PREVIEW).digest("hex")

const random = randomBytes(4).toString("hex")
const PREFIX = `marketing-probe-${random}`
const OWNER = `cus_marketing_probe_${random}`

const customer: CommissionActor = { kind: "customer", id: OWNER, roles: [] }
const ops: CommissionActor = { kind: "user", id: `user_probe_ops_${random}`, roles: ["ops"] }
const artist: CommissionActor = {
  kind: "user",
  id: `user_probe_artist_${random}`,
  roles: ["artist"],
}
const finance: CommissionActor = {
  kind: "user",
  id: `user_probe_finance_${random}`,
  roles: ["finance"],
}

type FakeResponse = {
  status: number
  headers: Record<string, string>
  json: any
  body: Buffer
}

function fakeResponse(): { res: any; out: FakeResponse } {
  const out: FakeResponse = { status: 200, headers: {}, json: null, body: Buffer.alloc(0) }
  const res: any = {
    status(code: number) {
      out.status = code
      return res
    },
    setHeader(name: string, value: string) {
      out.headers[name.toLowerCase()] = String(value)
      return res
    },
    json(payload: unknown) {
      out.json = payload
      out.body = Buffer.from(JSON.stringify(payload))
      out.headers["content-type"] = "application/json"
      return res
    },
    send(payload: unknown) {
      out.body = Buffer.from(payload as Uint8Array)
      return res
    },
  }
  return { res, out }
}

export default async function verifyMarketing({ container }: ExecArgs) {
  const failures: string[] = []
  let passes = 0

  const pass = (name: string) => {
    passes += 1
    console.log(`  ok   ${name}`)
  }
  const fail = (name: string, detail: string) => {
    failures.push(`${name}: ${detail}`)
    console.error(`  FAIL ${name}: ${detail}`)
  }
  const check = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn()
      pass(name)
    } catch (error) {
      fail(name, (error as Error).message.split("\n")[0])
    }
  }

  const knex = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any
  const service = resolveCommissions(container)

  /* ---------------------------------------------------------------- *
   * Static: the routes exist where they should and nowhere else
   * ---------------------------------------------------------------- */

  await check("the marketing routes are anchored, case-insensitive and not swallowed", async () => {
    const roleEntry = COMMISSION_ADMIN_ROLE_ROUTES.find(
      (route) => route.allowed === STAFF_ROUTE_ROLES.marketing
    )
    if (!roleEntry) throw new Error("no admin role entry for marketing")
    if (STAFF_ROUTE_ROLES.marketing.join(",") !== "ops,admin") {
      throw new Error(STAFF_ROUTE_ROLES.marketing.join(","))
    }
    const paths = [
      "/admin/custom/commissions/com_1/assets/asset_1/marketing",
      "/admin/custom/commissions/com_1/assets/asset_1/marketing/",
      "/ADMIN/CUSTOM/COMMISSIONS/com_1/ASSETS/asset_1/MARKETING",
    ]
    for (const path of paths) {
      if (!roleEntry.matcher.test(path)) throw new Error(`matcher misses ${path}`)
    }
    if (roleEntry.matcher.test("/admin/custom/commissions/com_1/marketing")) {
      throw new Error("matcher accepts a path without an asset")
    }
    // The public gallery is NOT behind customer authentication; the commission
    // matcher must not quietly cover it.
    if (COMMISSION_STORE_ROUTE_MATCHER.test("/store/custom/gallery")) {
      throw new Error("the commissions auth matcher swallows the gallery")
    }
    if (COMMISSION_STORE_ROUTE_MATCHER.test("/store/custom/gallery/abc/thumbnail")) {
      throw new Error("the commissions auth matcher swallows the thumbnail")
    }

    // And the gallery's own matcher reaches both public paths, in every shape
    // Express serves, while refusing a lookalike prefix.
    for (const path of [
      "/store/custom/gallery",
      "/store/custom/gallery/",
      "/store/custom/gallery/00000000-0000-4000-8000-000000000000/thumbnail",
      "/STORE/CUSTOM/GALLERY",
    ]) {
      if (!PUBLIC_GALLERY_ROUTE_MATCHER.test(path)) {
        throw new Error(`the gallery matcher misses ${path}`)
      }
    }
    if (PUBLIC_GALLERY_ROUTE_MATCHER.test("/store/custom/galleryXYZ")) {
      throw new Error("the gallery matcher accepts a lookalike prefix")
    }
  })

  /* ---------------------------------------------------------------- *
   * Fixtures
   * ---------------------------------------------------------------- */

  const memory = createMemoryMediaStorage()
  const queue = createMemoryMediaQueue()
  let signerCalls: { key: string; expiresInSeconds?: number }[] = []
  const fakeSigner = {
    async signGet(input: { key: string; expiresInSeconds?: number }) {
      signerCalls.push(input)
      return {
        url: `https://signed.example.test/get?key=${encodeURIComponent(input.key)}`,
        expiresAt: new Date(Date.now() + (input.expiresInSeconds ?? 300) * 1000),
      }
    },
  }

  injectMediaServices({
    storage: memory,
    queue,
    intentSecret: "verify-marketing-intent-secret-0123456789abcdef",
  })
  injectMediaDownloadSigner(fakeSigner)

  const commissionIds: string[] = []

  const newCommission = async (): Promise<{ id: string; publicIds: string[] }> => {
    const commission = await service.createCommission({
      owner_customer_id: OWNER,
      subject_type: "portrait",
      style_key: "classic",
      size_key: "medium",
      finish_key: "matte",
      consent_version: SOURCE_PHOTO_CONSENT.version,
      actor: customer,
    })
    commissionIds.push(commission.id)
    await createCommissionCustomerLink(container, commission.id, OWNER)
    return { id: commission.id, publicIds: [] }
  }

  type Settled = { assetId: string; publicAssetId: string; previewKey: string; jobId: string }

  /** intent → staged bytes → finalize → worker result, the production path. */
  const settleAsset = async (
    commissionId: string,
    options: { marketing: boolean; preview?: boolean }
  ): Promise<Settled> => {
    const intent = await createUploadIntentWorkflow(container).run({
      input: {
        commission_id: commissionId,
        actor: customer,
        request: {
          role: "source_photo",
          content_type: "image/png",
          display_filename: "front.png",
          claimed_byte_size: PHOTO.byteLength,
        },
        source_photo_consent: { consent_version: SOURCE_PHOTO_CONSENT.version },
        marketing_consent: options.marketing
          ? { consent_version: MARKETING_CONSENT.version }
          : null,
      },
      throwOnError: false,
    })
    if (!intent.result) {
      throw new Error((intent.errors?.[0]?.error as Error)?.message ?? "intent failed")
    }
    const assetId = intent.result.asset.id
    const row = await knex("commission_asset").select("*").where({ id: assetId }).first()
    memory.simulateBrowserUpload({
      key: row.staging_key,
      body: PHOTO,
      contentType: "image/png",
      intentToken: intent.result.intent.upload_token,
      claimedByteSize: PHOTO.byteLength,
    })

    const finalize = await finalizeUploadWorkflow(container).run({
      input: {
        commission_id: commissionId,
        asset_id: assetId,
        actor: customer,
        claim: { claimed_byte_size: PHOTO.byteLength },
      },
      throwOnError: false,
    })
    if (!finalize.result) {
      throw new Error((finalize.errors?.[0]?.error as Error)?.message ?? "finalize failed")
    }
    const measured = await service.retrieveAssetOrThrow(assetId)
    // `enqueue` returns the transport's id, which is not the job's own
    // `job_id` (both are random); the asset id is the stable join.
    const job = queue.jobs.find((entry) => entry.asset_id === assetId)
    if (!job) throw new Error("finalize enqueued no job")
    const previewKey = job.preview_put.key

    const withPreview = options.preview !== false
    if (withPreview) {
      await memory.put("quarantine", previewKey, PREVIEW, "image/webp")
    }

    if (!measured.sha256) throw new Error("finalize stored no digest")

    const document: MediaResult = MediaResultSchema.parse({
      schema_version: 1,
      result: "normalized",
      job_id: job.job_id,
      asset_id: assetId,
      kind: "source_photo",
      input_sha256: measured.sha256,
      normalizer_version: "1.0.0",
      scan: "clean",
      source: { format: "png", width: 1, height: 1, bytes: PHOTO.byteLength },
      preview: {
        format: "webp",
        width: 1,
        height: 1,
        bytes: PREVIEW.byteLength,
        sha256: PREVIEW_SHA,
      },
      preview_key: withPreview ? previewKey : null,
      exif_stripped: true,
      normalized_at: new Date().toISOString(),
    })

    const recorded = await recordWorkerResultWorkflow(container).run({
      input: { result: document },
      throwOnError: false,
    })
    if (!recorded.result) {
      throw new Error((recorded.errors?.[0]?.error as Error)?.message ?? "result failed")
    }

    const settled = await service.retrieveAssetOrThrow(assetId)
    return {
      assetId,
      publicAssetId: settled.public_asset_id,
      previewKey,
      jobId: job.job_id,
    }
  }

  const eventCount = async (commissionId: string, type: string): Promise<number> => {
    const rows = (await knex("commission_event")
      .where({ commission_id: commissionId, event_type: type })
      .count({ count: "*" })) as Array<{ count: string }>
    return Number(rows[0]?.count ?? 0)
  }

  /** An intent that was never finalized: state `intent`, no preview. */
  const intentOnlyAsset = async (
    commissionId: string,
    marketing: boolean
  ): Promise<{ assetId: string; publicAssetId: string }> => {
    const intent = await createUploadIntentWorkflow(container).run({
      input: {
        commission_id: commissionId,
        actor: customer,
        request: {
          role: "source_photo",
          content_type: "image/png",
          display_filename: "intent.png",
          claimed_byte_size: PHOTO.byteLength,
        },
        source_photo_consent: { consent_version: SOURCE_PHOTO_CONSENT.version },
        marketing_consent: marketing
          ? { consent_version: MARKETING_CONSENT.version }
          : null,
      },
      throwOnError: false,
    })
    if (!intent.result) throw new Error("intent failed")
    return {
      assetId: intent.result.asset.id,
      publicAssetId: intent.result.asset.public_asset_id,
    }
  }

  const expectCode = async (name: string, fn: () => Promise<unknown>, code: string) => {
    try {
      await fn()
    } catch (error) {
      const message = (error as Error).message
      if (message === code) return
      throw new Error(`${name}: got ${message}, expected ${code}`)
    }
    throw new Error(`${name}: no refusal`)
  }

  const main = await newCommission()
  const customerCase = await newCommission()
  const listCase = await newCommission()
  const retentionCase = await newCommission()

  try {
    /* -------------------------------------------------------------- *
     * Finalize mints the preview; the result carries it
     * -------------------------------------------------------------- */

    const primary = await settleAsset(main.id, { marketing: true })

    await check("finalize mints a sibling .webp preview key and signs a quarantine PUT", async () => {
      const signed = memory.signedQuarantinePuts.find(
        (entry) => entry.key === primary.previewKey
      )
      if (!signed) throw new Error("the preview PUT was never signed")
      if (signed.contentType !== "image/webp") throw new Error(signed.contentType)
      if (signed.expiresInSeconds !== 900) throw new Error(String(signed.expiresInSeconds))
      if (!primary.previewKey.endsWith(".webp")) throw new Error("not .webp")
      const job = queue.jobs.find((entry) => entry.job_id === primary.jobId)
      if (!job) throw new Error("job missing")
      if (job.preview_put.key !== primary.previewKey) throw new Error("job key differs")
      if (!job.preview_put.url.startsWith("mem://quarantine/")) {
        throw new Error("the job did not carry the signed URL")
      }
      // The derivative sits in its own namespace keyed by the opaque asset id,
      // so the signed URL a visitor follows cannot carry the commission id.
      if (!primary.previewKey.startsWith("v1/commissions/_previews/")) {
        throw new Error(`unexpected preview namespace: ${primary.previewKey}`)
      }
      if (primary.previewKey.includes(main.id)) {
        throw new Error("the preview key leaks the commission id")
      }
      if (!primary.previewKey.includes(`/${primary.publicAssetId}/`)) {
        throw new Error("the preview key does not name its own asset")
      }
    })

    await check("the worker result writes preview_key and leaves publication null", async () => {
      const row = await service.retrieveAssetOrThrow(primary.assetId)
      if (row.preview_key !== primary.previewKey) throw new Error("preview_key not stored")
      if (row.public_derivative_key !== null) {
        throw new Error("applyWorkerResult published the derivative")
      }
      if (row.marketing_published_at !== null) throw new Error("published_at set early")
      if (row.state !== "available") throw new Error(row.state)
    })

    /* -------------------------------------------------------------- *
     * Refusals, each beside the same fixture that succeeds
     * -------------------------------------------------------------- */

    const noConsent = await settleAsset(main.id, { marketing: false })
    await check("publish refuses an asset with no recorded consent", async () => {
      await expectCode(
        "no consent",
        () =>
          service.publishAssetForMarketing({
            asset_id: noConsent.assetId,
            commission_id: main.id,
            actor: ops,
          }),
        "MARKETING_CONSENT_REQUIRED"
      )
    })

    const unknownVersion = await settleAsset(main.id, { marketing: true })
    await knex("commission_asset")
      .where({ id: unknownVersion.assetId })
      .update({ marketing_consent_version: "promotion-1999-01" })
    await check("publish refuses an unsupported consent version", async () => {
      await expectCode(
        "unknown version",
        () =>
          service.publishAssetForMarketing({
            asset_id: unknownVersion.assetId,
            commission_id: main.id,
            actor: ops,
          }),
        "MARKETING_CONSENT_UNSUPPORTED"
      )
    })

    const noPreview = await settleAsset(main.id, { marketing: true, preview: false })
    await check("publish refuses an asset whose preview upload failed", async () => {
      const row = await service.retrieveAssetOrThrow(noPreview.assetId)
      if (row.preview_key !== null) throw new Error("a failed PUT still stored a key")
      await expectCode(
        "no preview",
        () =>
          service.publishAssetForMarketing({
            asset_id: noPreview.assetId,
            commission_id: main.id,
            actor: ops,
          }),
        "PREVIEW_UNAVAILABLE"
      )
    })

    const notAvailable = await intentOnlyAsset(main.id, true)
    await check("publish refuses an asset that is not available", async () => {
      await expectCode(
        "not available",
        () =>
          service.publishAssetForMarketing({
            asset_id: notAvailable.assetId,
            commission_id: main.id,
            actor: ops,
          }),
        "ASSET_NOT_AVAILABLE"
      )
    })

    await check("publish refuses a customer and an artist before anything is read", async () => {
      await expectCode(
        "customer",
        () =>
          service.publishAssetForMarketing({
            asset_id: primary.assetId,
            commission_id: main.id,
            actor: customer,
          }),
        "FORBIDDEN_ROLE"
      )
      await expectCode(
        "artist",
        () =>
          service.publishAssetForMarketing({
            asset_id: primary.assetId,
            commission_id: main.id,
            actor: artist,
          }),
        "FORBIDDEN_ROLE"
      )
    })

    /* -------------------------------------------------------------- *
     * The positive control: publish, idempotency, admin DTO
     * -------------------------------------------------------------- */

    await check("ops publishes: both keys equal, published_at set, one event", async () => {
      const published = await service.publishAssetForMarketing({
        asset_id: primary.assetId,
        commission_id: main.id,
        display_name: "  A portrait in clay  ",
        actor: ops,
      })
      if (published.public_derivative_key !== primary.previewKey) {
        throw new Error("public derivative is not the preview")
      }
      if (published.preview_key !== primary.previewKey) throw new Error("preview key lost")
      if (!published.marketing_published_at) throw new Error("published_at missing")
      if (published.marketing_display_name !== "A portrait in clay") {
        throw new Error(`display name ${published.marketing_display_name}`)
      }
      if ((await eventCount(main.id, "asset_marketing_published")) !== 1) {
        throw new Error("not exactly one publish event")
      }
      const [event] = await knex("commission_event")
        .where({ commission_id: main.id, event_type: "asset_marketing_published" })
        .select("*")
      if (event.actor_type !== "user" || event.actor_id !== ops.id) {
        throw new Error("the event does not name the staff user")
      }
      if ((event.private_note ?? "").includes(primary.previewKey)) {
        throw new Error("the event leaked an object key")
      }
      if (!(event.private_note ?? "").includes(primary.publicAssetId)) {
        throw new Error("the event does not name the public asset id")
      }
    })

    await check("re-publishing is idempotent and writes no second event", async () => {
      const again = await service.publishAssetForMarketing({
        asset_id: primary.assetId,
        commission_id: main.id,
        display_name: "ignored on replay",
        actor: ops,
      })
      if (again.public_derivative_key !== primary.previewKey) throw new Error("row changed")
      if (again.marketing_display_name !== "A portrait in clay") {
        throw new Error("a replay overwrote the attribution")
      }
      if ((await eventCount(main.id, "asset_marketing_published")) !== 1) {
        throw new Error("a second publish event was written")
      }
    })

    await check("the admin DTO exposes publication state and preview_available", async () => {
      const assets = await service.listAssets(main.id)
      const dto = toAdminCommissionDto(
        await service.retrieveCommissionOrThrow(main.id),
        assets,
        await service.listCommissionEventsFor(main.id),
        await service.listChargesFor(main.id)
      )
      const projected = dto.assets.find((asset) => asset.id === primary.assetId)
      if (!projected) throw new Error("asset missing from the DTO")
      if (projected.preview_available !== true) throw new Error("preview_available false")
      if (!projected.marketing_published_at) throw new Error("published_at missing")
      if (projected.marketing_display_name !== "A portrait in clay") {
        throw new Error("display name missing")
      }
      if (JSON.stringify(dto).includes(primary.previewKey)) {
        throw new Error("the DTO leaked an object key")
      }
      const missingPreview = dto.assets.find((asset) => asset.id === noPreview.assetId)
      if (missingPreview?.preview_available !== false) {
        throw new Error("preview_available true without a preview")
      }
    })

    /* -------------------------------------------------------------- *
     * Withdrawal
     * -------------------------------------------------------------- */

    await check("a staff takedown clears the publication and keeps the derivative", async () => {
      const withdrawn = await service.withdrawAssetMarketingWithStaff({
        asset_id: primary.assetId,
        commission_id: main.id,
        actor: ops,
      })
      // Editorial takedown, not revocation (D-39): the bytes stay, so the same
      // consented asset can be published again and nothing is left dangling.
      if (!(await memory.head("quarantine", primary.previewKey))) {
        throw new Error("the private preview was deleted by a takedown")
      }
      if (withdrawn.public_derivative_key !== null) throw new Error("public key not cleared")
      if (withdrawn.marketing_published_at !== null) throw new Error("published_at not cleared")
      if (withdrawn.marketing_display_name !== null) throw new Error("name not cleared")
      if (withdrawn.preview_key !== primary.previewKey) {
        throw new Error("the preview key was cleared by a takedown")
      }
      if (withdrawn.marketing_consent_version !== MARKETING_CONSENT.version) {
        throw new Error("staff withdrawal changed the consent record")
      }
      if ((await eventCount(main.id, "asset_marketing_withdrawn")) !== 1) {
        throw new Error("not exactly one withdrawal event")
      }
    })

    await check("a second staff withdrawal is a no-op with no event", async () => {
      const again = await service.withdrawAssetMarketingWithStaff({
        asset_id: primary.assetId,
        commission_id: main.id,
        actor: ops,
      })
      if (again.public_derivative_key !== null) throw new Error("row changed")
      if ((await eventCount(main.id, "asset_marketing_withdrawn")) !== 1) {
        throw new Error("a second withdrawal event was written")
      }
    })

    await check("a taken-down asset can be published again without new consent", async () => {
      const republished = await service.publishAssetForMarketing({
        asset_id: primary.assetId,
        commission_id: main.id,
        actor: ops,
        display_name: "Republished",
      })
      if (republished.public_derivative_key !== primary.previewKey) {
        throw new Error("republish did not restore the publication")
      }
      if (republished.marketing_display_name !== "Republished") {
        throw new Error("republish did not take the new display name")
      }
      if ((await eventCount(main.id, "asset_marketing_published")) !== 2) {
        throw new Error("republish did not write its own event")
      }
      // Leave the row withdrawn: the later assertions read a private asset.
      const second = await service.withdrawAssetMarketingWithStaff({
        asset_id: primary.assetId,
        commission_id: main.id,
        actor: ops,
      })
      if (second.public_derivative_key !== null) throw new Error("final takedown failed")
      if ((await eventCount(main.id, "asset_marketing_withdrawn")) !== 2) {
        throw new Error("the republished row wrote no second takedown event")
      }
    })

    const customerAsset = await settleAsset(customerCase.id, { marketing: true })

    await check("the owning customer withdraws consent and the publication together", async () => {
      await service.publishAssetForMarketing({
        asset_id: customerAsset.assetId,
        commission_id: customerCase.id,
        actor: ops,
      })
      if ((await eventCount(customerCase.id, "asset_marketing_published")) !== 1) {
        throw new Error("fixture was not published")
      }

      const withdrawn = await service.withdrawMarketingConsentForCustomer({
        asset_id: customerAsset.assetId,
        commission_id: customerCase.id,
        actor: customer,
        purgeObject: async (key) => await memory.purge("quarantine", key),
      })
      if (await memory.head("quarantine", customerAsset.previewKey)) {
        throw new Error("the object survived the customer withdrawal")
      }
      if (withdrawn.marketing_consent_version !== null) throw new Error("consent not cleared")
      if (withdrawn.marketing_consent_at !== null) throw new Error("consent_at not cleared")
      if (withdrawn.public_derivative_key !== null) throw new Error("public key not cleared")
      if (withdrawn.marketing_published_at !== null) throw new Error("published_at not cleared")
      if (withdrawn.preview_key !== null) throw new Error("the preview key outlived its bytes")

      const [event] = await knex("commission_event")
        .where({ commission_id: customerCase.id, event_type: "asset_marketing_withdrawn" })
        .select("*")
      if (!event) throw new Error("no withdrawal event")
      if (event.actor_type !== "customer" || event.actor_id !== OWNER) {
        throw new Error("the event does not name the customer")
      }
    })

    await check("a second customer withdrawal answers success and writes no event", async () => {
      const again = await service.withdrawMarketingConsentForCustomer({
        asset_id: customerAsset.assetId,
        commission_id: customerCase.id,
        actor: customer,
        purgeObject: async () => {
          throw new Error("a no-op must not purge")
        },
      })
      if (again.public_derivative_key !== null) throw new Error("row changed")
      if ((await eventCount(customerCase.id, "asset_marketing_withdrawn")) !== 1) {
        throw new Error("a second withdrawal event was written")
      }
    })

    const unpublishedConsent = await settleAsset(customerCase.id, { marketing: true })

    await check("withdrawing consent on an unpublished asset keeps the private preview", async () => {
      let purges = 0
      const withdrawnRow = await service.withdrawMarketingConsentForCustomer({
        asset_id: unpublishedConsent.assetId,
        commission_id: customerCase.id,
        actor: customer,
        purgeObject: async () => {
          purges += 1
          return 0
        },
      })
      if (purges !== 0) throw new Error("an unpublished preview was purged")
      if (!(await memory.head("quarantine", unpublishedConsent.previewKey))) {
        throw new Error("the private preview was deleted with the permission")
      }
      if (withdrawnRow.marketing_consent_version !== null) throw new Error("consent not cleared")
      if (withdrawnRow.public_derivative_key !== null) throw new Error("a publication appeared")
    })

    await check("the consent route is owner+link scoped and uniform-404 on a stranger", async () => {
      const routeResponse = async (input: {
        commissionId: string
        assetId: string
        actorId: string
      }) => {
        const { res, out } = fakeResponse()
        const req: any = {
          params: { id: input.commissionId, asset_id: input.assetId },
          auth_context: { actor_id: input.actorId, actor_type: "customer" },
          scope: container,
        }
        await withdrawConsentRoute(req, res)
        return out
      }

      const foreign = await routeResponse({
        commissionId: customerCase.id,
        assetId: customerAsset.assetId,
        actorId: `cus_probe_other_${random}`,
      })
      if (foreign.status !== 404) throw new Error(String(foreign.status))
      if ((foreign.json as any).code !== "ASSET_NOT_FOUND") {
        throw new Error(String((foreign.json as any).code))
      }
      const missing = await routeResponse({
        commissionId: customerCase.id,
        assetId: "cmasset_probe_missing",
        actorId: OWNER,
      })
      if (!missing.body.equals(foreign.body)) {
        throw new Error("the two refusals differ byte for byte")
      }
    })

    /* -------------------------------------------------------------- *
     * The public list and the thumbnail
     * -------------------------------------------------------------- */

    const published = await settleAsset(listCase.id, { marketing: true })
    const withdrawn = await settleAsset(listCase.id, { marketing: true })
    const deleted = await settleAsset(listCase.id, { marketing: true })
    const unpublished = await settleAsset(listCase.id, { marketing: true })

    await service.publishAssetForMarketing({
      asset_id: published.assetId,
      commission_id: listCase.id,
      actor: ops,
    })
    await service.publishAssetForMarketing({
      asset_id: withdrawn.assetId,
      commission_id: listCase.id,
      actor: ops,
    })
    await service.withdrawAssetMarketingWithStaff({
      asset_id: withdrawn.assetId,
      commission_id: listCase.id,
      actor: ops,
    })
    await service.publishAssetForMarketing({
      asset_id: deleted.assetId,
      commission_id: listCase.id,
      actor: ops,
    })
    await deleteCommissionAssetWorkflow(container).run({
      input: {
        commission_id: listCase.id,
        asset_id: deleted.assetId,
        actor: customer,
      },
      throwOnError: false,
    })

    await check("the public list excludes withdrawn, deleted and unpublished rows", async () => {
      const rows = await service.listPublishedMarketingAssets(60)
      if (rows.length > 60) throw new Error(`listed ${rows.length}`)
      const ids = new Set(rows.map((row) => row.public_asset_id))
      if (!ids.has(published.publicAssetId)) throw new Error("the published row is missing")
      if (ids.has(withdrawn.publicAssetId)) throw new Error("a withdrawn row is listed")
      if (ids.has(deleted.publicAssetId)) throw new Error("a deleted row is listed")
      if (ids.has(unpublished.publicAssetId)) throw new Error("an unpublished row is listed")

      const listResponse = await (async () => {
        const { res, out } = fakeResponse()
        await galleryRoute({ scope: container } as any, res)
        return out
      })()
      if (listResponse.status !== 200) throw new Error(String(listResponse.status))
      const items = (listResponse.json as any).items as any[]
      if (items.length > 60) throw new Error(`route listed ${items.length}`)
      const item = items.find((entry) => entry.public_asset_id === published.publicAssetId)
      if (!item) throw new Error("the route omitted the published row")
      const allowed = ["public_asset_id", "display_name", "published_at", "role", "content_type"]
      for (const key of Object.keys(item)) {
        if (!allowed.includes(key)) throw new Error(`anonymous field leaked: ${key}`)
      }
      if (JSON.stringify(listResponse.json).includes(published.previewKey)) {
        throw new Error("the gallery exposed an object key")
      }
    })

    await check("the thumbnail route signs the published derivative for 300 s", async () => {
      signerCalls = []
      const { res, out } = fakeResponse()
      await thumbnailRoute(
        { params: { public_asset_id: published.publicAssetId }, scope: container } as any,
        res
      )
      if (out.status !== 200) throw new Error(JSON.stringify(out.json))
      if (signerCalls.length !== 1) throw new Error(`signed ${signerCalls.length} times`)
      if (signerCalls[0].key !== published.previewKey) throw new Error("signed the wrong object")
      if (signerCalls[0].expiresInSeconds !== PREVIEW_URL_TTL_SECONDS) {
        throw new Error(String(signerCalls[0].expiresInSeconds))
      }
      // The served bytes are the worker's WebP derivative, not the source upload.
      if ((out.json as any).content_type !== "image/webp") throw new Error("content type")
      if (!(out.json as any).expires_at) throw new Error("expires_at missing")
    })

    await check("the thumbnail route answers one coded 404 for unknown and unpublished ids", async () => {
      const call = async (publicAssetId: string) => {
        const { res, out } = fakeResponse()
        await thumbnailRoute({ params: { public_asset_id: publicAssetId }, scope: container } as any, res)
        return out
      }
      const unknown = await call("00000000-0000-4000-8000-000000000000")
      const unpublishedResponse = await call(unpublished.publicAssetId)
      const withdrawnResponse = await call(withdrawn.publicAssetId)
      for (const response of [unknown, unpublishedResponse, withdrawnResponse]) {
        if (response.status !== 404) throw new Error(String(response.status))
        if ((response.json as any).code !== "ASSET_NOT_FOUND") {
          throw new Error(String((response.json as any).code))
        }
      }
      if (!unknown.body.equals(unpublishedResponse.body)) {
        throw new Error("unknown and unpublished differ")
      }
      if (!unpublishedResponse.body.equals(withdrawnResponse.body)) {
        throw new Error("unpublished and withdrawn differ")
      }
    })

    await check("the thumbnail route answers 503 MEDIA_NOT_CONFIGURED without a signer", async () => {
      const signerEnv = [
        "R2_PRIVATE_ENDPOINT",
        "R2_UPLOAD_QUARANTINE_BUCKET",
        "R2_DOWNLOAD_SIGNER_ACCESS_KEY_ID",
        "R2_DOWNLOAD_SIGNER_SECRET_ACCESS_KEY",
      ] as const
      const saved = signerEnv.map((key) => [key, process.env[key]] as const)
      for (const key of signerEnv) delete process.env[key]
      injectMediaDownloadSigner(null)
      try {
        const { res, out } = fakeResponse()
        await thumbnailRoute(
          { params: { public_asset_id: published.publicAssetId }, scope: container } as any,
          res
        )
        if (out.status !== 503) throw new Error(String(out.status))
        if ((out.json as any).code !== "MEDIA_NOT_CONFIGURED") {
          throw new Error(String((out.json as any).code))
        }
      } finally {
        for (const [key, value] of saved) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
        injectMediaDownloadSigner(fakeSigner)
      }
    })

    /* -------------------------------------------------------------- *
     * Delete-on-request and retention purge the preview
     * -------------------------------------------------------------- */

    const deletedCase = await settleAsset(listCase.id, { marketing: true })

    await check("delete-on-request purges the preview and tombstones the row", async () => {
      if (!(await memory.head("quarantine", deletedCase.previewKey))) {
        throw new Error("the preview was never stored")
      }
      const { result } = await deleteCommissionAssetWorkflow(container).run({
        input: {
          commission_id: listCase.id,
          asset_id: deletedCase.assetId,
          actor: customer,
        },
        throwOnError: false,
      })
      if (!result) throw new Error("delete did not run")
      if (await memory.head("quarantine", deletedCase.previewKey)) {
        throw new Error("the preview survived the deletion")
      }
      const row = await service.retrieveAssetOrThrow(deletedCase.assetId)
      if (row.state !== "deleted") throw new Error(row.state)
      if (row.preview_key !== null) throw new Error("preview_key survived")
    })

    await check("the retention sweep purges the preview", async () => {
      const retainAsset = await settleAsset(retentionCase.id, { marketing: false })
      if (!(await memory.head("quarantine", retainAsset.previewKey))) {
        throw new Error("the preview was never stored")
      }

      // Terminal now, so the 30-day clock starts. The asset carries no
      // promotional consent, so the deadline is stamped rather than null.
      const cancelled = await service.transitionCommission({
        id: retentionCase.id,
        expected_status: "brief_received",
        expected_aggregate_version: 1,
        to_status: "cancelled",
        actor: finance,
        reason: `retention probe ${PREFIX}`,
      })
      if (!cancelled.commission.retention_deadline) {
        throw new Error("no retention deadline stamped")
      }

      const cutoff = new Date(cancelled.commission.retention_deadline.getTime() + 1000)
      const due = await service.listCommissionsDueForRetention(cutoff, 500)
      const foreign = due.filter((commission) => !commissionIds.includes(commission.id))
      if (foreign.length > 0) {
        // Refuse to sweep other people's rows: this probe must never be the
        // reason a live commission loses its photographs.
        throw new Error(`refusing to sweep ${foreign.length} unrelated commission(s)`)
      }

      const { result, errors } = await deleteExpiredAssetsWorkflow(container).run({
        input: {
          cutoff: new Date("2000-01-01T00:00:00.000Z"),
          retention_cutoff: cutoff,
        },
        throwOnError: false,
      })
      if (!result) {
        throw new Error((errors?.[0]?.error as Error)?.message ?? "retention failed")
      }
      if (result.retention_assets < 1) throw new Error("the retention step retired nothing")
      if (await memory.head("quarantine", retainAsset.previewKey)) {
        throw new Error("the preview survived the sweep")
      }
      const row = await service.retrieveAssetOrThrow(retainAsset.assetId)
      if (row.state !== "deleted") throw new Error(row.state)
      if (row.preview_key !== null) throw new Error("preview_key survived")
      if (await eventCount(retentionCase.id, "asset_marketing_published")) {
        throw new Error("retention published something")
      }
    })

    await check("the object plan references preview_key in the quarantine bucket", async () => {
      const key = `${COMMISSION_OBJECT_PREFIX}${main.id}/00000000-0000-4000-8000-000000000001/preview.webp`
      const report = planObjectReconciliation({
        assets: [
          {
            id: "asset_probe_preview",
            state: "available",
            staging_key: null,
            quarantine_key: null,
            object_key: null,
            preview_key: key,
            public_derivative_key: null,
            intent_expires_at: null,
          },
        ],
        objects: { staging: [], quarantine: [{ key, byteSize: 8 }] },
        now: new Date("2026-12-02T12:00:00.000Z"),
      })
      if (report.orphans.length !== 0) throw new Error("the preview was reported as an orphan")
      if (!report.safe) throw new Error("a referenced preview made the pair unsafe")
    })
  } finally {
    /* -------------------------------------------------------------- *
     * Cleanup: every row this script created
     * -------------------------------------------------------------- */
    injectMediaDownloadSigner(null)
    clearInjectedMediaServices()
    memory.reset()

    for (const commissionId of commissionIds) {
      try {
        await dismissCommissionCustomerLink(container, commissionId, OWNER)
      } catch {
        // A fixture without a link (or an already-dismissed one) is fine.
      }
      try {
        await service.purgeCommissionDraft(commissionId)
      } catch (error) {
        fail(
          `cleanup ${commissionId}`,
          (error as Error).message.split("\n")[0]
        )
      }
    }

    const left = (await knex("commission")
      .whereIn("id", commissionIds.length > 0 ? commissionIds : ["none"])
      .count({ count: "*" })) as Array<{ count: string }>
    if (Number(left[0]?.count ?? 0) !== 0) {
      fail("cleanup", `${left[0]?.count} fixture commission(s) left`)
    }
  }

  console.log(`\n${passes} passed, ${failures.length} failed`)
  if (failures.length > 0) {
    for (const failure of failures) console.error(`FAIL ${failure}`)
    throw new Error(`verify:marketing found ${failures.length} problem(s)`)
  }
  console.log("verify:marketing OK")
}
