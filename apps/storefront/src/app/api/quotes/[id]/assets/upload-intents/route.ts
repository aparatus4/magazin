import { NextResponse } from "next/server"
import { CreateUploadIntentSchema } from "@forma/contracts/quote"

import { getCustomerSession } from "@/lib/auth/session"
import { createQuoteUploadIntent } from "@/lib/quotes/api"
import { MutationRejectedError } from "@/lib/security/policy"
import { guardMutation } from "@/lib/security/request"

/**
 * POST /api/quotes/:id/assets/upload-intents — one signed PUT.
 *
 * The intent is a claim: the browser says which extension, how many bytes and
 * (optionally) the SHA-256 it intends to send. Medusa caps the claim against
 * the intake envelope before signing, generates the object key itself, and the
 * signed headers are the only ones the PUT may carry (`if-none-match: *`
 * included, so a second write to the same key fails).
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params

  const session = await getCustomerSession()
  if (!session) {
    return NextResponse.json({ code: "AUTHENTICATION_REQUIRED" }, { status: 401 })
  }

  try {
    await guardMutation("quote:upload")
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

  const parsed = CreateUploadIntentSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ code: "INVALID_INPUT" }, { status: 400 })
  }

  const result = await createQuoteUploadIntent(session.token, id, parsed.data)
  if (!result.ok) {
    return NextResponse.json(
      { code: result.failure.code },
      { status: result.failure.status === 0 ? 503 : result.failure.status },
    )
  }

  return NextResponse.json(
    { asset: result.data.asset, upload_intent: result.data.upload_intent },
    { status: 201, headers: { "cache-control": "no-store" } },
  )
}
