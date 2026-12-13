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
} from "@medusajs/ui"
import { adminFetch, adminPageUrl, AdminApiError } from "../../lib/api"
import { ADMIN_QUOTE_STATUSES, quoteStatusColor } from "../../lib/quote-state"
import {
  formatDate,
  formatDateTime,
  formatMoney,
  humanize,
} from "../../lib/format"
import type {
  QuoteListResponse,
  QuoteSummary,
  StaffDirectory,
  StaffMember,
} from "../../lib/types"

const PAGE_SIZE = 20
const ALL = "__all__"

function staffName(member: StaffMember | undefined): string {
  if (!member) return "—"
  const full = `${member.first_name ?? ""} ${member.last_name ?? ""}`.trim()
  return full.length > 0 ? full : (member.email ?? member.id)
}

function failureMessage(error: unknown): string {
  if (error instanceof AdminApiError) return `${error.code}: ${error.message}`
  return error instanceof Error ? error.message : "Request failed"
}

/**
 * The staff quote queue (§9.7 item 2577).
 *
 * A route inside the dashboard is a client page, so this owns its own fetch.
 * Filters are the three the API supports (`status`, `assigned_staff_user_id`,
 * `owner_customer_id`); everything else is presentation. Every row is the same
 * summary the API returns, so a click into the detail page is a fresh read of
 * one shape rather than a client-side cache.
 */
const QuoteListPage = () => {
  const [status, setStatus] = useState<string>(ALL)
  const [assignee, setAssignee] = useState<string>(ALL)
  const [customer, setCustomer] = useState<string>("")
  const [offset, setOffset] = useState<number>(0)

  const [list, setList] = useState<QuoteListResponse | null>(null)
  const [loading, setLoading] = useState<boolean>(true)
  const [error, setError] = useState<string | null>(null)
  const [directory, setDirectory] = useState<StaffDirectory | null>(null)

  useEffect(() => {
    let cancelled = false
    adminFetch<StaffDirectory>("/admin/custom/staff")
      .then((data) => {
        if (!cancelled) setDirectory(data)
      })
      .catch(() => {
        // The picker degrades to "any assignee"; the queue itself still works.
        if (!cancelled) setDirectory(null)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const path = useMemo(() => {
    const params = new URLSearchParams()
    params.set("limit", String(PAGE_SIZE))
    params.set("offset", String(offset))
    if (status !== ALL) params.set("status", status)
    if (assignee !== ALL) params.set("assigned_staff_user_id", assignee)
    const trimmed = customer.trim()
    if (trimmed.length > 0) params.set("owner_customer_id", trimmed)
    return `/admin/custom/quotes?${params.toString()}`
  }, [status, assignee, customer, offset])

  const reload = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await adminFetch<QuoteListResponse>(path)
      setList(data)
    } catch (cause) {
      setError(failureMessage(cause))
      setList(null)
    } finally {
      setLoading(false)
    }
  }, [path])

  useEffect(() => {
    void reload()
  }, [reload])

  const byId = useMemo(() => {
    const map = new Map<string, StaffMember>()
    for (const member of directory?.staff ?? []) map.set(member.id, member)
    return map
  }, [directory])

  const rows: QuoteSummary[] = list?.quotes ?? []
  const total = list?.count ?? 0
  const first = rows.length === 0 ? 0 : offset + 1
  const last = offset + rows.length

  const resetFilters = () => {
    setStatus(ALL)
    setAssignee(ALL)
    setCustomer("")
    setOffset(0)
  }

  return (
    <Container className="divide-y p-0">
      <div className="flex flex-wrap items-center justify-between gap-2 px-6 py-4">
        <div>
          <Heading level="h1">Quotes</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            Custom-print queue. A quote is priced by staff until the approved
            pricing engine exists; no automatic estimate is invented here.
          </Text>
        </div>
        <Button size="small" variant="secondary" onClick={() => void reload()}>
          Refresh
        </Button>
      </div>

      <div className="flex flex-wrap items-end gap-4 px-6 py-4">
        <div className="flex flex-col gap-y-1">
          <Label size="small" htmlFor="quote-status-filter">
            Status
          </Label>
          <Select
            value={status}
            onValueChange={(value) => {
              setStatus(value)
              setOffset(0)
            }}
          >
            <Select.Trigger id="quote-status-filter" className="w-52">
              <Select.Value placeholder="Any status" />
            </Select.Trigger>
            <Select.Content>
              <Select.Item value={ALL}>Any status</Select.Item>
              {ADMIN_QUOTE_STATUSES.map((value) => (
                <Select.Item key={value} value={value}>
                  {humanize(value)}
                </Select.Item>
              ))}
            </Select.Content>
          </Select>
        </div>

        <div className="flex flex-col gap-y-1">
          <Label size="small" htmlFor="quote-assignee-filter">
            Assignee
          </Label>
          <Select
            value={assignee}
            onValueChange={(value) => {
              setAssignee(value)
              setOffset(0)
            }}
          >
            <Select.Trigger id="quote-assignee-filter" className="w-52">
              <Select.Value placeholder="Any assignee" />
            </Select.Trigger>
            <Select.Content>
              <Select.Item value={ALL}>Any assignee</Select.Item>
              {(directory?.staff ?? []).map((member) => (
                <Select.Item key={member.id} value={member.id}>
                  {staffName(member)}
                </Select.Item>
              ))}
            </Select.Content>
          </Select>
        </div>

        <div className="flex flex-col gap-y-1">
          <Label size="small" htmlFor="quote-customer-filter">
            Customer id
          </Label>
          <Input
            id="quote-customer-filter"
            className="w-64"
            placeholder="cus_…"
            value={customer}
            onChange={(event) => {
              setCustomer(event.target.value)
              setOffset(0)
            }}
          />
        </div>

        <Button size="small" variant="transparent" onClick={resetFilters}>
          Clear filters
        </Button>
      </div>

      {error && (
        <div className="px-6 py-4">
          <Text size="small" className="text-ui-fg-error">
            {error}
          </Text>
        </div>
      )}

      <div className="px-6 py-4">
        {loading && rows.length === 0 ? (
          <Text size="small" className="text-ui-fg-subtle">
            Loading quotes…
          </Text>
        ) : rows.length === 0 ? (
          <div className="flex flex-col gap-y-1 py-6">
            <Text weight="plus">No quotes match these filters.</Text>
            <Text size="small" className="text-ui-fg-subtle">
              A quote appears here as soon as a signed-in customer starts one
              from the custom-printing page.
            </Text>
          </div>
        ) : (
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Quote</Table.HeaderCell>
                <Table.HeaderCell>Status</Table.HeaderCell>
                <Table.HeaderCell>Customer</Table.HeaderCell>
                <Table.HeaderCell>Assignee</Table.HeaderCell>
                <Table.HeaderCell className="text-right">Total</Table.HeaderCell>
                <Table.HeaderCell>Expires</Table.HeaderCell>
                <Table.HeaderCell>Version</Table.HeaderCell>
                <Table.HeaderCell>Updated</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {rows.map((row) => (
                <Table.Row key={row.id} className="cursor-pointer">
                  <Table.Cell>
                    <a
                      className="flex flex-col gap-y-0.5"
                      href={adminPageUrl(`/quotes/${row.id}`)}
                      onClick={(event) => {
                        if (event.metaKey || event.ctrlKey) return
                        event.preventDefault()
                        window.location.assign(adminPageUrl(`/quotes/${row.id}`))
                      }}
                    >
                      <Text size="small" leading="compact" weight="plus">
                        {row.id}
                      </Text>
                      <Text size="small" leading="compact" className="text-ui-fg-subtle">
                        {humanize(row.process_key)} · {humanize(row.material_key)} ·{" "}
                        {humanize(row.finish_key)} · ×{row.quantity}
                      </Text>
                    </a>
                  </Table.Cell>
                  <Table.Cell>
                    <Badge size="2xsmall" color={quoteStatusColor(row.status)}>
                      {humanize(row.status)}
                    </Badge>
                  </Table.Cell>
                  <Table.Cell>
                    <Text size="small">{row.owner_customer_id}</Text>
                  </Table.Cell>
                  <Table.Cell>
                    <Text size="small">
                      {row.assigned_staff_user_id
                        ? staffName(byId.get(row.assigned_staff_user_id))
                        : "Unassigned"}
                    </Text>
                  </Table.Cell>
                  <Table.Cell className="text-right">
                    <Text size="small">
                      {formatMoney(
                        row.pricing?.total_minor ?? null,
                        row.pricing?.currency_code ?? "ron",
                      )}
                    </Text>
                  </Table.Cell>
                  <Table.Cell>
                    <Text size="small">{formatDate(row.expires_at)}</Text>
                  </Table.Cell>
                  <Table.Cell>
                    <Text size="small">
                      v{row.aggregate_version} · r{row.spec_revision}
                    </Text>
                  </Table.Cell>
                  <Table.Cell>
                    <Text size="small" className="text-ui-fg-subtle">
                      {formatDateTime(row.updated_at)}
                    </Text>
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        )}
      </div>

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
  label: "Quotes",
})

export default QuoteListPage
