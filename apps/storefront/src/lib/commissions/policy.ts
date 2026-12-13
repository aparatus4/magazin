import {
  MAX_SOURCE_BYTE_SIZE,
  type CommissionAssetDto,
  type CommissionChargeDto,
  type CommissionDto,
  type CommissionStatus,
  type CommissionSummaryDto,
} from "@forma/contracts/commission";

/**
 * The customer-facing rules for the Portrait Studio pages.
 *
 * Pure on purpose: no `server-only`, no `process.env`, no `next/*`. The pages,
 * the Server Actions and `node --test` all read the same table, so the button a
 * customer sees and the request that is finally sent cannot disagree.
 *
 * Everything the server owns stays on the server: prices, deposit splits,
 * aggregate versions and charge state are read from the DTO, never computed
 * here. This module only decides what to show and which token to send.
 */

/* -------------------------------------------------------------------------- *
 * The brief's options
 *
 * `subject_type`, `style_key`, `size_key`, `finish_key` and `plinth_key` are
 * bounded strings in the shared contract; the server does not enumerate them,
 * because the studio owns its catalogue. The form does enumerate them, so a
 * hand-edited POST is refused by the action's own schema instead of reaching
 * Medusa with a key the studio never offered.
 * -------------------------------------------------------------------------- */

export const COMMISSION_OPTIONS = {
  subject: ["solo", "couple", "family"],
  style: ["classical", "modern"],
  size: ["18", "24", "32"],
  finish: ["matte", "satin"],
  plinth: ["lined"],
} as const satisfies Record<string, readonly string[]>;

export type CommissionOptionGroup = keyof typeof COMMISSION_OPTIONS;

export function isCommissionOption(
  group: CommissionOptionGroup,
  value: unknown,
): value is string {
  return (
    typeof value === "string" &&
    (COMMISSION_OPTIONS[group] as readonly string[]).includes(value)
  );
}

/** An absent plinth is legal (`plinth_key` is optional server-side). */
export const NO_PLINTH = "none";

/**
 * Version tag of the likeness-processing consent copy rendered on the start
 * form. It travels with the brief and is recorded on every source photo, so
 * which words a customer agreed to is answerable later. Bump it whenever the
 * copy in `messages/*.json` changes.
 */
export const PORTRAIT_CONSENT_VERSION = "likeness-2026-12";

/**
 * Version tag of the separate promotional-use permission shown beside the
 * uploader (§11 D-35). It is a different permission with different
 * consequences: it is what keeps the photographs past the 30-day retention
 * window, and it is refused by Medusa unless the version matches the copy the
 * customer actually read. Bump both sides together.
 */
export const PORTRAIT_MARKETING_CONSENT_VERSION = "promotion-2026-12";

/* -------------------------------------------------------------------------- *
 * Status copy, tone and journey
 * -------------------------------------------------------------------------- */

const STATUS_KEYS: Record<CommissionStatus, string> = {
  brief_received: "statusBriefReceived",
  review: "statusReview",
  quote_sent: "statusQuoteSent",
  deposit_pending: "statusDepositPending",
  sculpting: "statusSculpting",
  proof_sent: "statusProofSent",
  changes_requested: "statusChangesRequested",
  approved: "statusApproved",
  printing: "statusPrinting",
  finishing: "statusFinishing",
  balance_pending: "statusBalancePending",
  shipped: "statusShipped",
  cancelled: "statusCancelled",
};

/** i18n key for a status; the copy itself lives in `messages/*.json`. */
export function commissionStatusKey(status: CommissionStatus): string {
  return STATUS_KEYS[status];
}

export type StatusTone = "neutral" | "active" | "attention" | "done" | "muted";

/**
 * `attention` means the customer is the one who has to act (pay, approve,
 * answer a question). That is the only tone the list sorts to the top of a
 * customer's attention, so it must not be used decoratively.
 */
const STATUS_TONES: Record<CommissionStatus, StatusTone> = {
  brief_received: "neutral",
  review: "neutral",
  quote_sent: "attention",
  deposit_pending: "attention",
  sculpting: "active",
  proof_sent: "attention",
  changes_requested: "active",
  approved: "active",
  printing: "active",
  finishing: "active",
  balance_pending: "attention",
  shipped: "done",
  cancelled: "muted",
};

export function commissionStatusTone(status: CommissionStatus): StatusTone {
  return STATUS_TONES[status];
}

/**
 * The journey rail: the eleven stages a commission passes through, in order.
 * `changes_requested` is not a stage of its own — it is the proof stage with
 * work back in the studio — and `cancelled` leaves the rail entirely.
 */
export const COMMISSION_JOURNEY: readonly CommissionStatus[] = [
  "brief_received",
  "review",
  "quote_sent",
  "deposit_pending",
  "sculpting",
  "proof_sent",
  "approved",
  "printing",
  "finishing",
  "balance_pending",
  "shipped",
];

/** Zero-based position on the rail; -1 for `cancelled`. */
export function commissionJourneyStep(status: CommissionStatus): number {
  if (status === "cancelled") return -1;
  const step = status === "changes_requested" ? "proof_sent" : status;
  return COMMISSION_JOURNEY.indexOf(step);
}

/* -------------------------------------------------------------------------- *
 * Actions the customer may take
 * -------------------------------------------------------------------------- */

export type CommissionCustomerActions = {
  /**
   * The brief accepts more source photos. Mirrors the server's
   * `UPLOAD_ALLOWED_STATUSES.source_photo`; a stale page shows a control that
   * the route refuses with `UPLOAD_NOT_ALLOWED_IN_<STATUS>`, never a silent no-op.
   */
  canUploadPhotos: boolean;
  canApproveProof: boolean;
  canRequestChanges: boolean;
  canPayDeposit: boolean;
  canPayBalance: boolean;
};

const PHOTO_STATUSES: readonly CommissionStatus[] = [
  "brief_received",
  "review",
  "quote_sent",
  "deposit_pending",
  "sculpting",
  "changes_requested",
  "proof_sent",
];

const SETTLED_CHARGE_STATES: readonly CommissionChargeDto["status"][] = [
  "captured",
  "partially_refunded",
  "refunded",
];

/**
 * A charge only blocks a second checkout once money actually moved. An open
 * (`requires_payment`/`processing`) charge is the one the pay button resumes;
 * a `mismatch` charge is finance's problem and must not be paid again.
 */
export function chargeNeedsPayment(charge: CommissionChargeDto): boolean {
  return (
    charge.status === "requires_payment" ||
    charge.status === "processing" ||
    charge.status === "authorized"
  );
}

export function chargeSettled(charge: CommissionChargeDto): boolean {
  return SETTLED_CHARGE_STATES.includes(charge.status);
}

export function findCharge(
  charges: readonly CommissionChargeDto[],
  purpose: CommissionChargeDto["purpose"],
): CommissionChargeDto | null {
  // Newest wins: a replacement charge is appended, never edited in place.
  const candidates = charges.filter((charge) => charge.purpose === purpose);
  return candidates.length > 0 ? candidates[candidates.length - 1] : null;
}

type ActionInput = Pick<CommissionDto, "status" | "pricing" | "charges" | "proof_revision">;

export function commissionCustomerActions(
  commission: ActionInput,
): CommissionCustomerActions {
  const { status, pricing, charges } = commission;

  const deposit = findCharge(charges, "deposit");
  const balance = findCharge(charges, "balance");

  // Paying twice is the failure this guards: a settled charge hides the button,
  // an open one is resumed, and a charge under mismatch resolution waits for
  // finance rather than inviting a second payment. Only the priced statuses
  // offer it at all.
  const depositPayable =
    status === "deposit_pending" &&
    pricing !== null &&
    (deposit === null || chargeNeedsPayment(deposit));

  const balancePayable =
    status === "balance_pending" &&
    pricing !== null &&
    (balance === null || chargeNeedsPayment(balance));

  const proofNeedsAnswer = status === "proof_sent" && commission.proof_revision > 0;

  return {
    canUploadPhotos: PHOTO_STATUSES.includes(status),
    canApproveProof: proofNeedsAnswer,
    canRequestChanges: proofNeedsAnswer,
    canPayDeposit: depositPayable,
    canPayBalance: balancePayable,
  };
}

/* -------------------------------------------------------------------------- *
 * Assets
 * -------------------------------------------------------------------------- */

/** The proof the customer is being asked about: the newest uploaded proof. */
export function currentProofAsset(
  commission: Pick<CommissionDto, "assets">,
): CommissionDto["assets"][number] | null {
  const proofs = commission.assets
    .filter((asset) => asset.role === "proof" && asset.state === "available")
    .sort((a, b) => b.created_at.localeCompare(a.created_at));

  return proofs.length > 0 ? proofs[0] : null;
}

/**
 * The photographs the customer actually sent.
 *
 * `intent` rows are reserved uploads that never arrived (an expired or refused
 * PUT leaves one behind until the sweep), and `expired`/`deleted` are gone: none
 * of them is a photograph the customer can point at, so none is listed.
 */
const PHOTO_VISIBLE_STATES = [
  "uploaded",
  "quarantined",
  "processing",
  "available",
  "rejected",
] as const;

export function sourcePhotoAssets(
  commission: Pick<CommissionDto, "assets">,
): CommissionDto["assets"] {
  return commission.assets
    .filter(
      (asset) =>
        asset.role === "source_photo" &&
        (PHOTO_VISIBLE_STATES as readonly string[]).includes(asset.state),
    )
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/**
 * Can the owner delete this photograph on request? (§9.6 item 2357, D-35.)
 *
 * Only rows the page actually lists: an `intent` that never arrived, an
 * `expired` one and an already `deleted` one have no bytes to point at on
 * screen, and the sweep already handles them. The server decides the same
 * question again with ownership and the Module Link; this only decides whether
 * to draw the button.
 */
export function canDeleteSourcePhoto(asset: {
  role: string;
  state: string;
}): boolean {
  return (
    asset.role === "source_photo" &&
    (PHOTO_VISIBLE_STATES as readonly string[]).includes(asset.state)
  );
}

/**
 * D-39: may the owner withdraw this photograph from the public gallery?
 *
 * The permission is written on the asset row when it is uploaded, and publication
 * requires it, so a non-empty version is exactly "this photograph may be on
 * show". The row deliberately says nothing about whether it *is* published: the
 * control is offered wherever the permission exists, because withdrawing an
 * already-private photograph is a successful no-op (D-39.8) and a finer-grained
 * flag would be a second source of truth.
 *
 * `marketing_consent_version` is part of `CommissionAssetDto` since D-39, so no
 * widening is needed: the predicate reads the contract field directly.
 */
export type CommissionAssetWithMarketingConsent = CommissionAssetDto;

export function canWithdrawMarketingConsent(
  asset: CommissionAssetWithMarketingConsent,
): boolean {
  const version = asset.marketing_consent_version;
  return typeof version === "string" && version.trim().length > 0;
}

/** The rail label of the customer's own list row: what is happening now. */
export function commissionHeadline(
  commission: CommissionSummaryDto | CommissionDto,
): string {
  return commissionStatusKey(commission.status);
}

/* -------------------------------------------------------------------------- *
 * Uploads
 * -------------------------------------------------------------------------- */

/** Source photos are raster only; the decoder never sees anything else. */
export const ACCEPTED_UPLOAD_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const ACCEPTED_UPLOAD_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp"] as const;
export const MAX_UPLOAD_BYTES = MAX_SOURCE_BYTE_SIZE;
export const MAX_UPLOAD_FILENAME = 180;

/** The same three raster types, as a guard on the response side. */
export function isAcceptedUploadType(
  value: unknown,
): value is (typeof ACCEPTED_UPLOAD_TYPES)[number] {
  return (
    typeof value === "string" &&
    (ACCEPTED_UPLOAD_TYPES as readonly string[]).includes(value)
  );
}

export type UploadRejection =
  | "type"
  | "size"
  | "empty"
  | "filename"
  | "count";

/**
 * Pre-flight a file in the browser so a 20 MiB photo is refused before an
 * intent is minted. This is a courtesy, not a control: the route re-validates
 * the content type and the byte count against the server-measured object.
 */
export function checkUploadCandidate(
  file: { type: string; size: number; name: string },
  acceptedCount: number,
  maxFiles: number,
): UploadRejection | null {
  if (!(ACCEPTED_UPLOAD_TYPES as readonly string[]).includes(file.type)) return "type";
  if (file.size <= 0) return "empty";
  if (file.size > MAX_UPLOAD_BYTES) return "size";
  if (file.name.length === 0 || file.name.length > MAX_UPLOAD_FILENAME) return "filename";
  if (acceptedCount >= maxFiles) return "count";
  return null;
}

/** §4.5 start flow: three to five photographs of the person. */
export const MIN_SOURCE_PHOTOS = 3;
export const MAX_SOURCE_PHOTOS = 5;

/** Ids are opaque, but they become path segments: refuse anything that is not one. */
export function isCommissionId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_]{1,128}$/.test(value);
}

/* -------------------------------------------------------------------------- *
 * Private asset delivery (D-1)
 * -------------------------------------------------------------------------- */

/**
 * D-1 is settled as a hybrid: proofs and models are proxied through this server,
 * a signed redirect is reserved for thumbnails. The proxy URL is therefore the
 * only thing the browser ever sees, and it carries the *public* asset id — never
 * a storage key, a bucket, a parent id or a filename (§9.6).
 *
 * The module allowlist is the first gate: the resolver route is generic so a
 * later quote/model module can join it, and an unknown module is a 404 rather
 * than a pass-through to any upstream path.
 */
export const PRIVATE_ASSET_MODULES = ["commissions"] as const;
export type PrivateAssetModule = (typeof PRIVATE_ASSET_MODULES)[number];

export function isPrivateAssetModule(value: unknown): value is PrivateAssetModule {
  return (
    typeof value === "string" &&
    (PRIVATE_ASSET_MODULES as readonly string[]).includes(value)
  );
}

/** `public_asset_id` is a UUID minted by the upload workflow. */
export function isPublicAssetId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

export function privateAssetPath(
  module: PrivateAssetModule,
  publicAssetId: string,
): string {
  return `/api/private/${module}/${publicAssetId}`;
}

/**
 * The proof image URL, or `null` when there is nothing to deliver yet.
 *
 * `currentProofAsset` already filters to `available`, so this only has to refuse
 * an id that could not be a path segment. Returning `null` — rather than a URL
 * that will fail — is what keeps the card on its honest "sent separately" state
 * instead of a broken image.
 */
export function proofPreviewPath(
  commission: Pick<CommissionDto, "assets">,
): string | null {
  const proof = currentProofAsset(commission);
  if (!proof || !isPublicAssetId(proof.public_asset_id)) return null;
  return privateAssetPath("commissions", proof.public_asset_id);
}

/* -------------------------------------------------------------------------- *
 * Error codes
 * -------------------------------------------------------------------------- */

/**
 * Stable refusal codes the Store API answers with, mapped to copy keys. An
 * unmapped code falls back to a generic message: the code is for the log and
 * the operator, never for the customer's screen.
 */
const ERROR_KEYS: Record<string, string> = {
  MEDIA_NOT_CONFIGURED: "errorUploadUnavailable",
  UPLOAD_NOT_ALLOWED: "errorUploadClosed",
  UPLOAD_TOO_LARGE: "errorUploadTooLarge",
  UNSUPPORTED_CONTENT_TYPE: "errorUploadType",
  STALE_STATE: "errorStaleState",
  STALE_PROOF: "errorStaleProof",
  QUOTE_NOT_PAYABLE: "errorNotPayable",
  NO_BALANCE_DUE: "errorNoBalanceDue",
  CANCELLATION_POLICY_UNDECIDED: "errorCancellationUndecided",
  AUTHENTICATION_REQUIRED: "errorSessionExpired",
  RATE_LIMITED: "errorRateLimited",
  QUOTA_EXCEEDED: "errorQuota",
  TURNSTILE_REQUIRED: "errorChallengeRequired",
  TURNSTILE_FAILED: "errorChallengeFailed",
  TURNSTILE_UNAVAILABLE: "errorChallengeUnavailable",
  COMMISSION_NOT_FOUND: "errorNotFound",
};

export function commissionErrorKey(code: string | null | undefined): string {
  if (!code) return "errorGeneric";
  if (ERROR_KEYS[code]) return ERROR_KEYS[code];
  // `MEDIA_NOT_CONFIGURED: <env names>` and `UPLOAD_NOT_ALLOWED_IN_<STATUS>`
  // carry detail after the stable prefix; match on the prefix, never on the text.
  if (code.startsWith("MEDIA_NOT_CONFIGURED")) return ERROR_KEYS.MEDIA_NOT_CONFIGURED;
  if (code.startsWith("UPLOAD_NOT_ALLOWED_IN_")) return ERROR_KEYS.UPLOAD_NOT_ALLOWED;
  return "errorGeneric";
}
