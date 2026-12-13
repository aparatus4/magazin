import { NextResponse } from "next/server";
import { z } from "zod";
import { getCustomerSession } from "@/lib/auth/session";
import { finalizeUpload } from "@/lib/commissions/api";
import { MAX_UPLOAD_BYTES } from "@/lib/commissions/policy";
import { MutationRejectedError } from "@/lib/security/policy";
import { guardMutation } from "@/lib/security/request";

/**
 * POST /api/commissions/:id/assets/:asset_id/finalize
 *
 * Called after the browser's direct PUT to the signed staging URL. The body
 * carries only the browser's *claim*: Medusa re-reads the stored object, measures
 * its own byte count and digest, and refuses a mismatch. A replay answers
 * `already_finalized` with the stored asset instead of an error.
 */

const BodySchema = z
  .object({
    claimed_byte_size: z.number().int().positive().max(MAX_UPLOAD_BYTES),
    client_sha256_claim: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; asset_id: string }> },
) {
  const { id, asset_id: assetId } = await params;

  const session = await getCustomerSession();
  if (!session) {
    return NextResponse.json({ code: "AUTHENTICATION_REQUIRED" }, { status: 401 });
  }

  try {
    await guardMutation("commission:finalize");
  } catch (error) {
    if (error instanceof MutationRejectedError) {
      return NextResponse.json(
        { code: error.code === "rate_limited" ? "RATE_LIMITED" : "REQUEST_REJECTED" },
        { status: error.code === "rate_limited" ? 429 : 403 },
      );
    }
    throw error;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: "INVALID_INPUT" }, { status: 400 });
  }

  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ code: "INVALID_INPUT" }, { status: 400 });
  }

  const result = await finalizeUpload(session.token, id, assetId, parsed.data);

  if (!result.ok) {
    return NextResponse.json(
      { code: result.failure.code },
      { status: result.failure.status === 0 ? 503 : result.failure.status },
    );
  }

  return NextResponse.json(
    { asset: result.data.asset, already_finalized: result.data.alreadyFinalized },
    { headers: { "cache-control": "no-store" } },
  );
}
