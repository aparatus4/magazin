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
  isCommissionId,
  isCommissionOption,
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
