import { z } from "zod"

import { parseObjectKey } from "./keys.ts"

/**
 * One mesh-analysis job (§9.7 items 2566/2567).
 *
 * Mirrors `QuoteAnalysisJobSchema` in `@forma/contracts/quote`. The worker image
 * ships without the workspace packages (see the Dockerfile), so the shape is
 * duplicated here and both halves are pinned to the same fixture
 * (`packages/contracts/test/fixtures/quote-analysis-job.json`): a one-sided edit
 * fails the contracts suite or this one.
 *
 * The payload is untrusted even though Medusa produced it — a bug, a replayed
 * message or a compromised producer are all possible — so this schema is
 * `.strict()`, and the key is re-validated *and* bound to the quote below. The
 * supervisor must never read bytes the job does not own.
 */

export const QUOTE_ANALYSIS_QUEUE_NAME = "forma-quote-analysis"
export const QUOTE_ANALYSIS_JOB_NAME = "quote.mesh-analysis"

/** Medusa's quote ids are `quo_<ULID>`; the key segment is the same string. */
const QUOTE_ID = /^[A-Za-z0-9_]{1,64}$/

/** Extensions a quote job may name (§9.7 item 2563's allowlist). */
const MESH_EXTENSIONS = new Set(["stl", "obj", "3mf"])

export const QuoteAnalysisJobSchema = z
  .object({
    job_id: z.string().uuid(),
    asset_id: z.string().regex(/^[A-Za-z0-9_]{1,128}$/),
    quote_id: z.string().regex(QUOTE_ID),
    spec_revision: z.number().int().positive(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    /** D-52: the supervisor cannot derive it, so Medusa names it. */
    object_key: z
      .string()
      .min(1)
      .max(512)
      .refine((value) => {
        try {
          const parsed = parseObjectKey(value)
          return parsed.module === "quotes" && MESH_EXTENSIONS.has(parsed.extension)
        } catch {
          return false
        }
      }, "must be a private quote mesh object key"),
  })
  .strict()
  .superRefine((job, context) => {
    if (!job.object_key.startsWith(`v1/quotes/${job.quote_id}/`)) {
      context.addIssue({
        code: "custom",
        path: ["object_key"],
        message: "must belong to quote_id",
      })
    }
  })

export type QuoteAnalysisJob = z.infer<typeof QuoteAnalysisJobSchema>

/**
 * The extension the key names, which is the format Medusa accepted at intent
 * time. It is a hint: the magic bytes still decide, and a mismatch is refused
 * by preflight inside the parser.
 */
export function jobExtension(job: QuoteAnalysisJob): string {
  return parseObjectKey(job.object_key).extension
}
