import { useCallback, useEffect, useState } from "react"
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
} from "@medusajs/ui"

import { AdminApiError, adminFetch } from "../../lib/api"
import { formatDateTime } from "../../lib/format"
import {
  ADMIN_REVIEW_STATUSES,
  ratingStars,
  reviewStatusColor,
  type ReviewAction,
} from "../../lib/review-state"
import type {
  AdminReview,
  ReviewListResponse,
  ReviewModerationResponse,
} from "../../lib/types"

const PAGE_SIZE = 20

function failureMessage(error: unknown): string {
  if (error instanceof AdminApiError) return `${error.code}: ${error.message}`
  return error instanceof Error ? error.message : "Request failed"
}

function shortId(value: string | null): string {
  if (!value) return "—"
  return value.length > 14 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value
}

/**
 * The review moderation board (§9.8 item 6).
 *
 * A customer's words reach the public page only from here. The queue defaults to
 * `pending`, oldest first, because a review waiting a day is a customer who
 * wrote something and heard nothing; the two decisions are the only mutations the
 * API accepts, and the server refuses a second decision on the same row, so two
 * tabs cannot publish and reject the same review.
 *
 * Reject needs a reason in the UI as well as the field: a rejection the studio
 * cannot explain later is a support ticket, and the reason is stored on the row.
 */
const ReviewQueuePage = () => {
  const [status, setStatus] = useState<string>("pending")
  const [offset, setOffset] = useState<number>(0)
  const [list, setList] = useState<ReviewListResponse | null>(null)
  const [loading, setLoading] = useState<boolean>(true)
  const [error, setError] = useState<string | null>(null)

  const [busyId, setBusyId] = useState<string | null>(null)
  const [reasonFor, setReasonFor] = useState<string | null>(null)
  const [reason, setReason] = useState<string>("")
  const [actionError, setActionError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const params = new URLSearchParams()
      params.set("status", status)
      params.set("limit", String(PAGE_SIZE))
      params.set("offset", String(offset))
      setList(await adminFetch<ReviewListResponse>(`/admin/custom/reviews?${params.toString()}`))
    } catch (cause) {
      setError(failureMessage(cause))
      setList(null)
    } finally {
      setLoading(false)
    }
  }, [status, offset])

  useEffect(() => {
    void reload()
  }, [reload])

  const moderate = async (row: AdminReview, action: ReviewAction) => {
    setBusyId(row.id)
    setActionError(null)
    try {
      await adminFetch<ReviewModerationResponse>(
        `/admin/custom/reviews/${encodeURIComponent(row.id)}/moderate`,
        {
          method: "POST",
          body: {
            action,
            ...(action === "reject" && reason.trim().length > 0
              ? { reason: reason.trim() }
              : {}),
          },
        },
      )
      setReasonFor(null)
      setReason("")
      await reload()
    } catch (cause) {
      setActionError(failureMessage(cause))
    } finally {
      setBusyId(null)
    }
  }

  const rows: AdminReview[] = list?.reviews ?? []
  const total = list?.count ?? 0
  const first = rows.length === 0 ? 0 : offset + 1
  const last = offset + rows.length

  return (
    <Container className="divide-y p-0">
      <div className="flex flex-wrap items-center justify-between gap-2 px-6 py-4">
        <div>
          <Heading level="h1">Reviews</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            A review exists only for a delivered order line item. Nothing is
            public until it is published here, and the verified badge is derived
            from the order rather than claimed by the reviewer.
          </Text>
        </div>
        <Button size="small" variant="secondary" onClick={() => void reload()}>
          Refresh
        </Button>
      </div>

      <div className="flex flex-wrap items-end gap-3 px-6 py-4">
        <div className="w-52">
          <Label size="small" htmlFor="review-status">
            Status
          </Label>
          <Select
            value={status}
            onValueChange={(value) => {
              setStatus(value)
              setOffset(0)
            }}
          >
            <Select.Trigger id="review-status">
              <Select.Value />
            </Select.Trigger>
            <Select.Content>
              {ADMIN_REVIEW_STATUSES.map((value) => (
                <Select.Item key={value} value={value}>
                  {value}
                </Select.Item>
              ))}
            </Select.Content>
          </Select>
        </div>
      </div>

      {error ? (
        <div className="px-6 py-4">
          <Text size="small" className="text-ui-fg-error">
            {error}
          </Text>
        </div>
      ) : null}

      {actionError ? (
        <div className="px-6 py-4">
          <Text size="small" className="text-ui-fg-error">
            {actionError}
          </Text>
        </div>
      ) : null}

      {loading || rows.length === 0 ? (
        <div className="px-6 py-6">
          <Text size="small" className="text-ui-fg-subtle">
            {loading
              ? "Loading…"
              : `Nothing ${status === "pending" ? "waiting for a decision" : `in ${status}`}.`}
          </Text>
        </div>
      ) : (
        <Table>
          <Table.Header>
          <Table.Row>
            <Table.HeaderCell>Rating</Table.HeaderCell>
            <Table.HeaderCell>Review</Table.HeaderCell>
            <Table.HeaderCell>Order / product</Table.HeaderCell>
            <Table.HeaderCell>Written</Table.HeaderCell>
            <Table.HeaderCell>Status</Table.HeaderCell>
            <Table.HeaderCell />
          </Table.Row>
        </Table.Header>
          <Table.Body>
            {rows.map((row) => (
              <Table.Row key={row.id}>
                <Table.Cell>
                  <Text size="small">{ratingStars(row.rating)}</Text>
                  <Text size="xsmall" className="text-ui-fg-subtle">
                    {row.rating}/5
                  </Text>
                </Table.Cell>
                <Table.Cell>
                  {row.title ? (
                    <Text size="small" weight="plus">
                      {row.title}
                    </Text>
                  ) : null}
                  <Text size="small" className="text-ui-fg-subtle">
                    {row.body.length > 160 ? `${row.body.slice(0, 157)}…` : row.body}
                  </Text>
                  {row.photos.length > 0 ? (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {row.photos.map((photo) => (
                        <a
                          key={photo.id}
                          href={photo.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={`${photo.width}×${photo.height}`}
                        >
                          <img
                            src={photo.url}
                            alt="Customer photo"
                            width={56}
                            height={56}
                            style={{ objectFit: "cover", borderRadius: 6 }}
                          />
                        </a>
                      ))}
                    </div>
                  ) : null}
                </Table.Cell>
                <Table.Cell>
                  <Text size="xsmall" className="font-mono">
                    order {shortId(row.order_id)}
                  </Text>
                  <Text size="xsmall" className="font-mono text-ui-fg-subtle">
                    {row.product_id ? `product ${shortId(row.product_id)}` : "service"}
                  </Text>
                </Table.Cell>
                <Table.Cell>
                  <Text size="xsmall">{formatDateTime(row.created_at)}</Text>
                </Table.Cell>
                <Table.Cell>
                  <Badge color={reviewStatusColor(row.status)} size="2xsmall">
                    {row.status}
                  </Badge>
                  {row.moderation_reason ? (
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {row.moderation_reason}
                    </Text>
                  ) : null}
                </Table.Cell>
                <Table.Cell>
                  {row.status === "pending" ? (
                    <div className="flex flex-col items-end gap-2">
                      <div className="flex gap-2">
                        <Button
                          size="small"
                          variant="primary"
                          disabled={busyId === row.id}
                          onClick={() => void moderate(row, "publish")}
                        >
                          Publish
                        </Button>
                        <Button
                          size="small"
                          variant="danger"
                          disabled={busyId === row.id}
                          onClick={() => {
                            setReasonFor(reasonFor === row.id ? null : row.id)
                            setReason("")
                          }}
                        >
                          Reject
                        </Button>
                      </div>

                      {reasonFor === row.id ? (
                        <div className="flex w-64 items-end gap-2">
                          <div className="flex-1">
                            <Label size="xsmall" htmlFor={`reason-${row.id}`}>
                              Reason (stored, not shown publicly)
                            </Label>
                            <Input
                              id={`reason-${row.id}`}
                              size="small"
                              value={reason}
                              onChange={(event) => setReason(event.target.value)}
                              placeholder="off-topic, abusive, wrong product…"
                            />
                          </div>
                          <Button
                            size="small"
                            variant="danger"
                            disabled={busyId === row.id}
                            onClick={() => void moderate(row, "reject")}
                          >
                            Confirm
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {row.moderated_at ? formatDateTime(row.moderated_at) : "—"}
                    </Text>
                  )}
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
      )}

      <div className="flex items-center justify-between px-6 py-4">
        <Text size="small" className="text-ui-fg-subtle">
          {first}–{last} of {total}
        </Text>
        <div className="flex items-center gap-x-2">
          <Button
            size="small"
            variant="secondary"
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(offset - PAGE_SIZE, 0))}
          >
            Previous
          </Button>
          <Button
            size="small"
            variant="secondary"
            disabled={offset + PAGE_SIZE >= total}
            onClick={() => setOffset(offset + PAGE_SIZE)}
          >
            Next
          </Button>
        </div>
      </div>
    </Container>
  )
}

export const config = defineRouteConfig({
  label: "Reviews",
})

export default ReviewQueuePage
