import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { COMMISSION_ASSET_UPLOAD_STATUSES } from "@forma/contracts/commission"
import { defineRouteConfig } from "@medusajs/admin-sdk"
import {
  Badge,
  Button,
  Container,
  Heading,
  Input,
  Label,
  Select,
  Table,
  Text,
  Textarea,
} from "@medusajs/ui"
import { adminFetch, adminPageUrl, AdminApiError } from "../../../lib/api"
import { ADMIN_TRANSITIONS } from "../../../lib/commission-state"
import {
  assetColor,
  chargeColor,
  formatBytes,
  formatDate,
  formatDateTime,
  formatMoney,
  humanize,
  minorToRonInput,
  parseRonToMinor,
  statusColor,
} from "../../../lib/format"
import { canAct, staffEdgesFrom } from "../../../lib/roles"
import type {
  CheckoutResult,
  CommissionAsset,
  CommissionCharge,
  CommissionDetail,
  CommissionDetailResponse,
  StaffDirectory,
  StaffMember,
} from "../../../lib/types"

const NONE = "__none__"

/**
 * The commission detail board (§9.6 "Admin commission board").
 *
 * Everything here is a call to `/admin/custom/commissions/**`; the board owns no
 * rules of its own. Two deliberately conservative choices:
 *
 * - every mutation sends the `aggregate_version` it rendered, so a second staff
 *   tab cannot silently overwrite a decision made in the first one — a stale tab
 *   gets `STALE_STATE` and the error is shown instead of being swallowed;
 * - the customer-facing and staff-only message fields are separate inputs, named
 *   after the API's `customer_message` / `private_note`, so an internal remark
 *   cannot be typed into the field that reaches the customer timeline.
 */
function currentCommissionId(): string {
  const segments = window.location.pathname.split("/").filter(Boolean)
  return decodeURIComponent(segments[segments.length - 1] ?? "")
}

function staffName(member: StaffMember | undefined): string {
  if (!member) return "—"
  const full = `${member.first_name ?? ""} ${member.last_name ?? ""}`.trim()
  return full.length > 0 ? full : (member.email ?? member.id)
}

function failureMessage(error: unknown): string {
  if (error instanceof AdminApiError) return `${error.code}: ${error.message}`
  return error instanceof Error ? error.message : "Request failed"
}

const CommissionDetailPage = () => {
  const id = useMemo(currentCommissionId, [])

  const [commission, setCommission] = useState<CommissionDetail | null>(null)
  const [directory, setDirectory] = useState<StaffDirectory | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionOk, setActionOk] = useState<string | null>(null)
  const [previews, setPreviews] = useState<Record<string, string>>({})
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [galleryNames, setGalleryNames] = useState<Record<string, string>>({})
  const [checkout, setCheckout] = useState<CheckoutResult | null>(null)

  const [assignUserId, setAssignUserId] = useState<string>(NONE)
  const [assignNote, setAssignNote] = useState("")
  const [transitionTo, setTransitionTo] = useState<string>(NONE)
  const [customerMessage, setCustomerMessage] = useState("")
  const [privateNote, setPrivateNote] = useState("")
  const [proofAssetId, setProofAssetId] = useState<string>(NONE)
  const [proofUploading, setProofUploading] = useState(false)
  const proofFileRef = useRef<HTMLInputElement | null>(null)
  const [priceTotal, setPriceTotal] = useState("")
  const [priceDeposit, setPriceDeposit] = useState("")
  const [priceBalance, setPriceBalance] = useState("")
  const [pricingVersion, setPricingVersion] = useState("")
  const [mismatchChargeId, setMismatchChargeId] = useState<string | null>(null)
  const [mismatchNote, setMismatchNote] = useState("")

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const data = await adminFetch<CommissionDetailResponse>(
        `/admin/custom/commissions/${encodeURIComponent(id)}`
      )
      setCommission(data.commission)
    } catch (cause) {
      setLoadError(failureMessage(cause))
      setCommission(null)
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    let cancelled = false
    adminFetch<StaffDirectory>("/admin/custom/staff")
      .then((data) => {
        if (!cancelled) setDirectory(data)
      })
      .catch(() => {
        if (!cancelled) setDirectory(null)
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Prefill the price form from the stored split once per commission, so finance
  // edits an existing number instead of retyping it. Keyed on the id: a later
  // transition (same id) must not overwrite what was just typed or saved.
  const prefilledFor = useRef<string | null>(null)
  useEffect(() => {
    if (!commission || prefilledFor.current === commission.id) return
    prefilledFor.current = commission.id
    if (commission.total_minor !== null) setPriceTotal(minorToRonInput(commission.total_minor))
    if (commission.deposit_minor !== null) setPriceDeposit(minorToRonInput(commission.deposit_minor))
    if (commission.balance_minor !== null) setPriceBalance(minorToRonInput(commission.balance_minor))
    if (commission.pricing_version) setPricingVersion(commission.pricing_version)
  }, [commission])

  const roles = directory?.viewer.roles ?? []
  const rolesResolved = directory !== null
  const allowed = useCallback(
    (action: Parameters<typeof canAct>[1]) => (rolesResolved ? canAct(roles, action) : true),
    [roles, rolesResolved]
  )

  // The route enforces the same table; asking it here keeps the button from
  // offering an upload the API will answer with UPLOAD_NOT_ALLOWED_IN_<status>.
  const proofUploadOpen =
    commission !== null && COMMISSION_ASSET_UPLOAD_STATUSES.proof.includes(commission.status)

  const artists = useMemo(
    () => (directory?.staff ?? []).filter((member) => member.roles.includes("artist")),
    [directory]
  )
  const staffById = useMemo(() => {
    const map = new Map<string, StaffMember>()
    for (const member of directory?.staff ?? []) map.set(member.id, member)
    return map
  }, [directory])

  const proofAssets = useMemo(
    () => (commission?.assets ?? []).filter((asset) => asset.role === "proof" && asset.state === "available"),
    [commission?.assets]
  )

  const edges = useMemo(
    () => (commission ? staffEdgesFrom(commission.status, roles, ADMIN_TRANSITIONS) : []),
    [commission, roles]
  )

  const run = useCallback(
    async (label: string, path: string, body: unknown) => {
      setBusy(label)
      setActionError(null)
      setActionOk(null)
      try {
        const response = await adminFetch<CommissionDetailResponse>(path, {
          method: "POST",
          body,
        })
        if (response.commission) setCommission(response.commission)
        setActionOk(`${label} recorded`)
      } catch (cause) {
        setActionError(`${label} failed — ${failureMessage(cause)}`)
      } finally {
        setBusy(null)
      }
    },
    []
  )

  /**
   * Upload a proof sheet (§12 B-1).
   *
   * Three calls, and the file touches none of them: the board asks for one
   * presigned PUT, sends the bytes straight to private storage, then asks Medusa
   * to finalize against the bytes it can measure. The asset lands `processing`
   * and becomes `available` after the media worker's result — which is why an
   * upload can succeed while "Send proof" still has nothing to choose.
   */
  const uploadProof = useCallback(
    async (file: File) => {
      setProofUploading(true)
      setActionError(null)
      setActionOk(null)
      try {
        const intent = await adminFetch<{
          asset: { id: string }
          upload_intent: { upload_url: string; required_headers: Record<string, string> }
        }>(`/admin/custom/commissions/${encodeURIComponent(id)}/assets/upload-intents`, {
          method: "POST",
          body: {
            content_type: file.type,
            display_filename: file.name,
            claimed_byte_size: file.size,
          },
        })

        const uploaded = await fetch(intent.upload_intent.upload_url, {
          method: "PUT",
          headers: intent.upload_intent.required_headers,
          body: file,
        })
        if (!uploaded.ok) throw new Error(`the bucket answered ${uploaded.status}`)

        await adminFetch(
          `/admin/custom/commissions/${encodeURIComponent(id)}/assets/${encodeURIComponent(intent.asset.id)}/finalize`,
          { method: "POST", body: { claimed_byte_size: file.size } }
        )

        setActionOk(`${file.name} uploaded — it becomes available when the media worker finishes`)
        await load()
      } catch (cause) {
        setActionError(`Proof upload failed — ${failureMessage(cause)}`)
      } finally {
        setProofUploading(false)
        if (proofFileRef.current) proofFileRef.current.value = ""
      }
    },
    [id, load]
  )

  const preview = useCallback(
    async (asset: CommissionAsset) => {
      setPreviewError(null)
      try {
        const signed = await adminFetch<{ url: string; expires_at: string }>(
          `/admin/custom/commissions/${encodeURIComponent(id)}/assets/${encodeURIComponent(asset.id)}/preview`
        )
        setPreviews((current) => ({ ...current, [asset.id]: signed.url }))
      } catch (cause) {
        setPreviewError(`${asset.display_filename}: ${failureMessage(cause)}`)
      }
    },
    [id]
  )

  /**
   * Publish or withdraw one asset's gallery entry (§9.6 item 2355, D-39).
   *
   * The server owns the gate: consent, a supported version, `available` state and
   * a preview are all checked in the module, so the board only disables a button
   * it knows cannot work and shows the coded refusal for the rest. Both calls
   * answer the reloaded Admin DTO, which replaces the row state here.
   */
  const setMarketing = useCallback(
    async (asset: CommissionAsset, publish: boolean) => {
      const url = `/admin/custom/commissions/${encodeURIComponent(id)}/assets/${encodeURIComponent(asset.id)}/marketing`
      setBusy(`marketing:${asset.id}`)
      setActionError(null)
      try {
        const name = (galleryNames[asset.id] ?? "").trim()
        const response = await adminFetch<CommissionDetailResponse>(url, {
          method: publish ? "POST" : "DELETE",
          body: publish ? { display_name: name.length > 0 ? name : null } : undefined,
        })
        if (response.commission) setCommission(response.commission)
        setActionOk(
          publish
            ? `${asset.display_filename} published to the gallery`
            : `${asset.display_filename} withdrawn from the gallery`
        )
      } catch (cause) {
        setActionError(
          `${publish ? "Publish" : "Withdraw"} failed — ${failureMessage(cause)}`
        )
      } finally {
        setBusy(null)
      }
    },
    [galleryNames, id]
  )

  if (loading && !commission) {
    return (
      <Container className="p-6">
        <Text size="small" className="text-ui-fg-subtle">
          Loading commission…
        </Text>
      </Container>
    )
  }

  if (!commission) {
    return (
      <Container className="flex flex-col gap-y-2 p-6">
        <Heading level="h1">Commission not available</Heading>
        <Text size="small" className="text-ui-fg-error">
          {loadError ?? "This commission could not be read."}
        </Text>
        <Button
          size="small"
          variant="secondary"
          onClick={() => window.location.assign(adminPageUrl("/commissions"))}
        >
          Back to commissions
        </Button>
      </Container>
    )
  }

  const totalMinor = parseRonToMinor(priceTotal)
  const depositMinor = parseRonToMinor(priceDeposit)
  const balanceMinor = parseRonToMinor(priceBalance)
  const priceSplitValid =
    totalMinor !== null &&
    depositMinor !== null &&
    balanceMinor !== null &&
    depositMinor + balanceMinor === totalMinor &&
    pricingVersion.trim().length > 0

  return (
    <div className="flex flex-col gap-y-4">
      <Container className="divide-y p-0">
        <div className="flex flex-wrap items-start justify-between gap-4 px-6 py-4">
          <div className="flex flex-col gap-y-1">
            <div className="flex items-center gap-x-2">
              <Heading level="h1">{commission.id}</Heading>
              <Badge size="2xsmall" color={statusColor(commission.status)}>
                {humanize(commission.status)}
              </Badge>
            </div>
            <Text size="small" className="text-ui-fg-subtle">
              {humanize(commission.subject_type)} · {humanize(commission.style_key)} ·{" "}
              {humanize(commission.size_key)} · {humanize(commission.finish_key)}
              {commission.plinth_key ? ` · plinth ${humanize(commission.plinth_key)}` : ""}
            </Text>
            <Text size="small" className="text-ui-fg-subtle">
              v{commission.aggregate_version} · proof revision {commission.proof_revision} · updated{" "}
              {formatDateTime(commission.updated_at)}
            </Text>
          </div>
          <div className="flex flex-col items-end gap-y-1">
            <Button
              size="small"
              variant="secondary"
              onClick={() => window.location.assign(adminPageUrl("/commissions"))}
            >
              Back to queue
            </Button>
            <Text size="small" className="text-ui-fg-subtle">
              Roles: {roles.length > 0 ? roles.join(", ") : rolesResolved ? "none" : "not resolved"}
            </Text>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 px-6 py-4 lg:grid-cols-4">
          <div>
            <Text size="xsmall" className="text-ui-fg-subtle">
              Customer
            </Text>
            <a
              className="text-ui-fg-interactive text-sm break-all"
              href={adminPageUrl(`/customers/${commission.owner_customer_id}`)}
            >
              {commission.owner_customer_id}
            </a>
          </div>
          <div>
            <Text size="xsmall" className="text-ui-fg-subtle">
              Artist
            </Text>
            <Text size="small">
              {commission.assigned_user_id
                ? staffName(staffById.get(commission.assigned_user_id))
                : "Unassigned"}
            </Text>
          </div>
          <div>
            <Text size="xsmall" className="text-ui-fg-subtle">
              Due
            </Text>
            <Text size="small">{formatDate(commission.requested_deadline)}</Text>
          </div>
          <div>
            <Text size="xsmall" className="text-ui-fg-subtle">
              Price
            </Text>
            <Text size="small">
              {formatMoney(commission.total_minor, commission.currency_code)}
              {commission.deposit_minor !== null
                ? ` (deposit ${formatMoney(commission.deposit_minor, commission.currency_code)}, balance ${formatMoney(
                    commission.balance_minor,
                    commission.currency_code
                  )})`
                : ""}
            </Text>
          </div>
        </div>

        {commission.gift_note && (
          <div className="px-6 py-4">
            <Text size="xsmall" className="text-ui-fg-subtle">
              Gift note
            </Text>
            <Text size="small">{commission.gift_note}</Text>
          </div>
        )}

        {(commission.order_ids.length > 0 || commission.cart_ids.length > 0) && (
          <div className="flex flex-wrap gap-6 px-6 py-4">
            {commission.order_ids.length > 0 && (
              <div className="flex flex-col gap-y-1">
                <Text size="xsmall" className="text-ui-fg-subtle">
                  Orders
                </Text>
                {commission.order_ids.map((orderId) => (
                  <a
                    key={orderId}
                    className="text-ui-fg-interactive text-sm"
                    href={adminPageUrl(`/orders/${orderId}`)}
                  >
                    {orderId}
                  </a>
                ))}
              </div>
            )}
            {commission.cart_ids.length > 0 && (
              <div className="flex flex-col gap-y-1">
                <Text size="xsmall" className="text-ui-fg-subtle">
                  Carts
                </Text>
                {commission.cart_ids.map((cartId) => (
                  <Text key={cartId} size="small" className="break-all">
                    {cartId}
                  </Text>
                ))}
              </div>
            )}
          </div>
        )}
      </Container>

      {(actionError || actionOk || previewError) && (
        <Container className="p-4">
          {actionError && (
            <Text size="small" className="text-ui-fg-error">
              {actionError}
            </Text>
          )}
          {actionOk && <Text size="small">{actionOk}</Text>}
          {previewError && (
            <Text size="small" className="text-ui-fg-error">
              {previewError}
            </Text>
          )}
        </Container>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="flex flex-col gap-y-4 lg:col-span-2">
          <Container className="divide-y p-0">
            <div className="flex items-center justify-between px-6 py-4">
              <Heading level="h2">Photos and proofs</Heading>
              <div className="flex items-center gap-x-3">
                <Text size="small" className="text-ui-fg-subtle">
                  {commission.assets.length} asset(s)
                </Text>
                {allowed("proof") && proofUploadOpen && (
                  <>
                    <input
                      ref={proofFileRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={(event) => {
                        const file = event.target.files?.[0]
                        if (file) void uploadProof(file)
                      }}
                    />
                    <Button
                      size="small"
                      variant="secondary"
                      disabled={proofUploading}
                      onClick={() => proofFileRef.current?.click()}
                    >
                      {proofUploading ? "Uploading…" : "Upload proof"}
                    </Button>
                  </>
                )}
                {allowed("proof") && !proofUploadOpen && (
                  <Text size="small" className="text-ui-fg-subtle">
                    Proofs attach in sculpting — the deposit has to be paid first.
                  </Text>
                )}
              </div>
            </div>
            <div className="px-6 py-4">
              {commission.assets.length === 0 ? (
                <Text size="small" className="text-ui-fg-subtle">
                  No private assets yet.
                </Text>
              ) : (
                <div className="flex flex-col gap-y-4">
                  {commission.assets.map((asset) => (
                    <div key={asset.id} className="flex flex-col gap-y-2 border-b pb-3 last:border-b-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-col gap-y-0.5">
                          <div className="flex items-center gap-x-2">
                            <Text size="small" weight="plus">
                              {asset.display_filename}
                            </Text>
                            <Badge size="2xsmall" color={assetColor(asset.state)}>
                              {humanize(asset.state)}
                            </Badge>
                            <Badge size="2xsmall" color={asset.virus_scan_state === "clean" ? "green" : "grey"}>
                              scan {asset.virus_scan_state}
                            </Badge>
                          </div>
                          <Text size="small" className="text-ui-fg-subtle">
                            {humanize(asset.role)}
                            {asset.proof_revision !== null ? ` · revision ${asset.proof_revision}` : ""} ·{" "}
                            {formatBytes(asset.byte_size ?? asset.claimed_byte_size)}
                          </Text>
                        </div>
                        <Button
                          size="small"
                          variant="secondary"
                          disabled={asset.state !== "available"}
                          onClick={() => void preview(asset)}
                        >
                          Preview
                        </Button>
                      </div>
                      {previews[asset.id] && (
                        <img
                          src={previews[asset.id]}
                          alt={asset.display_filename}
                          referrerPolicy="no-referrer"
                          className="max-h-64 w-auto rounded border object-contain"
                        />
                      )}
                      {asset.marketing_published_at ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge size="2xsmall" color="green">
                            in gallery
                          </Badge>
                          <Text size="xsmall" className="text-ui-fg-subtle">
                            {asset.marketing_display_name ?? "anonymous"} ·{" "}
                            {formatDate(asset.marketing_published_at)}
                          </Text>
                          <Button
                            size="small"
                            variant="secondary"
                            disabled={
                              !canAct(roles, "marketing") || busy === `marketing:${asset.id}`
                            }
                            onClick={() => void setMarketing(asset, false)}
                          >
                            Withdraw from gallery
                          </Button>
                        </div>
                      ) : asset.marketing_consent_version ? (
                        <div className="flex flex-wrap items-end gap-2">
                          <div className="flex flex-col gap-y-1">
                            <Label size="xsmall" htmlFor={`gallery-name-${asset.id}`}>
                              Gallery name (optional)
                            </Label>
                            <Input
                              id={`gallery-name-${asset.id}`}
                              size="small"
                              maxLength={60}
                              placeholder="Anonymous"
                              value={galleryNames[asset.id] ?? ""}
                              onChange={(event) =>
                                setGalleryNames((current) => ({
                                  ...current,
                                  [asset.id]: event.target.value,
                                }))
                              }
                            />
                          </div>
                          <Button
                            size="small"
                            disabled={
                              !canAct(roles, "marketing") ||
                              asset.state !== "available" ||
                              !asset.preview_available ||
                              busy === `marketing:${asset.id}`
                            }
                            onClick={() => void setMarketing(asset, true)}
                          >
                            Publish to gallery
                          </Button>
                          <Text size="xsmall" className="text-ui-fg-subtle">
                            {asset.state !== "available"
                              ? "not available yet"
                              : asset.preview_available
                                ? "consent recorded"
                                : "no preview derivative yet"}
                          </Text>
                        </div>
                      ) : (
                        <Text size="xsmall" className="text-ui-fg-subtle">
                          No promotional consent recorded for this photograph.
                        </Text>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Container>

          <Container className="divide-y p-0">
            <div className="flex items-center justify-between px-6 py-4">
              <Heading level="h2">Charges</Heading>
              <Text size="small" className="text-ui-fg-subtle">
                Medusa order and payment records are payment truth
              </Text>
            </div>
            <div className="px-6 py-4">
              {commission.charges.length === 0 ? (
                <Text size="small" className="text-ui-fg-subtle">
                  No charge has been created yet.
                </Text>
              ) : (
                <Table>
                  <Table.Header>
                    <Table.Row>
                      <Table.HeaderCell>Purpose</Table.HeaderCell>
                      <Table.HeaderCell>Status</Table.HeaderCell>
                      <Table.HeaderCell className="text-right">Amount</Table.HeaderCell>
                      <Table.HeaderCell className="text-right">Captured</Table.HeaderCell>
                      <Table.HeaderCell>Payment collection</Table.HeaderCell>
                      <Table.HeaderCell>Paid</Table.HeaderCell>
                      <Table.HeaderCell />
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {commission.charges.map((charge: CommissionCharge) => (
                      <Table.Row key={charge.id}>
                        <Table.Cell>
                          <Text size="small">{humanize(charge.purpose)}</Text>
                        </Table.Cell>
                        <Table.Cell>
                          <Badge size="2xsmall" color={chargeColor(charge.status)}>
                            {humanize(charge.status)}
                          </Badge>
                        </Table.Cell>
                        <Table.Cell className="text-right">
                          <Text size="small">{formatMoney(charge.amount_minor, charge.currency_code)}</Text>
                        </Table.Cell>
                        <Table.Cell className="text-right">
                          <Text size="small">
                            {charge.amount_captured_minor === null
                              ? "—"
                              : formatMoney(charge.amount_captured_minor, charge.currency_code)}
                          </Text>
                        </Table.Cell>
                        <Table.Cell>
                          <Text size="small" className="break-all">
                            {charge.payment_collection_id ?? "—"}
                          </Text>
                        </Table.Cell>
                        <Table.Cell>
                          <Text size="small">{formatDateTime(charge.paid_at)}</Text>
                        </Table.Cell>
                        <Table.Cell>
                          {charge.status === "mismatch" && allowed("mismatch") && (
                            <Button
                              size="small"
                              variant="secondary"
                              onClick={() => {
                                setMismatchChargeId(charge.id)
                                setMismatchNote("")
                              }}
                            >
                              Resolve mismatch
                            </Button>
                          )}
                        </Table.Cell>
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table>
              )}

              {mismatchChargeId && (
                <div className="mt-4 flex flex-col gap-y-2 border-t pt-4">
                  <Label size="small" htmlFor="mismatch-note">
                    Mismatch resolution note for {mismatchChargeId}
                  </Label>
                  <Textarea
                    id="mismatch-note"
                    value={mismatchNote}
                    maxLength={500}
                    onChange={(event) => setMismatchNote(event.target.value)}
                  />
                  <Text size="xsmall" className="text-ui-fg-subtle">
                    Resolving marks the charge `mismatch_resolved`. It is not a cancellation and
                    implies no refund; refunds stay a separate finance decision.
                  </Text>
                  <div className="flex gap-x-2">
                    <Button
                      size="small"
                      disabled={busy !== null}
                      onClick={() =>
                        void run(
                          "Mismatch resolution",
                          `/admin/custom/commissions/${encodeURIComponent(id)}/charges/${encodeURIComponent(
                            mismatchChargeId
                          )}/mismatch`,
                          { note: mismatchNote.trim().length > 0 ? mismatchNote.trim() : null }
                        ).then(() => setMismatchChargeId(null))
                      }
                    >
                      Resolve
                    </Button>
                    <Button size="small" variant="transparent" onClick={() => setMismatchChargeId(null)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </Container>

          <Container className="divide-y p-0">
            <div className="flex items-center justify-between px-6 py-4">
              <Heading level="h2">Revision history</Heading>
              <Text size="small" className="text-ui-fg-subtle">
                {commission.events.length} event(s)
              </Text>
            </div>
            <div className="flex flex-col divide-y">
              {commission.events.length === 0 ? (
                <div className="px-6 py-4">
                  <Text size="small" className="text-ui-fg-subtle">
                    No event recorded yet.
                  </Text>
                </div>
              ) : (
                commission.events.map((event) => (
                  <div key={event.id} className="flex flex-col gap-y-1 px-6 py-3">
                    <div className="flex flex-wrap items-center gap-x-2">
                      <Text size="small" weight="plus">
                        {humanize(event.event_type)}
                      </Text>
                      {event.from_status && event.to_status && (
                        <Text size="small" className="text-ui-fg-subtle">
                          {humanize(event.from_status)} → {humanize(event.to_status)}
                        </Text>
                      )}
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        v{event.aggregate_version} · proof {event.proof_revision} ·{" "}
                        {event.actor_type}
                        {event.actor_id ? ` ${event.actor_id}` : ""}
                      </Text>
                    </div>
                    {event.public_message && (
                      <Text size="small">Customer: {event.public_message}</Text>
                    )}
                    {event.private_note && (
                      <Text size="small" className="text-ui-fg-subtle">
                        Staff note: {event.private_note}
                      </Text>
                    )}
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {formatDateTime(event.created_at)}
                    </Text>
                  </div>
                ))
              )}
            </div>
          </Container>

          <Container className="divide-y p-0">
            <div className="px-6 py-4">
              <Heading level="h2">Pricing snapshot</Heading>
            </div>
            <div className="px-6 py-4">
              {commission.pricing_snapshot === null || commission.pricing_snapshot === undefined ? (
                <Text size="small" className="text-ui-fg-subtle">
                  Not priced yet. Finance sets the split through the price control.
                </Text>
              ) : (
                <div className="flex flex-col gap-y-2">
                  <Text size="small" className="text-ui-fg-subtle">
                    Version {commission.pricing_version ?? "—"} · sha256{" "}
                    <span className="break-all">{commission.snapshot_sha256 ?? "—"}</span>
                  </Text>
                  <details>
                    <summary className="cursor-pointer text-sm">Immutable snapshot</summary>
                    <pre className="mt-2 overflow-x-auto rounded bg-ui-bg-subtle p-3 text-xs">
                      {JSON.stringify(commission.pricing_snapshot, null, 2)}
                    </pre>
                  </details>
                </div>
              )}
            </div>
          </Container>
        </div>

        <div className="flex flex-col gap-y-4">
          <Container className="divide-y p-0">
            <div className="px-6 py-4">
              <Heading level="h2">Transitions</Heading>
            </div>
            <div className="flex flex-col gap-y-3 px-6 py-4">
              {edges.length === 0 ? (
                <Text size="small" className="text-ui-fg-subtle">
                  Nothing to advance from {humanize(commission.status)}.
                </Text>
              ) : (
                <>
                  <div className="flex flex-col gap-y-1">
                    <Label size="small" htmlFor="transition-target">
                      Next status
                    </Label>
                    <Select value={transitionTo} onValueChange={setTransitionTo}>
                      <Select.Trigger id="transition-target">
                        <Select.Value placeholder="Choose an edge" />
                      </Select.Trigger>
                      <Select.Content>
                        <Select.Item value={NONE}>Choose an edge</Select.Item>
                        {edges.map((edge) => (
                          <Select.Item key={edge.edge} value={edge.edge} disabled={!edge.allowed}>
                            {humanize(edge.to)}
                            {edge.allowed ? "" : " — blocked"}
                          </Select.Item>
                        ))}
                      </Select.Content>
                    </Select>
                  </div>

                  {edges
                    .filter((edge) => !edge.allowed)
                    .map((edge) => (
                      <Text key={`${edge.edge}-reason`} size="xsmall" className="text-ui-fg-subtle">
                        {humanize(edge.to)}: {edge.reason ?? "Refused by the server guard"}.
                      </Text>
                    ))}

                  <div className="flex flex-col gap-y-1">
                    <Label size="small" htmlFor="transition-customer-message">
                      Message to the customer
                      {transitionTo.endsWith(">cancelled") ? " (required for a cancellation)" : " (optional, appears in their timeline)"}
                    </Label>
                    <Textarea
                      id="transition-customer-message"
                      maxLength={500}
                      value={customerMessage}
                      onChange={(event) => setCustomerMessage(event.target.value)}
                    />
                    {transitionTo.endsWith(">cancelled") && (
                      <Text size="xsmall" className="text-ui-fg-subtle">
                        Cancelling voids any unpaid charge and never refunds automatically. A
                        captured deposit is refunded separately under the D-5 policy.
                      </Text>
                    )}
                  </div>

                  <div className="flex flex-col gap-y-1">
                    <Label size="small" htmlFor="transition-private-note">
                      Private staff note (optional, never sent to the customer)
                    </Label>
                    <Textarea
                      id="transition-private-note"
                      maxLength={500}
                      value={privateNote}
                      onChange={(event) => setPrivateNote(event.target.value)}
                    />
                  </div>

                  <Button
                    size="small"
                    disabled={
                      busy !== null ||
                      transitionTo === NONE ||
                      edges.find((edge) => edge.edge === transitionTo)?.allowed !== true ||
                      (transitionTo.endsWith(">cancelled") &&
                        customerMessage.trim().length === 0)
                    }
                    onClick={() =>
                      void run(
                        "Transition",
                        `/admin/custom/commissions/${encodeURIComponent(id)}/transition`,
                        {
                          expected_status: commission.status,
                          expected_aggregate_version: commission.aggregate_version,
                          to_status: transitionTo.split(">")[1],
                          customer_message:
                            customerMessage.trim().length > 0 ? customerMessage.trim() : null,
                          private_note: privateNote.trim().length > 0 ? privateNote.trim() : null,
                        }
                      )
                    }
                  >
                    Record transition
                  </Button>
                </>
              )}
            </div>
          </Container>

          {allowed("assign") && (
            <Container className="divide-y p-0">
              <div className="px-6 py-4">
                <Heading level="h2">Assignment</Heading>
              </div>
              <div className="flex flex-col gap-y-3 px-6 py-4">
                <div className="flex flex-col gap-y-1">
                  <Label size="small" htmlFor="assign-artist">
                    Artist
                  </Label>
                  <Select value={assignUserId} onValueChange={setAssignUserId}>
                    <Select.Trigger id="assign-artist">
                      <Select.Value placeholder="Choose an artist" />
                    </Select.Trigger>
                    <Select.Content>
                      <Select.Item value={NONE}>Clear assignment</Select.Item>
                      {artists.map((member) => (
                        <Select.Item key={member.id} value={member.id}>
                          {staffName(member)}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select>
                </div>
                <div className="flex flex-col gap-y-1">
                  <Label size="small" htmlFor="assign-note">
                    Private note (optional)
                  </Label>
                  <Input
                    id="assign-note"
                    maxLength={500}
                    value={assignNote}
                    onChange={(event) => setAssignNote(event.target.value)}
                  />
                </div>
                <Button
                  size="small"
                  disabled={busy !== null || assignUserId === NONE}
                  onClick={() =>
                    void run(
                      "Assignment",
                      `/admin/custom/commissions/${encodeURIComponent(id)}/assign`,
                      {
                        assigned_user_id: assignUserId === NONE ? null : assignUserId,
                        expected_aggregate_version: commission.aggregate_version,
                        private_note: assignNote.trim().length > 0 ? assignNote.trim() : null,
                      }
                    )
                  }
                >
                  Save assignment
                </Button>
              </div>
            </Container>
          )}

          {allowed("proof") && commission.status === "sculpting" && (
            <Container className="divide-y p-0">
              <div className="px-6 py-4">
                <Heading level="h2">Send proof</Heading>
              </div>
              <div className="flex flex-col gap-y-3 px-6 py-4">
                <Text size="small" className="text-ui-fg-subtle">
                  Sending a proof bumps the revision, binds the chosen asset to it and moves the
                  commission to Proof sent. Any approval in flight for the previous revision fails
                  its stale check.
                </Text>
                <div className="flex flex-col gap-y-1">
                  <Label size="small" htmlFor="proof-asset">
                    Available proof asset
                  </Label>
                  <Select value={proofAssetId} onValueChange={setProofAssetId}>
                    <Select.Trigger id="proof-asset">
                      <Select.Value placeholder="Choose an asset" />
                    </Select.Trigger>
                    <Select.Content>
                      <Select.Item value={NONE}>Choose an asset</Select.Item>
                      {proofAssets.map((asset) => (
                        <Select.Item key={asset.id} value={asset.id}>
                          {asset.display_filename}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select>
                  {proofAssets.length === 0 && (
                    <Text size="small" className="text-ui-fg-subtle">
                      No available proof asset yet. An upload becomes available once the media
                      worker has processed it.
                    </Text>
                  )}
                </div>
                <Button
                  size="small"
                  disabled={busy !== null || proofAssetId === NONE}
                  onClick={() =>
                    void run(
                      "Send proof",
                      `/admin/custom/commissions/${encodeURIComponent(id)}/proof`,
                      {
                        expected_status: "sculpting",
                        expected_aggregate_version: commission.aggregate_version,
                        asset_id: proofAssetId,
                      }
                    )
                  }
                >
                  Send proof
                </Button>
              </div>
            </Container>
          )}

          {allowed("price") && (
            <Container className="divide-y p-0">
              <div className="px-6 py-4">
                <Heading level="h2">Price</Heading>
              </div>
              <div className="flex flex-col gap-y-3 px-6 py-4">
                <Text size="small" className="text-ui-fg-subtle">
                  RON amounts, tax-inclusive, deposit plus balance must equal the total. The server
                  hashes the snapshot and refuses a stale version.
                </Text>
                <div className="flex flex-col gap-y-1">
                  <Label size="small" htmlFor="price-total">
                    Total (RON)
                  </Label>
                  <Input
                    id="price-total"
                    inputMode="decimal"
                    value={priceTotal}
                    onChange={(event) => setPriceTotal(event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-y-1">
                  <Label size="small" htmlFor="price-deposit">
                    Deposit (RON)
                  </Label>
                  <Input
                    id="price-deposit"
                    inputMode="decimal"
                    value={priceDeposit}
                    onChange={(event) => setPriceDeposit(event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-y-1">
                  <Label size="small" htmlFor="price-balance">
                    Balance (RON)
                  </Label>
                  <Input
                    id="price-balance"
                    inputMode="decimal"
                    value={priceBalance}
                    onChange={(event) => setPriceBalance(event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-y-1">
                  <Label size="small" htmlFor="price-version">
                    Pricing version
                  </Label>
                  <Input
                    id="price-version"
                    maxLength={64}
                    value={pricingVersion}
                    onChange={(event) => setPricingVersion(event.target.value)}
                  />
                </div>
                <Text size="xsmall" className="text-ui-fg-subtle">
                  {totalMinor !== null
                    ? `Total ${formatMoney(totalMinor, commission.currency_code ?? "ron")} · deposit ${
                        depositMinor ?? 0
                      } + balance ${balanceMinor ?? 0} bani`
                    : "Enter a total to see the stored minor units."}
                </Text>
                <Button
                  size="small"
                  disabled={busy !== null || !priceSplitValid}
                  onClick={() =>
                    void run(
                      "Price",
                      `/admin/custom/commissions/${encodeURIComponent(id)}/price`,
                      {
                        expected_aggregate_version: commission.aggregate_version,
                        snapshot: {
                          schema_version: 1,
                          pricing_version: pricingVersion.trim(),
                          currency_code: (commission.currency_code ?? "ron").toLowerCase(),
                          total_minor: totalMinor,
                          deposit_minor: depositMinor,
                          balance_minor: balanceMinor,
                        },
                      }
                    )
                  }
                >
                  Save price snapshot
                </Button>
              </div>
            </Container>
          )}

          {allowed("checkout") && commission.status === "balance_pending" && (
            <Container className="divide-y p-0">
              <div className="px-6 py-4">
                <Heading level="h2">Balance checkout</Heading>
              </div>
              <div className="flex flex-col gap-y-3 px-6 py-4">
                <Text size="small" className="text-ui-fg-subtle">
                  Creates (or replays) the balance charge and its card session from the stored
                  split. The payment link itself goes to the customer through the authenticated
                  account, not through chat.
                </Text>
                <Button
                  size="small"
                  disabled={busy !== null}
                  onClick={() => {
                    setBusy("Balance checkout")
                    setActionError(null)
                    setActionOk(null)
                    adminFetch<{ checkout: CheckoutResult }>(
                      `/admin/custom/commissions/${encodeURIComponent(id)}/checkout/balance`,
                      { method: "POST", body: {} }
                    )
                      .then((response) => {
                        setCheckout(response.checkout)
                        setActionOk("Balance checkout created")
                        return load()
                      })
                      .catch((cause) => setActionError(`Balance checkout failed — ${failureMessage(cause)}`))
                      .finally(() => setBusy(null))
                  }}
                >
                  Create balance checkout
                </Button>
                {checkout && (
                  <div className="flex flex-col gap-y-1">
                    <Text size="small">
                      Charge {checkout.charge_id} · {formatMoney(checkout.amount_minor, checkout.currency_code)}
                    </Text>
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      Payment collection {checkout.payment_collection_id}
                      {checkout.created ? "" : " (replayed)"}
                    </Text>
                  </div>
                )}
              </div>
            </Container>
          )}
        </div>
      </div>
    </div>
  )
}

export const config = defineRouteConfig({
  label: "Commission detail",
})

export default CommissionDetailPage
