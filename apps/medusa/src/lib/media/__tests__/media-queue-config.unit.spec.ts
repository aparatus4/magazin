import { readPrivateMediaConfig } from "../index"

/**
 * Which Redis the media queue is enqueued into.
 *
 * The app box runs two Valkeys on purpose: workflow state in `valkey`, the media
 * queue in `valkey-queue`, so a worker bug cannot touch commissions. The producer
 * read `REDIS_URL` only until 2026-12-12, so it enqueued into the workflow
 * instance while the worker consumed the other one — a green deploy in which no
 * upload ever became `available`.
 */

const base = {
  R2_PRIVATE_ENDPOINT: "https://account.r2.cloudflarestorage.com",
  R2_UPLOAD_STAGING_BUCKET: "forma-upload-staging",
  R2_UPLOAD_STAGING_ACCESS_KEY_ID: "staging-key-id",
  R2_UPLOAD_STAGING_SECRET_ACCESS_KEY: "staging-secret-value",
  R2_UPLOAD_QUARANTINE_BUCKET: "forma-upload-quarantine",
  R2_UPLOAD_QUARANTINE_ACCESS_KEY_ID: "quarantine-key-id",
  R2_UPLOAD_QUARANTINE_SECRET_ACCESS_KEY: "quarantine-secret-value",
  UPLOAD_INTENT_SECRET: "0123456789abcdef0123456789abcdef",
  REDIS_URL: "redis://valkey:6379",
}

describe("the media queue's Redis", () => {
  it("prefers MEDIA_REDIS_URL over the workflow REDIS_URL", () => {
    const config = readPrivateMediaConfig({
      ...base,
      MEDIA_REDIS_URL: "redis://:queue-password@valkey-queue:6379",
    })

    expect(config.redisUrl).toBe("redis://:queue-password@valkey-queue:6379")
  })

  it("falls back to REDIS_URL when no separate instance is named", () => {
    expect(readPrivateMediaConfig(base).redisUrl).toBe("redis://valkey:6379")
  })

  it("treats a blank MEDIA_REDIS_URL as unset rather than as an empty URL", () => {
    expect(readPrivateMediaConfig({ ...base, MEDIA_REDIS_URL: "   " }).redisUrl).toBe(
      "redis://valkey:6379"
    )
  })

  it("still refuses to configure storage without the bucket credentials", () => {
    const incomplete = { ...base, R2_UPLOAD_STAGING_ACCESS_KEY_ID: "" }
    expect(() => readPrivateMediaConfig(incomplete)).toThrow(/R2_UPLOAD_STAGING_ACCESS_KEY_ID/)
  })
})
