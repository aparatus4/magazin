import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACCEPTED_UPLOAD_TYPES,
  COMMISSION_JOURNEY,
  COMMISSION_OPTIONS,
  MAX_SOURCE_PHOTOS,
  MAX_UPLOAD_BYTES,
  NO_PLINTH,
  PORTRAIT_CONSENT_VERSION,
  canDeleteSourcePhoto,
  canWithdrawMarketingConsent,
  chargeNeedsPayment,
  chargeSettled,
  checkUploadCandidate,
  commissionCustomerActions,
  commissionErrorKey,
  commissionJourneyStep,
  commissionStatusKey,
  commissionStatusTone,
  currentProofAsset,
  findCharge,
  isAcceptedUploadType,
  isCommissionId,
  isCommissionOption,
  isPrivateAssetModule,
  isPublicAssetId,
  privateAssetPath,
  proofPreviewPath,
  sourcePhotoAssets,
} from "../src/lib/commissions/policy.ts";
import { COMMISSION_STATUSES } from "@forma/contracts/commission";

const charge = (purpose, status, extra = {}) => ({
  id: `charge_${purpose}_${status}`,
  purpose,
  status,
  amount_minor: 1000,
  currency_code: "ron",
  paid_at: null,
  ...extra,
});

const base = (overrides = {}) => ({
  status: "brief_received",
  pricing: null,
  charges: [],
  proof_revision: 0,
  assets: [],
  ...overrides,
});

test("every contract status has copy and a tone", () => {
  for (const status of COMMISSION_STATUSES) {
    assert.equal(typeof commissionStatusKey(status), "string");
    assert.match(commissionStatusKey(status), /^status[A-Z]/);
    assert.ok(
      ["neutral", "active", "attention", "done", "muted"].includes(
        commissionStatusTone(status),
      ),
      `${status} has no tone`,
    );
  }
});

test("the journey rail holds every stage, and changes_requested maps onto the proof stage", () => {
  assert.equal(COMMISSION_JOURNEY.length, 11);
  assert.equal(commissionJourneyStep("brief_received"), 0);
  assert.equal(commissionJourneyStep("shipped"), 10);
  assert.equal(commissionJourneyStep("changes_requested"), commissionJourneyStep("proof_sent"));
  assert.equal(commissionJourneyStep("cancelled"), -1);
});

test("a fresh brief offers no payment and no proof decision", () => {
  const actions = commissionCustomerActions(base());
  assert.deepEqual(actions, {
    canUploadPhotos: true,
    canApproveProof: false,
    canRequestChanges: false,
    canPayDeposit: false,
    canPayBalance: false,
  });
});

test("the deposit is offered only while it is unpaid, and withdrawn once captured", () => {
  const pricing = {
    schema_version: 1,
    pricing_version: "v1",
    currency_code: "ron",
    total_minor: 100000,
    deposit_minor: 50000,
    balance_minor: 50000,
  };

  assert.equal(
    commissionCustomerActions(base({ status: "deposit_pending", pricing })).canPayDeposit,
    true,
  );
  assert.equal(
    commissionCustomerActions(
      base({ status: "deposit_pending", pricing, charges: [charge("deposit", "requires_payment")] }),
    ).canPayDeposit,
    true,
  );
  assert.equal(
    commissionCustomerActions(
      base({ status: "deposit_pending", pricing, charges: [charge("deposit", "captured")] }),
    ).canPayDeposit,
    false,
  );
  // A mismatch is finance's: the customer must not be invited to pay again.
  assert.equal(
    commissionCustomerActions(
      base({ status: "deposit_pending", pricing, charges: [charge("deposit", "mismatch")] }),
    ).canPayDeposit,
    false,
  );
  // An unpriced commission cannot check out even in the right status.
  assert.equal(
    commissionCustomerActions(base({ status: "deposit_pending" })).canPayDeposit,
    false,
  );
});

test("the balance is never offered before its status", () => {
  const pricing = {
    schema_version: 1,
    pricing_version: "v1",
    currency_code: "ron",
    total_minor: 100000,
    deposit_minor: 50000,
    balance_minor: 50000,
  };
  assert.equal(
    commissionCustomerActions(base({ status: "finishing", pricing })).canPayBalance,
    false,
  );
  assert.equal(
    commissionCustomerActions(base({ status: "balance_pending", pricing })).canPayBalance,
    true,
  );
});

test("proof actions appear only on proof_sent with a real revision", () => {
  assert.equal(
    commissionCustomerActions(base({ status: "proof_sent", proof_revision: 0 })).canApproveProof,
    false,
  );
  const ready = commissionCustomerActions(base({ status: "proof_sent", proof_revision: 2 }));
  assert.equal(ready.canApproveProof, true);
  assert.equal(ready.canRequestChanges, true);
  assert.equal(ready.canUploadPhotos, true);
});

test("uploads close once the piece ships", () => {
  assert.equal(commissionCustomerActions(base({ status: "shipped" })).canUploadPhotos, false);
  assert.equal(commissionCustomerActions(base({ status: "cancelled" })).canUploadPhotos, false);
});

test("charge state helpers agree with the contract's settled set", () => {
  assert.equal(chargeNeedsPayment(charge("deposit", "processing")), true);
  assert.equal(chargeNeedsPayment(charge("deposit", "captured")), false);
  assert.equal(chargeSettled(charge("deposit", "captured")), true);
  assert.equal(chargeSettled(charge("deposit", "partially_refunded")), true);
  assert.equal(chargeSettled(charge("deposit", "refunded")), true);
  assert.equal(chargeSettled(charge("deposit", "requires_payment")), false);
});

test("the newest charge of a purpose wins", () => {
  const old = charge("deposit", "canceled");
  const current = charge("deposit", "requires_payment");
  assert.equal(findCharge([old, current], "deposit").id, current.id);
  assert.equal(findCharge([], "balance"), null);
});

test("the current proof is the newest available proof asset", () => {
  const commission = {
    assets: [
      { id: "a1", role: "proof", state: "available", created_at: "2026-12-01T10:00:00.000Z" },
      { id: "a2", role: "proof", state: "available", created_at: "2026-12-02T10:00:00.000Z" },
      { id: "a3", role: "proof", state: "rejected", created_at: "2026-12-03T10:00:00.000Z" },
      { id: "p1", role: "source_photo", state: "available", created_at: "2026-12-04T10:00:00.000Z" },
      { id: "p2", role: "source_photo", state: "intent", created_at: "2026-12-05T10:00:00.000Z" },
      { id: "p3", role: "source_photo", state: "expired", created_at: "2026-12-06T10:00:00.000Z" },
    ],
  };
  assert.equal(currentProofAsset(commission).id, "a2");
  assert.equal(currentProofAsset({ assets: [] }), null);
  // A reserved-but-never-uploaded intent and an expired one are not photographs.
  assert.deepEqual(
    sourcePhotoAssets(commission).map((asset) => asset.id),
    ["p1"],
  );
});

test("upload candidates are refused before an intent is minted", () => {
  const ok = { type: "image/jpeg", size: 1024, name: "portret.jpg" };
  assert.equal(checkUploadCandidate(ok, 0, MAX_SOURCE_PHOTOS), null);
  assert.equal(checkUploadCandidate({ ...ok, type: "image/gif" }, 0, 5), "type");
  assert.equal(checkUploadCandidate({ ...ok, size: MAX_UPLOAD_BYTES + 1 }, 0, 5), "size");
  assert.equal(checkUploadCandidate({ ...ok, size: 0 }, 0, 5), "empty");
  assert.equal(checkUploadCandidate({ ...ok, name: "x".repeat(181) }, 0, 5), "filename");
  assert.equal(checkUploadCandidate(ok, MAX_SOURCE_PHOTOS, MAX_SOURCE_PHOTOS), "count");
  assert.deepEqual([...ACCEPTED_UPLOAD_TYPES], ["image/jpeg", "image/png", "image/webp"]);
});

test("option keys are an allowlist, and an absent plinth is legal", () => {
  assert.equal(isCommissionOption("size", "24"), true);
  assert.equal(isCommissionOption("size", "99"), false);
  assert.equal(isCommissionOption("subject", "solo"), true);
  assert.equal(isCommissionOption("plinth", NO_PLINTH), false);
  assert.equal(COMMISSION_OPTIONS.size.length, 3);
});

test("commission ids are path-safe and nothing else is", () => {
  assert.equal(isCommissionId("commission_01ABCDEF"), true);
  assert.equal(isCommissionId("../etc/passwd"), false);
  assert.equal(isCommissionId("commission/../x"), false);
  assert.equal(isCommissionId(""), false);
  assert.equal(isCommissionId(null), false);
});

test("refusals map to copy keys, never to raw server text", () => {
  assert.equal(commissionErrorKey("MEDIA_NOT_CONFIGURED"), "errorUploadUnavailable");
  // The server prefixes the stable code to the env detail it refuses on.
  assert.equal(
    commissionErrorKey("MEDIA_NOT_CONFIGURED: missing R2_PRIVATE_ENDPOINT"),
    "errorUploadUnavailable",
  );
  assert.equal(commissionErrorKey("UPLOAD_NOT_ALLOWED_IN_SHIPPED"), "errorUploadClosed");
  assert.equal(commissionErrorKey("STALE_PROOF"), "errorStaleProof");
  assert.equal(commissionErrorKey("COMMISSION_NOT_FOUND"), "errorNotFound");
  assert.equal(commissionErrorKey("SOMETHING_NEW"), "errorGeneric");
  assert.equal(commissionErrorKey(null), "errorGeneric");
});

test("the consent version is a stable non-empty tag", () => {
  assert.match(PORTRAIT_CONSENT_VERSION, /^[a-z0-9-]+$/);
});

test("private asset delivery accepts only an opaque public id and a known module", () => {
  const id = "0f3b8c1e-5a64-4b8e-9a51-6f0f0d5f1a2b";
  assert.equal(isPublicAssetId(id), true);
  assert.equal(privateAssetPath("commissions", id), `/api/private/commissions/${id}`);

  // Anything that is not a UUID is refused before it can become a path segment:
  // a storage key, a traversal, a filename, a parent id.
  for (const bad of [
    "v1/commissions/cus_1/asset/nonce.png",
    "../secrets",
    "asset_123",
    "0f3b8c1e-5a64-4b8e-9a51-6f0f0d5f1a2b/../../x",
    "",
    null,
  ]) {
    assert.equal(isPublicAssetId(bad), false, String(bad));
  }

  assert.equal(isPrivateAssetModule("commissions"), true);
  assert.equal(isPrivateAssetModule("quotes"), false);
  assert.equal(isPrivateAssetModule("admin"), false);
});

test("only a listed source photograph offers the delete-on-request control", () => {
  // The page lists exactly these states (sourcePhotoAssets); the button follows
  // the same table, so a visible row is always deletable and a hidden one never.
  for (const state of ["uploaded", "quarantined", "processing", "available", "rejected"]) {
    assert.equal(canDeleteSourcePhoto({ role: "source_photo", state }), true, state);
  }
  for (const state of ["intent", "deleted", "expired"]) {
    assert.equal(canDeleteSourcePhoto({ role: "source_photo", state }), false, state);
  }
  // A proof is the studio's deliverable, not the customer's upload: no control.
  assert.equal(canDeleteSourcePhoto({ role: "proof", state: "available" }), false);
});

test("the proof preview URL exists only when there is a deliverable proof", () => {
  const id = "0f3b8c1e-5a64-4b8e-9a51-6f0f0d5f1a2b";
  const proof = (state, publicAssetId = id, created_at = "2026-12-02T10:00:00.000Z") => ({
    id: `asset_${state}`,
    role: "proof",
    state,
    public_asset_id: publicAssetId,
    created_at,
  });

  assert.equal(
    proofPreviewPath({ assets: [proof("available")] }),
    `/api/private/commissions/${id}`,
  );
  // No proof, a quarantined proof, or a row whose public id is not an id: no
  // URL at all, so the card keeps its honest "sent separately" state instead
  // of pointing an <img> at a route that must refuse it.
  assert.equal(proofPreviewPath({ assets: [] }), null);
  assert.equal(proofPreviewPath({ assets: [proof("quarantined")] }), null);
  assert.equal(
    proofPreviewPath({ assets: [proof("available", "not-a-uuid")] }),
    null,
  );
});

test("the response-side MIME guard is the same three raster types", () => {
  for (const type of ["image/jpeg", "image/png", "image/webp"]) {
    assert.equal(isAcceptedUploadType(type), true, type);
  }
  for (const type of ["text/html", "image/svg+xml", "application/pdf", "", null]) {
    assert.equal(isAcceptedUploadType(type), false, String(type));
  }
});

test("the gallery withdrawal control is offered only where a consent version exists", () => {
  const asset = (marketing) => ({
    id: "asset_01",
    public_asset_id: "0b3c40b4-91cf-4b7a-9e2f-1f3f6f5c1a11",
    role: "source_photo",
    display_filename: "front.jpg",
    content_type: "image/jpeg",
    state: "available",
    virus_scan_state: "clean",
    byte_size: 1024,
    finalized_at: null,
    created_at: "2026-12-02T10:00:00.000Z",
    ...(marketing === undefined ? {} : { marketing_consent_version: marketing }),
  });

  // Positive control first: a recorded version is the permission itself.
  assert.equal(canWithdrawMarketingConsent(asset("promotion-2026-12")), true);
  // Absent (today's DTO), null, blank and a non-string are all "no permission
  // to withdraw", so the control is never drawn on an unconsented photograph.
  assert.equal(canWithdrawMarketingConsent(asset(undefined)), false);
  assert.equal(canWithdrawMarketingConsent(asset(null)), false);
  assert.equal(canWithdrawMarketingConsent(asset("   ")), false);
  assert.equal(canWithdrawMarketingConsent(asset(42)), false);
});
