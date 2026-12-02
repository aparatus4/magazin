/**
 * The admin board's own tiny API client.
 *
 * Why not the Medusa JS SDK: admin extension code can import anything the app
 * declares, and `@medusajs/js-sdk` is not a dependency of this app. The official
 * pattern for a custom admin route is a plain `fetch` against `/admin/...` with
 * `credentials: "include"` — the dashboard session is a cookie, and these routes
 * sit behind `authenticate("user", ["session", "bearer", "api-key"])` on the
 * server.
 *
 * Two deployment shapes are covered:
 *
 * - **built-in `/app` mode** — the admin is served by Medusa itself, so a
 *   relative URL is same-origin and the constructor's `__BACKEND_URL__` is empty;
 * - **standalone static host** — `__BACKEND_URL__` points at the API origin and
 *   every request is cross-origin, which is why the backend's exact-Origin check
 *   reads `ADMIN_CORS`. With `ADMIN_AUTH_TYPE=jwt` the bearer token lives in
 *   local storage under `__JWT_TOKEN_STORAGE_KEY__`; the dashboard's storage
 *   keys are mirrored here, never invented.
 *
 * Errors are surfaced as `{ type, code, message }` — the same coded refusals the
 * server sends (`STALE_STATE`, `FORBIDDEN_ROLE`, `MEDIA_NOT_CONFIGURED`) — so the
 * board can show the code instead of a generic network error.
 */

declare const __BASE__: string | undefined
declare const __BACKEND_URL__: string | undefined
declare const __AUTH_TYPE__: string | undefined
declare const __JWT_TOKEN_STORAGE_KEY__: string | undefined

export const ADMIN_BASE_PATH =
  typeof __BASE__ === "string" && __BASE__.length > 0 ? __BASE__.replace(/\/$/, "") : "/app"

const BACKEND_URL =
  typeof __BACKEND_URL__ === "string" && __BACKEND_URL__.length > 0
    ? __BACKEND_URL__.replace(/\/$/, "")
    : ""

function authType(): "session" | "jwt" {
  return typeof __AUTH_TYPE__ === "string" && __AUTH_TYPE__ === "jwt" ? "jwt" : "session"
}

function tokenStorageKey(): string {
  return typeof __JWT_TOKEN_STORAGE_KEY__ === "string" && __JWT_TOKEN_STORAGE_KEY__.length > 0
    ? __JWT_TOKEN_STORAGE_KEY__
    : "medusa_auth_token"
}

export class AdminApiError extends Error {
  readonly status: number
  readonly code: string
  readonly type: string

  constructor(status: number, body: { code?: string; type?: string; message?: string }) {
    super(body.message ?? body.code ?? `Request failed with status ${status}`)
    this.name = "AdminApiError"
    this.status = status
    this.type = body.type ?? "unknown_error"
    this.code = body.code ?? body.type ?? "UNKNOWN_ERROR"
  }
}

type RequestOptions = {
  method?: "GET" | "POST" | "DELETE"
  body?: unknown
}

function readBody(text: string): Record<string, unknown> {
  if (text.length === 0) return {}
  try {
    const parsed = JSON.parse(text)
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

export async function adminFetch<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" }
  if (options.body !== undefined) headers["content-type"] = "application/json"

  if (authType() === "jwt") {
    const token = window.localStorage.getItem(tokenStorageKey())
    if (token) headers.authorization = `Bearer ${token}`
  }

  const response = await fetch(`${BACKEND_URL}${path}`, {
    method: options.method ?? "GET",
    headers,
    credentials: "include",
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })

  const text = await response.text()
  const body = readBody(text)

  if (!response.ok) {
    throw new AdminApiError(response.status, body as { code?: string; type?: string; message?: string })
  }

  return body as T
}

/** Route path for one page inside the admin app (SPA navigation by reload). */
export function adminPageUrl(path: string): string {
  return `${ADMIN_BASE_PATH}${path}`
}
