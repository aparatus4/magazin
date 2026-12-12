import { QuoteQueueConfigError, resolveQuoteAnalysisQueueUrl } from "../queue"

/**
 * Which Redis the parse queue lives on (D-53).
 *
 * The producer and the worker must agree on one instance, and the only way that
 * stays true is if both read the *same* variable name. This function is the
 * producer's half: it prefers `QUOTE_REDIS_URL` — the name the worker's env
 * uses — and falls back to the media queue's instance, which is what a single
 * box already runs. A value that cannot be reached over TLS in production is
 * refused here, before `allocateAnalysisAttempt` spends one of a quote's three
 * attempts on a job nobody can publish.
 */

const MEDIA = "rediss://default:media-secret@media-queue.internal:6379"

const source = (overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({
  NODE_ENV: "development",
  ...overrides,
})

describe("resolveQuoteAnalysisQueueUrl", () => {
  it("falls back to the media queue instance when no dedicated URL is set", () => {
    expect(resolveQuoteAnalysisQueueUrl({ source: source(), mediaRedisUrl: MEDIA })).toBe(MEDIA)
  })

  it("prefers the same variable name the worker reads", () => {
    const dedicated = "rediss://default:parse-secret@parse-queue.internal:6379"
    expect(
      resolveQuoteAnalysisQueueUrl({ source: source({ QUOTE_REDIS_URL: dedicated }), mediaRedisUrl: MEDIA }),
    ).toBe(dedicated)
  })

  it("treats an empty or whitespace value as unset", () => {
    for (const value of ["", "   "]) {
      expect(resolveQuoteAnalysisQueueUrl({ source: source({ QUOTE_REDIS_URL: value }), mediaRedisUrl: MEDIA })).toBe(
        MEDIA,
      )
    }
  })

  it("refuses a URL that is not redis:// or rediss://", () => {
    for (const value of ["http://parse.internal:6379", "parse-queue.internal:6379", "redis://"]) {
      expect(() => resolveQuoteAnalysisQueueUrl({ source: source({ QUOTE_REDIS_URL: value }), mediaRedisUrl: MEDIA }))
        .toThrow(QuoteQueueConfigError)
    }
  })

  it("requires TLS in production, on either instance", () => {
    const plain = "redis://parse.internal:6379"
    for (const env of [
      { source: source({ NODE_ENV: "production", QUOTE_REDIS_URL: plain }), mediaRedisUrl: MEDIA },
      { source: source({ NODE_ENV: "production" }), mediaRedisUrl: plain },
    ]) {
      expect(() => resolveQuoteAnalysisQueueUrl(env)).toThrow(QuoteQueueConfigError)
      try {
        resolveQuoteAnalysisQueueUrl(env)
      } catch (error) {
        expect((error as QuoteQueueConfigError).code).toBe("QUOTE_QUEUE_REDIS_INSECURE")
      }
    }
  })

  it("never echoes the secret in the error", () => {
    try {
      resolveQuoteAnalysisQueueUrl({
        source: source({ NODE_ENV: "production", QUOTE_REDIS_URL: "redis://default:sup3r-secret@host:6379" }),
        mediaRedisUrl: MEDIA,
      })
      throw new Error("expected a refusal")
    } catch (error) {
      expect(String(error)).not.toContain("sup3r-secret")
      expect((error as QuoteQueueConfigError).code).toBe("QUOTE_QUEUE_REDIS_INSECURE")
    }
  })
})
