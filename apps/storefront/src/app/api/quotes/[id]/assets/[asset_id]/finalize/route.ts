import { NextResponse } from "next/server"
import { FinalizeQuoteUploadSchema } from "@forma/contracts/quote"

import { getCustomerSession } from "@/lib/auth/session"
import { finalizeQuoteUpload } from "@/lib/quotes/api"
import { MutationRejectedError } from "@/lib/security/policy"
import { guardMutation } from "@/lib/security/request"

/**
 * POST /api/quotes/:id/assets/:asset_id/finalize — prove the object landed.
 *
 * The browser's numbers are a claim; Medusa measures the stored object itself
 * (bytes, content type, magic bytes, SHA-256), copies it to quarantine and only
 * then hands it to the parser. A replay is `already_finalized`, not a second
 * asset or a second job.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; asset_id: string }> },
) {
  const { id, asset_id: assetId } = await params

  const session = await getCustomerSession()
  if (!session) {
    return NextResponse.json({ code: "AUTHENTICATION_REQUIRED" }, { status: 401 })
  }

  try {
    await guardMutation("quote:finalize")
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

  const parsed = FinalizeQuoteUploadSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ code: "INVALID_INPUT" }, { status: 400 })
  }

  const result = await finalizeQuoteUpload(session.token, id, assetId, parsed.data)
  if (!result.ok) {
    return NextResponse.json(
      { code: result.failure.code },
      { status: result.failure.status === 0 ? 503 : result.failure.status },
    )
  }

  return NextResponse.json(
    {
      asset: result.data.asset,
      quote: result.data.quote,
      already_finalized: result.data.already_finalized,
      queued: result.data.queued,
    },
    { headers: { "cache-control": "no-store" } },
  )
}
