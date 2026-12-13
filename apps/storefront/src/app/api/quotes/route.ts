import { NextResponse } from "next/server"
import { CreateQuoteInputSchema } from "@forma/contracts/quote"

import { getCustomerSession } from "@/lib/auth/session"
import { createQuote } from "@/lib/quotes/api"
import { MutationRejectedError } from "@/lib/security/policy"
import { guardMutation } from "@/lib/security/request"

/**
 * POST /api/quotes — create a quote request.
 *
 * A thin authenticated hop to Medusa, for the same reason the commission routes
 * exist: the customer JWT is HttpOnly, so the browser cannot sign its own call.
 *
 * The body is re-validated against the shared contract before it is forwarded.
 * That is defence in depth, not the control: Medusa re-derives the owner from
 * the session, refuses an option the capabilities document does not offer, and
 * ignores any field the contract does not name (`strict`).
 */
export async function POST(request: Request) {
  const session = await getCustomerSession()
  if (!session) {
    return NextResponse.json({ code: "AUTHENTICATION_REQUIRED" }, { status: 401 })
  }

  try {
    await guardMutation("quote:create")
  } catch (error) {
    if (error instanceof MutationRejectedError) {
      return NextResponse.json(
        { code: error.code === "rate_limited" ? "RATE_LIMITED" : "REQUEST_REJECTED" },
        { status: error.code === "rate_limited" ? 429 : 403 },
      )
    }
    throw error
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ code: "INVALID_INPUT" }, { status: 400 })
  }

  const parsed = CreateQuoteInputSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ code: "INVALID_INPUT" }, { status: 400 })
  }

  const result = await createQuote(session.token, parsed.data)
  if (!result.ok) {
    return NextResponse.json(
      { code: result.failure.code },
      { status: result.failure.status === 0 ? 503 : result.failure.status },
    )
  }

  return NextResponse.json(
    { quote: { id: result.data.quote.id, status: result.data.quote.status } },
    { status: 201, headers: { "cache-control": "no-store" } },
  )
}
