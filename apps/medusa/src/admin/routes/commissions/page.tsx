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
import { ADMIN_STATUSES } from "../../lib/commission-state"
import {
  formatDate,
  formatDateTime,
  formatMoney,
  humanize,
  statusColor,
} from "../../lib/format"
import type {
  CommissionListResponse,
  CommissionSummary,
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
 * The staff work queue (§9.6 "Admin commission board").
 *
 * Server-rendered lists are not an option inside the dashboard — a route here is
 * a client page — so this page owns its own fetch. Filters are the three the API
 * supports (`status`, `assigned_user_id`, `due_before`); everything else is
 * presentation. The rows are the same summary the API returns, so a click into
 * the detail page is a fresh read of one shape, not a client-side cache.
 */
const CommissionListPage = () => {
  const [status, setStatus] = useState<string>(ALL)
  const [artist, setArtist] = useState<string>(ALL)
  const [dueBefore, setDueBefore] = useState<string>("")
  const [offset, setOffset] = useState<number>(0)

  const [list, setList] = useState<CommissionListResponse | null>(null)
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
        // The picker degrades to "unassigned only"; the queue itself still works.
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
    if (artist !== ALL) params.set("assigned_user_id", artist)
    if (dueBefore.length > 0) {
      // The API takes an ISO instant; a date input means "end of that day", so a
      // commission due on the chosen day is still included.
      const instant = new Date(`${dueBefore}T23:59:59.999Z`)
      if (!Number.isNaN(instant.getTime())) params.set("due_before", instant.toISOString())
    }
    return `/admin/custom/commissions?${params.toString()}`
  }, [status, artist, dueBefore, offset])

  const reload = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await adminFetch<CommissionListResponse>(path)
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

  const artists = useMemo(
    () => (directory?.staff ?? []).filter((member) => member.roles.includes("artist")),
    [directory]
  )

  const byId = useMemo(() => {
    const map = new Map<string, StaffMember>()
    for (const member of directory?.staff ?? []) map.set(member.id, member)
    return map
  }, [directory])

  const rows: CommissionSummary[] = list?.commissions ?? []
  const total = list?.count ?? 0
  const first = rows.length === 0 ? 0 : offset + 1
  const last = offset + rows.length

  const resetFilters = () => {
    setStatus(ALL)
    setArtist(ALL)
    setDueBefore("")
    setOffset(0)
  }

  return (
    <Container className="divide-y p-0">
      <div className="flex flex-wrap items-center justify-between gap-2 px-6 py-4">
        <div>
          <Heading level="h1">Commissions</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            Portrait Studio work queue. Payment state lives in Medusa orders and charges, never
            in the commission status.
          </Text>
        </div>
        <div className="flex items-center gap-x-2">
          <Button size="small" variant="secondary" onClick={() => void reload()}>
            Refresh
          </Button>
          <Button
            size="small"
            variant="transparent"
            onClick={() => window.location.assign(adminPageUrl("/orders"))}
          >
            Orders
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-4 px-6 py-4">
        <div className="flex flex-col gap-y-1">
          <Label size="small" htmlFor="commission-status-filter">
            Status
          </Label>
          <Select
            value={status}
            onValueChange={(value) => {
              setStatus(value)
              setOffset(0)
            }}
          >
            <Select.Trigger id="commission-status-filter" className="w-56">
              <Select.Value placeholder="Any status" />
            </Select.Trigger>
            <Select.Content>
              <Select.Item value={ALL}>Any status</Select.Item>
              {ADMIN_STATUSES.map((value) => (
                <Select.Item key={value} value={value}>
                  {humanize(value)}
                </Select.Item>
              ))}
            </Select.Content>
          </Select>
        </div>

        <div className="flex flex-col gap-y-1">
          <Label size="small" htmlFor="commission-artist-filter">
            Artist
          </Label>
          <Select
            value={artist}
            onValueChange={(value) => {
              setArtist(value)
              setOffset(0)
            }}
          >
            <Select.Trigger id="commission-artist-filter" className="w-56">
              <Select.Value placeholder="Any assignee" />
            </Select.Trigger>
            <Select.Content>
              <Select.Item value={ALL}>Any assignee</Select.Item>
              {artists.map((member) => (
                <Select.Item key={member.id} value={member.id}>
                  {staffName(member)}
                </Select.Item>
              ))}
            </Select.Content>
          </Select>
        </div>

        <div className="flex flex-col gap-y-1">
          <Label size="small" htmlFor="commission-due-filter">
            Due before
          </Label>
          <Input
            id="commission-due-filter"
            type="date"
            className="w-44"
            value={dueBefore}
            onChange={(event) => {
              setDueBefore(event.target.value)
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
            Loading commissions…
          </Text>
        ) : rows.length === 0 ? (
          <div className="flex flex-col gap-y-1 py-6">
            <Text weight="plus">No commissions match these filters.</Text>
            <Text size="small" className="text-ui-fg-subtle">
              A brief appears here as soon as a signed-in customer submits one through the
              portrait studio.
            </Text>
          </div>
        ) : (
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Commission</Table.HeaderCell>
                <Table.HeaderCell>Status</Table.HeaderCell>
                <Table.HeaderCell>Artist</Table.HeaderCell>
                <Table.HeaderCell>Due</Table.HeaderCell>
                <Table.HeaderCell className="text-right">Total</Table.HeaderCell>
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
                      href={adminPageUrl(`/commissions/${row.id}`)}
                      onClick={(event) => {
                        // Keep the row a real link for keyboard users, and let the
                        // SPA-free navigation happen through the browser.
                        if (event.metaKey || event.ctrlKey) return
                        event.preventDefault()
                        window.location.assign(adminPageUrl(`/commissions/${row.id}`))
                      }}
                    >
                      <Text size="small" leading="compact" weight="plus">
                        {row.id}
                      </Text>
                      <Text size="small" leading="compact" className="text-ui-fg-subtle">
                        {humanize(row.subject_type)}
                        {row.requested_deadline ? ` · due ${formatDate(row.requested_deadline)}` : ""}
                      </Text>
                    </a>
                  </Table.Cell>
                  <Table.Cell>
                    <Badge size="2xsmall" color={statusColor(row.status)}>
                      {humanize(row.status)}
                    </Badge>
                  </Table.Cell>
                  <Table.Cell>
                    <Text size="small">
                      {row.assigned_user_id ? staffName(byId.get(row.assigned_user_id)) : "Unassigned"}
                    </Text>
                  </Table.Cell>
                  <Table.Cell>
                    <Text size="small">{formatDate(row.requested_deadline)}</Text>
                  </Table.Cell>
                  <Table.Cell className="text-right">
                    <Text size="small">{formatMoney(row.total_minor, row.currency_code)}</Text>
                  </Table.Cell>
                  <Table.Cell>
                    <Text size="small">
                      v{row.aggregate_version} · proof {row.proof_revision}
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
  label: "Commissions",
})

export default CommissionListPage
