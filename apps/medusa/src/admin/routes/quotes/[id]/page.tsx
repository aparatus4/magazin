import { useCallback, useEffect, useMemo, useState } from "react"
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
import {
  formatBytes,
  formatDate,
  formatDateTime,
  formatMoney,
  humanize,
} from "../../../lib/format"
import {
  canQuoteAct,
  quoteAssetColor,
  quoteStatusColor,
} from "../../../lib/quote-state"
import { computeQuoteSnapshot } from "../../../lib/quote-pricing"
import type {
  QuoteAnalysis,
  QuoteAsset,
  QuoteDetail,
  QuoteDetailResponse,
  QuoteMeshFacts,
  StaffDirectory,
  StaffMember,
} from "../../../lib/types"

const NONE = "__none__"

function currentQuoteId(): string {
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

function isMeshFacts(analysis: QuoteAnalysis): analysis is QuoteAnalysis & QuoteMeshFacts {
  return analysis.result !== "rejected"
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-y-0.5">
      <Text size="xsmall" className="text-ui-fg-subtle">
        {label}
      </Text>
      <Text size="small">{value}</Text>
    </div>
  )
}

function num(value: string, fallback = 0): number {
  const parsed = Number(value.replace(",", "."))
  return Number.isFinite(parsed) ? parsed : fallback
}

function int(value: string): number {
  return Math.max(Math.trunc(num(value, 0)), 0)
}

/**
 * The quote detail board (§9.7 item 2577).
 *
 * Everything here is a call to `/admin/custom/quotes/**`; the board owns no
 * rules of its own. Every mutation sends the `aggregate_version` it rendered,
 * so a second staff tab cannot silently overwrite a decision made in the first —
 * a stale tab gets `STALE_STATE` and the error is shown instead of swallowed.
 *
 * The price card computes the documented formula as a preview but submits the
 * integers it displays: staff set the rates, and the server owns the snapshot
 * digest. It never derives machine time from the browser geometry — the volume
 * comes from the parser's own facts, and machine seconds must be stated.
 */
const QuoteDetailPage = () => {
  const id = currentQuoteId()

  const [detail, setDetail] = useState<QuoteDetail | null>(null)
  const [directory, setDirectory] = useState<StaffDirectory | null>(null)
  const [loading, setLoading] = useState<boolean>(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState<boolean>(false)

  const [assignTarget, setAssignTarget] = useState<string>(NONE)
  const [assignNote, setAssignNote] = useState<string>("")
  const [reviewMessage, setReviewMessage] = useState<string>("")
  const [reviewNote, setReviewNote] = useState<string>("")
  const [replacementMessage, setReplacementMessage] = useState<string>("")
  const [sendMessage, setSendMessage] = useState<string>("")

  const [pricingVersion, setPricingVersion] = useState<string>("staff-1")
  const [volumeCm3, setVolumeCm3] = useState<string>("")
  const [machineSeconds, setMachineSeconds] = useState<string>("")
  const [materialRate, setMaterialRate] = useState<string>("")
  const [machineRate, setMachineRate] = useState<string>("")
  const [setupMinor, setSetupMinor] = useState<string>("0")
  const [postprocessMinor, setPostprocessMinor] = useState<string>("0")
  const [minimumMinor, setMinimumMinor] = useState<string>("0")
  const [marginBps, setMarginBps] = useState<string>("10000")
  const [priceMessage, setPriceMessage] = useState<string>("")
  const [priceNote, setPriceNote] = useState<string>("")
  const [expiresAt, setExpiresAt] = useState<string>(() => {
    const date = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000)
    return date.toISOString().slice(0, 16)
  })

  const reload = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await adminFetch<QuoteDetailResponse>(
        `/admin/custom/quotes/${encodeURIComponent(id)}`,
      )
      setDetail(data.quote)
      setAssignTarget(data.quote.assigned_staff_user_id ?? NONE)
    } catch (cause) {
      setError(failureMessage(cause))
      setDetail(null)
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    void reload()
  }, [reload])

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

  const run = async (label: string, work: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await work()
      setNotice(label)
      await reload()
    } catch (cause) {
      setError(failureMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  const roles = directory?.viewer.roles ?? []
  const quote = detail
  const analysis = quote?.analysis ?? null
  const mesh = analysis && isMeshFacts(analysis) ? analysis : null

  const computed = useMemo(
    () =>
      computeQuoteSnapshot({
        pricing_version: pricingVersion.trim() || "staff-1",
        currency_code: (quote?.pricing?.currency_code ?? "ron").toLowerCase(),
        quantity: quote?.quantity ?? 1,
        volume_cm3: num(volumeCm3),
        machine_seconds: num(machineSeconds),
        material_rate_minor_per_cm3: num(materialRate),
        machine_rate_minor_per_second: num(machineRate),
        setup_minor: int(setupMinor),
        postprocess_minor: int(postprocessMinor),
        minimum_minor: int(minimumMinor),
        margin_bps: int(marginBps),
      }),
    [
      pricingVersion,
      quote?.pricing?.currency_code,
      quote?.quantity,
      volumeCm3,
      machineSeconds,
      materialRate,
      machineRate,
      setupMinor,
      postprocessMinor,
      minimumMinor,
      marginBps,
    ],
  )

  const loadVolumeFromAnalysis = () => {
    if (!mesh) return
    setVolumeCm3((mesh.volume_mm3 / 1000).toFixed(3))
  }

  const previewAsset = async (asset: QuoteAsset) => {
    setError(null)
    try {
      const signed = await adminFetch<{ url: string; expires_at: string }>(
        `/admin/custom/quotes/${encodeURIComponent(id)}/assets/${encodeURIComponent(
          asset.id,
        )}/preview`,
      )
      window.open(signed.url, "_blank", "noopener,noreferrer")
    } catch (cause) {
      setError(failureMessage(cause))
    }
  }

  if (loading && !quote) {
    return (
      <Container>
        <Text size="small" className="text-ui-fg-subtle">
          Loading quote…
        </Text>
      </Container>
    )
  }

  if (!quote) {
    return (
      <Container className="flex flex-col gap-y-2">
        <Heading level="h1">Quote</Heading>
        <Text size="small" className="text-ui-fg-error">
          {error ?? "Quote not found."}
        </Text>
        <Button size="small" variant="secondary" onClick={() => void reload()}>
          Retry
        </Button>
      </Container>
    )
  }

  const isReview = quote.status === "review_required"
  const isEstimated = quote.status === "estimated"
  const assignable = directory?.staff ?? []

  return (
    <div className="flex flex-col gap-y-4">
      <Container className="divide-y p-0">
        <div className="flex flex-wrap items-start justify-between gap-2 px-6 py-4">
          <div className="flex flex-col gap-y-1">
            <div className="flex items-center gap-x-2">
              <Heading level="h1">Quote {quote.id}</Heading>
              <Badge size="2xsmall" color={quoteStatusColor(quote.status)}>
                {humanize(quote.status)}
              </Badge>
            </div>
            <Text size="small" className="text-ui-fg-subtle">
              v{quote.aggregate_version} · r{quote.spec_revision} · updated{" "}
              {formatDateTime(quote.updated_at)}
            </Text>
          </div>
          <div className="flex items-center gap-x-2">
            <Button size="small" variant="secondary" onClick={() => void reload()}>
              Refresh
            </Button>
            <Button
              size="small"
              variant="transparent"
              onClick={() => window.location.assign(adminPageUrl("/quotes"))}
            >
              All quotes
            </Button>
          </div>
        </div>

        {error && (
          <div className="px-6 py-3">
            <Text size="small" className="text-ui-fg-error">
              {error}
            </Text>
          </div>
        )}
        {notice && (
          <div className="px-6 py-3">
            <Text size="small" className="text-ui-fg-interactive">
              {notice}
            </Text>
          </div>
        )}

        <div className="grid grid-cols-2 gap-4 px-6 py-4 md:grid-cols-4">
          <Fact label="Customer" value={quote.owner_customer_id} />
          <Fact
            label="Assignee"
            value={
              quote.assigned_staff_user_id
                ? staffName(assignable.find((m) => m.id === quote.assigned_staff_user_id))
                : "Unassigned"
            }
          />
          <Fact
            label="Options"
            value={`${humanize(quote.process_key)} · ${humanize(
              quote.material_key,
            )} · ${humanize(quote.finish_key)}`}
          />
          <Fact label="Quantity" value={quote.quantity} />
          <Fact
            label="Infill"
            value={quote.infill_percent === null ? "—" : `${quote.infill_percent}%`}
          />
          <Fact
            label="Layer height"
            value={
              quote.layer_height_mm === null ? "—" : `${quote.layer_height_mm} mm`
            }
          />
          <Fact label="Expires" value={formatDate(quote.expires_at)} />
          <Fact label="Accepted" value={formatDateTime(quote.accepted_at)} />
        </div>

        {quote.customer_notes && (
          <div className="px-6 py-4">
            <Fact label="Customer notes" value={quote.customer_notes} />
          </div>
        )}

        {(quote.order_ids.length > 0 || quote.cart_ids.length > 0) && (
          <div className="flex flex-wrap gap-6 px-6 py-4">
            <div className="flex flex-col gap-y-1">
              <Text size="xsmall" className="text-ui-fg-subtle">
                Orders
              </Text>
              {quote.order_ids.length === 0 ? (
                <Text size="small">—</Text>
              ) : (
                quote.order_ids.map((orderId) => (
                  <a
                    key={orderId}
                    className="text-ui-fg-interactive text-sm underline"
                    href={adminPageUrl(`/orders/${orderId}`)}
                  >
                    {orderId}
                  </a>
                ))
              )}
            </div>
            <div className="flex flex-col gap-y-1">
              <Text size="xsmall" className="text-ui-fg-subtle">
                Checkout carts
              </Text>
              <Text size="small">
                {quote.cart_ids.length === 0 ? "—" : quote.cart_ids.join(", ")}
              </Text>
            </div>
          </div>
        )}
      </Container>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Container className="divide-y p-0">
          <div className="px-6 py-4">
            <Heading level="h2">Model</Heading>
            <Text size="small" className="text-ui-fg-subtle">
              Sanitized filename and parser facts. The file itself is read
              through a five-minute signed URL and only once the pipeline has
              accepted it.
            </Text>
          </div>
          <div className="px-6 py-4">
            {quote.assets.length === 0 ? (
              <Text size="small" className="text-ui-fg-subtle">
                No model uploaded yet.
              </Text>
            ) : (
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.HeaderCell>File</Table.HeaderCell>
                    <Table.HeaderCell>State</Table.HeaderCell>
                    <Table.HeaderCell>Scan</Table.HeaderCell>
                    <Table.HeaderCell>Size</Table.HeaderCell>
                    <Table.HeaderCell>Revision</Table.HeaderCell>
                    <Table.HeaderCell>Attempts</Table.HeaderCell>
                    <Table.HeaderCell />
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {quote.assets.map((asset) => (
                    <Table.Row key={asset.id}>
                      <Table.Cell>
                        <Text size="small">{asset.display_filename}</Text>
                        <Text size="xsmall" className="text-ui-fg-subtle">
                          {asset.extension.toUpperCase()} · {asset.content_type}
                        </Text>
                      </Table.Cell>
                      <Table.Cell>
                        <Badge size="2xsmall" color={quoteAssetColor(asset.state)}>
                          {humanize(asset.state)}
                        </Badge>
                      </Table.Cell>
                      <Table.Cell>
                        <Text size="small">{humanize(asset.virus_scan_state)}</Text>
                      </Table.Cell>
                      <Table.Cell>
                        <Text size="small">{formatBytes(asset.byte_size)}</Text>
                      </Table.Cell>
                      <Table.Cell>
                        <Text size="small">r{asset.spec_revision}</Text>
                      </Table.Cell>
                      <Table.Cell>
                        <Text size="small">
                          finalize {asset.finalize_attempt_count} · parse{" "}
                          {asset.parse_attempt_count}
                        </Text>
                      </Table.Cell>
                      <Table.Cell>
                        <Button
                          size="small"
                          variant="secondary"
                          disabled={asset.state !== "accepted"}
                          onClick={() => void previewAsset(asset)}
                        >
                          Preview
                        </Button>
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table>
            )}
          </div>

          <div className="grid grid-cols-2 gap-4 px-6 py-4 md:grid-cols-3">
            <Fact
              label="Parser"
              value={analysis ? analysis.parser_version : "—"}
            />
            <Fact
              label="Result"
              value={analysis ? humanize(analysis.result) : "Not analysed"}
            />
            {mesh ? (
              <>
                <Fact label="Unit" value={mesh.unit} />
                <Fact
                  label="Dimensions"
                  value={`${mesh.bounds_mm.x.toFixed(1)} × ${mesh.bounds_mm.y.toFixed(
                    1,
                  )} × ${mesh.bounds_mm.z.toFixed(1)} mm`}
                />
                <Fact
                  label="Volume"
                  value={`${(mesh.volume_mm3 / 1000).toFixed(3)} cm³`}
                />
                <Fact
                  label="Triangles"
                  value={mesh.triangle_count.toLocaleString("en-GB")}
                />
                <Fact
                  label="Vertices"
                  value={mesh.vertex_count.toLocaleString("en-GB")}
                />
                <Fact label="Components" value={mesh.component_count} />
                <Fact label="Watertight" value={mesh.watertight ? "Yes" : "No"} />
                <Fact label="Manifold" value={mesh.manifold ? "Yes" : "No"} />
                {mesh.reasons.length > 0 ? (
                  <Fact
                    label="Review reasons"
                    value={
                      <span className="flex flex-wrap gap-1">
                        {mesh.reasons.map((reason) => (
                          <Badge key={reason} size="2xsmall" color="orange">
                            {humanize(reason)}
                          </Badge>
                        ))}
                      </span>
                    }
                  />
                ) : null}
              </>
            ) : analysis && analysis.result === "rejected" ? (
              <Fact label="Reason" value={analysis.reason} />
            ) : null}
          </div>
        </Container>

        <Container className="divide-y p-0">
          <div className="px-6 py-4">
            <Heading level="h2">Price</Heading>
            <Text size="small" className="text-ui-fg-subtle">
              The stored snapshot is what the customer accepted; the digest is
              recalculated by the server, never trusted from this form.
            </Text>
          </div>
          <div className="px-6 py-4">
            {quote.pricing ? (
              <div className="grid grid-cols-2 gap-4">
                <Fact
                  label="Unit"
                  value={formatMoney(
                    quote.pricing.unit_minor,
                    quote.pricing.currency_code,
                  )}
                />
                <Fact
                  label="Total"
                  value={formatMoney(
                    quote.pricing.total_minor,
                    quote.pricing.currency_code,
                  )}
                />
                <Fact label="Pricing version" value={quote.pricing.pricing_version} />
                <Fact
                  label="Material"
                  value={formatMoney(
                    quote.pricing.material_minor,
                    quote.pricing.currency_code,
                  )}
                />
                <Fact
                  label="Machine"
                  value={formatMoney(
                    quote.pricing.machine_minor,
                    quote.pricing.currency_code,
                  )}
                />
                <Fact
                  label="Margin"
                  value={`${(quote.pricing.margin_bps / 100).toFixed(2)}%`}
                />
                <Fact
                  label="Digest"
                  value={
                    quote.pricing_snapshot_sha256 ? (
                      <span className="font-mono text-ui-fg-subtle">
                        {quote.pricing_snapshot_sha256.slice(0, 16)}…
                      </span>
                    ) : (
                      "—"
                    )
                  }
                />
              </div>
            ) : (
              <Text size="small" className="text-ui-fg-subtle">
                No price yet. A quote is sent only after staff price it.
              </Text>
            )}
          </div>
        </Container>
      </div>

      <Container className="divide-y p-0">
        <div className="px-6 py-4">
          <Heading level="h2">Actions</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            Each control sends the version above. A stale tab is answered
            STALE_STATE rather than overwriting a newer decision.
          </Text>
        </div>

        <div className="grid grid-cols-1 gap-4 px-6 py-4 lg:grid-cols-2">
          <div className="flex flex-col gap-y-2">
            <Text weight="plus" size="small">
              Assignment
            </Text>
            <Select value={assignTarget} onValueChange={setAssignTarget}>
              <Select.Trigger className="w-full">
                <Select.Value placeholder="Unassigned" />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value={NONE}>Unassigned</Select.Item>
                {assignable.map((member) => (
                  <Select.Item key={member.id} value={member.id}>
                    {staffName(member)}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>
            <Input
              placeholder="Private note (staff only)"
              value={assignNote}
              onChange={(event) => setAssignNote(event.target.value)}
            />
            <Button
              size="small"
              disabled={busy || !canQuoteAct(roles, "assign")}
              onClick={() =>
                void run("Assignment saved.", () =>
                  adminFetch(`/admin/custom/quotes/${id}/assign`, {
                    method: "POST",
                    body: {
                      assigned_staff_user_id:
                        assignTarget === NONE ? null : assignTarget,
                      expected_aggregate_version: quote.aggregate_version,
                      private_note: assignNote.trim() || null,
                    },
                  }),
                )
              }
            >
              Save assignment
            </Button>
          </div>

          <div className="flex flex-col gap-y-2">
            <Text weight="plus" size="small">
              Review decision
            </Text>
            <Textarea
              placeholder="Message to the customer"
              value={reviewMessage}
              onChange={(event) => setReviewMessage(event.target.value)}
            />
            <Input
              placeholder="Private note (staff only)"
              value={reviewNote}
              onChange={(event) => setReviewNote(event.target.value)}
            />
            <div className="flex items-center gap-x-2">
              <Button
                size="small"
                disabled={busy || !isReview || !canQuoteAct(roles, "approve")}
                onClick={() =>
                  void run("Quote approved for pricing.", () =>
                    adminFetch(`/admin/custom/quotes/${id}/approve`, {
                      method: "POST",
                      body: {
                        expected_status: "review_required",
                        expected_aggregate_version: quote.aggregate_version,
                        message: reviewMessage.trim() || null,
                        private_note: reviewNote.trim() || null,
                      },
                    }),
                  )
                }
              >
                Approve
              </Button>
              <Button
                size="small"
                variant="danger"
                disabled={busy || !isReview || !canQuoteAct(roles, "reject")}
                onClick={() =>
                  void run("Quote rejected.", () =>
                    adminFetch(`/admin/custom/quotes/${id}/reject`, {
                      method: "POST",
                      body: {
                        expected_status: "review_required",
                        expected_aggregate_version: quote.aggregate_version,
                        message: reviewMessage.trim() || null,
                        private_note: reviewNote.trim() || null,
                      },
                    }),
                  )
                }
              >
                Reject
              </Button>
            </div>
            <Text size="xsmall" className="text-ui-fg-subtle">
              A rejection requires a customer-visible message.
            </Text>
          </div>

          <div className="flex flex-col gap-y-2">
            <Text weight="plus" size="small">
              Request a replacement upload
            </Text>
            <Input
              placeholder="What should the customer re-upload?"
              value={replacementMessage}
              onChange={(event) => setReplacementMessage(event.target.value)}
            />
            <Button
              size="small"
              variant="secondary"
              disabled={
                busy ||
                !(isReview || isEstimated) ||
                !canQuoteAct(roles, "replacement")
              }
              onClick={() =>
                void run("Replacement requested.", () =>
                  adminFetch(`/admin/custom/quotes/${id}/replacement-upload`, {
                    method: "POST",
                    body: {
                      expected_aggregate_version: quote.aggregate_version,
                      message: replacementMessage.trim() || null,
                    },
                  }),
                )
              }
            >
              Request replacement
            </Button>
            <Text size="xsmall" className="text-ui-fg-subtle">
              Records the request and notifies the customer; the status stays
              where it is until they upload again.
            </Text>
          </div>

          <div className="flex flex-col gap-y-2">
            <Text weight="plus" size="small">
              Send an existing price
            </Text>
            <Input
              placeholder="Message to the customer"
              value={sendMessage}
              onChange={(event) => setSendMessage(event.target.value)}
            />
            <Button
              size="small"
              disabled={
                busy ||
                !isEstimated ||
                !quote.pricing ||
                !canQuoteAct(roles, "send")
              }
              onClick={() =>
                void run("Quote sent.", () =>
                  adminFetch(`/admin/custom/quotes/${id}/send`, {
                    method: "POST",
                    body: {
                      expected_status: "estimated",
                      expected_aggregate_version: quote.aggregate_version,
                      message: sendMessage.trim() || null,
                    },
                  }),
                )
              }
            >
              Send quote
            </Button>
            <Text size="xsmall" className="text-ui-fg-subtle">
              Sending a priced quote is one act: use the price form below.
            </Text>
          </div>
        </div>

        <div className="flex flex-col gap-y-3 px-6 py-4">
          <Text weight="plus" size="small">
            Price this quote and send it
          </Text>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <div className="flex flex-col gap-y-1">
              <Label size="small" htmlFor="quote-pricing-version">
                Pricing version
              </Label>
              <Input
                id="quote-pricing-version"
                value={pricingVersion}
                onChange={(event) => setPricingVersion(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-y-1">
              <Label size="small" htmlFor="quote-volume">
                Volume (cm³)
              </Label>
              <Input
                id="quote-volume"
                value={volumeCm3}
                onChange={(event) => setVolumeCm3(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-y-1">
              <Label size="small" htmlFor="quote-machine-seconds">
                Machine seconds
              </Label>
              <Input
                id="quote-machine-seconds"
                value={machineSeconds}
                onChange={(event) => setMachineSeconds(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-y-1">
              <Label size="small" htmlFor="quote-material-rate">
                Material (bani/cm³)
              </Label>
              <Input
                id="quote-material-rate"
                value={materialRate}
                onChange={(event) => setMaterialRate(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-y-1">
              <Label size="small" htmlFor="quote-machine-rate">
                Machine (bani/s)
              </Label>
              <Input
                id="quote-machine-rate"
                value={machineRate}
                onChange={(event) => setMachineRate(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-y-1">
              <Label size="small" htmlFor="quote-setup">
                Setup (bani)
              </Label>
              <Input
                id="quote-setup"
                value={setupMinor}
                onChange={(event) => setSetupMinor(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-y-1">
              <Label size="small" htmlFor="quote-postprocess">
                Post-process (bani)
              </Label>
              <Input
                id="quote-postprocess"
                value={postprocessMinor}
                onChange={(event) => setPostprocessMinor(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-y-1">
              <Label size="small" htmlFor="quote-minimum">
                Minimum (bani)
              </Label>
              <Input
                id="quote-minimum"
                value={minimumMinor}
                onChange={(event) => setMinimumMinor(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-y-1">
              <Label size="small" htmlFor="quote-margin">
                Margin (basis points)
              </Label>
              <Input
                id="quote-margin"
                value={marginBps}
                onChange={(event) => setMarginBps(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-y-1">
              <Label size="small" htmlFor="quote-expiry">
                Expires
              </Label>
              <Input
                id="quote-expiry"
                type="datetime-local"
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-y-1">
              <Label size="small" htmlFor="quote-price-message">
                Customer message
              </Label>
              <Input
                id="quote-price-message"
                value={priceMessage}
                onChange={(event) => setPriceMessage(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-y-1">
              <Label size="small" htmlFor="quote-price-note">
                Private note
              </Label>
              <Input
                id="quote-price-note"
                value={priceNote}
                onChange={(event) => setPriceNote(event.target.value)}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <Text size="small">
              Material{" "}
              {formatMoney(
                computed.snapshot.material_minor,
                computed.snapshot.currency_code,
              )}{" "}
              · Machine{" "}
              {formatMoney(
                computed.snapshot.machine_minor,
                computed.snapshot.currency_code,
              )}{" "}
              · Unit{" "}
              <span className="font-medium">
                {formatMoney(
                  computed.snapshot.unit_minor,
                  computed.snapshot.currency_code,
                )}
              </span>{" "}
              · Total{" "}
              <span className="font-medium">
                {formatMoney(
                  computed.snapshot.total_minor,
                  computed.snapshot.currency_code,
                )}
              </span>
              {computed.minimum_applied ? " · minimum charge applied" : ""}
            </Text>
            <Button
              size="small"
              variant="secondary"
              disabled={!mesh}
              onClick={loadVolumeFromAnalysis}
            >
              Use parsed volume
            </Button>
            <Button
              size="small"
              disabled={
                busy ||
                !(isReview || isEstimated) ||
                !canQuoteAct(roles, "price") ||
                computed.snapshot.unit_minor <= 0 ||
                expiresAt.length === 0
              }
              onClick={() =>
                void run("Quote priced and sent.", () =>
                  adminFetch(`/admin/custom/quotes/${id}/price`, {
                    method: "POST",
                    body: {
                      expected_aggregate_version: quote.aggregate_version,
                      snapshot: computed.snapshot,
                      expires_at: new Date(expiresAt).toISOString(),
                      message: priceMessage.trim() || null,
                      private_note: priceNote.trim() || null,
                    },
                  }),
                )
              }
            >
              Price and send
            </Button>
          </div>
        </div>
      </Container>

      <Container className="divide-y p-0">
        <div className="px-6 py-4">
          <Heading level="h2">Audit trail</Heading>
        </div>
        <div className="px-6 py-4">
          {quote.events.length === 0 ? (
            <Text size="small" className="text-ui-fg-subtle">
              No events recorded.
            </Text>
          ) : (
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.HeaderCell>When</Table.HeaderCell>
                  <Table.HeaderCell>Event</Table.HeaderCell>
                  <Table.HeaderCell>Edge</Table.HeaderCell>
                  <Table.HeaderCell>Actor</Table.HeaderCell>
                  <Table.HeaderCell>Customer message</Table.HeaderCell>
                  <Table.HeaderCell>Private note</Table.HeaderCell>
                  <Table.HeaderCell>Version</Table.HeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {quote.events.map((event) => (
                  <Table.Row key={event.id}>
                    <Table.Cell>
                      <Text size="small">{formatDateTime(event.created_at)}</Text>
                    </Table.Cell>
                    <Table.Cell>
                      <Text size="small">{humanize(event.event_type)}</Text>
                    </Table.Cell>
                    <Table.Cell>
                      <Text size="small" className="text-ui-fg-subtle">
                        {event.from_status ?? "—"} → {event.to_status ?? "—"}
                      </Text>
                    </Table.Cell>
                    <Table.Cell>
                      <Text size="small">{event.actor_type}</Text>
                    </Table.Cell>
                    <Table.Cell>
                      <Text size="small">{event.public_message ?? "—"}</Text>
                    </Table.Cell>
                    <Table.Cell>
                      <Text size="small" className="text-ui-fg-subtle">
                        {event.private_note ?? "—"}
                      </Text>
                    </Table.Cell>
                    <Table.Cell>
                      <Text size="small">
                        v{event.aggregate_version} · r{event.spec_revision}
                      </Text>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          )}
        </div>
      </Container>
    </div>
  )
}

export const config = defineRouteConfig({
  label: "Quotes",
})

export default QuoteDetailPage
