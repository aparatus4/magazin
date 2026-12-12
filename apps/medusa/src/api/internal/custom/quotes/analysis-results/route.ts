import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { MeshAnalysisResultSchema } from "@forma/contracts/mesh-analysis"
import { QUOTE_RESULT_SIGNATURE_TOLERANCE_MS } from "@forma/contracts/quote"

import { sendQuoteError } from "../../../../../lib/quotes/http"
import {
  resolveAnalysisResultKeyring,
  resolveParserVersions,
  verifyAnalysisResultSignature,
} from "../../../../../lib/quotes/result-auth"
import { claimReplayNonce } from "../../../../../lib/security/store"
import { acceptAnalysisResultWorkflow } from "../../../../../workflows/quotes/accept-analysis-result"

/**
 * POST /internal/custom/quotes/analysis-results
 *
 * The one way a parsed model reaches a quote (§9.7 items 2571/2590).
 *
 * Not a Store route and not an Admin route: the supervisor has no session, no
 * role and no database access, so it proves itself with a rotating HMAC key over
 * the exact bytes it sent plus a single-use nonce. The asset it may settle comes
 * from the signed document, never from the URL.
 *
 * The order is the security story:
 *
 * 1. the keyring and the parser allowlist resolve first and fail closed: either
 *    missing is a 503, never an unsigned or unversioned allow;
 * 2. signature (constant-time, clock-bounded, body-bound) → 401;
 * 3. nonce claim → 409 on a replay, 503 when the claim store cannot answer;
 * 4. the body is validated against the shared V1 union → 400, so no path, no
 *    raw mesh and no extra field can reach the database;
 * 5. the parser version must be one this deployment shipped → 409;
 * 6. the workflow persists through the module's single transition, which
 *    re-checks job, asset, revision, digest and `processing` state in the same
 *    transaction as the analysis row and the audit event.
 *
 * Every refusal is `{ type, code, message }` with `message === code`.
 */

function refuse(res: MedusaResponse, status: number, code: string): void {
  res
    .status(status)
    .json({ type: status === 404 ? "not_found" : "conflict", code, message: code })
}

function notConfigured(res: MedusaResponse): void {
  res
    .status(503)
    .json({ type: "service_unavailable", code: "MEDIA_NOT_CONFIGURED", message: "MEDIA_NOT_CONFIGURED" })
}

export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    let keyring
    let versions
    try {
      keyring = resolveAnalysisResultKeyring()
      versions = resolveParserVersions()
    } catch (error) {
      // A deployment gap, not the caller's mistake: 503 and none of the detail.
      if (error instanceof Error && error.message.startsWith("MEDIA_NOT_CONFIGURED")) {
        notConfigured(res)
        return
      }
      throw error
    }

    const rawBody = (req as MedusaRequest & { rawBody?: Buffer }).rawBody
    const auth = verifyAnalysisResultSignature({
      keyring,
      headers: req.headers,
      rawBody,
      now: new Date(),
    })
    if (!auth.ok) {
      res.status(401).json({ type: "unauthorized", code: auth.refusal, message: auth.refusal })
      return
    }

    // A captured request inside the clock window must not apply twice. The nonce
    // is claimed before the body is read: a malformed body burns one nonce, and
    // the supervisor's retry mints a new one.
    const nonce = await claimReplayNonce({
      namespace: "quote-analysis-result:v1",
      nonce: auth.nonce,
      // Twice the clock window: anything older cannot pass the signature check.
      ttlMs: QUOTE_RESULT_SIGNATURE_TOLERANCE_MS * 2,
    })
    if (nonce === "replayed") {
      refuse(res, 409, "RESULT_REPLAYED")
      return
    }
    if (nonce === "unavailable") {
      res.status(503).json({
        type: "service_unavailable",
        code: "SECURITY_STORE_UNAVAILABLE",
        message: "SECURITY_STORE_UNAVAILABLE",
      })
      return
    }

    const parsed = MeshAnalysisResultSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ type: "invalid_data", code: "INVALID_RESULT", message: "INVALID_RESULT" })
      return
    }

    if (!versions.has(parsed.data.parser_version)) {
      // Not a shape problem: the document is well-formed and describes a parser
      // this deployment does not accept.
      refuse(res, 409, "PARSER_VERSION_UNSUPPORTED")
      return
    }

    const { result } = await acceptAnalysisResultWorkflow(req.scope).run({
      input: { result: parsed.data },
    })

    res.json({
      replayed: result.persisted.replayed,
      priced: result.persisted.priced,
      analysis_id: result.persisted.analysis.id,
      quote_id: result.persisted.quote.id,
      status: result.persisted.quote.status,
    })
  } catch (error) {
    sendQuoteError(res, error)
  }
}
