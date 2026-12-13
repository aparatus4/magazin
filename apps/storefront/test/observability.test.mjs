import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { healthPayload } from "../src/lib/observability/health.ts";
import {
  isSentryConfigured,
  resolveSentryDsn,
  sentryDsnFromValue,
  sentryInitOptions,
} from "../src/lib/observability/sentry.ts";

/**
 * Error monitoring and the liveness probe (§9.9, §8.7.3 J).
 *
 * The gate is the part that has to be right without a Sentry project to test
 * against: no DSN means no import and no traffic, and a real DSN produces
 * options whose `beforeSend` is the shared scrubber — not a local copy that
 * could drift from the log lines.
 */

const HOSTED_DSN =
  "https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42";

describe("resolveSentryDsn", () => {
  test("is off when the variable is absent or blank", () => {
    assert.equal(resolveSentryDsn({}), null);
    assert.equal(resolveSentryDsn({ SENTRY_DSN: "   " }), null);
    assert.equal(isSentryConfigured({}), false);
  });

  test("treats a placeholder or a truncated DSN as not configured", () => {
    assert.equal(
      resolveSentryDsn({ SENTRY_DSN: "https://replace_me@o1.ingest.sentry.io/42" }),
      null,
    );
    // A project URL: the SDK accepts it and then drops every event.
    assert.equal(
      resolveSentryDsn({ SENTRY_DSN: "https://o1.ingest.sentry.io/42" }),
      null,
    );
  });

  test("accepts a hosted DSN and a self-hosted one on a path", () => {
    assert.equal(resolveSentryDsn({ SENTRY_DSN: HOSTED_DSN }), HOSTED_DSN);
    assert.equal(
      resolveSentryDsn({
        SENTRY_DSN: "http://0123456789abcdef@sentry.local:9000/sentry/7",
      }),
      "http://0123456789abcdef@sentry.local:9000/sentry/7",
    );
  });

  test("requires https in production, allows http on a local instance elsewhere", () => {
    const local = "http://0123456789abcdef@sentry.local:9000/sentry/7";
    assert.equal(
      resolveSentryDsn({ SENTRY_DSN: local, NODE_ENV: "production" }),
      null,
    );
    assert.equal(
      resolveSentryDsn({ SENTRY_DSN: local, NODE_ENV: "development" }),
      local,
    );
  });
});

describe("sentryDsnFromValue", () => {
  test("is the single-value form the browser instrumentation must use", () => {
    // Next only inlines a literal `process.env.NEXT_PUBLIC_*` read, so the
    // client passes the value in; both paths must agree on what is usable.
    assert.equal(sentryDsnFromValue(HOSTED_DSN), HOSTED_DSN);
    assert.equal(sentryDsnFromValue(undefined), null);
    assert.equal(sentryDsnFromValue("https://replace_me@o1.ingest.sentry.io/42"), null);
    assert.equal(
      sentryDsnFromValue("http://0123456789abcdef@sentry.local:9000/7", {
        requireHttps: true,
      }),
      null,
    );
    assert.equal(
      sentryDsnFromValue("http://0123456789abcdef@sentry.local:9000/7"),
      "http://0123456789abcdef@sentry.local:9000/7",
    );
  });
});

describe("sentryInitOptions", () => {
  const options = sentryInitOptions(HOSTED_DSN, { service: "storefront" });

  test("collects errors only, and tags the service", () => {
    assert.equal(options.dsn, HOSTED_DSN);
    assert.equal(options.tracesSampleRate, 0);
    assert.deepEqual(options.initialScope, { tags: { service: "storefront" } });
  });

  test("closes every default collection that carries customer content", () => {
    const data = options.dataCollection;
    assert.equal(data.userInfo, false);
    assert.equal(data.cookies, false);
    assert.equal(data.httpHeaders, false);
    assert.deepEqual(data.httpBodies, []);
    assert.equal(data.urlQueryParams, false);
    assert.equal(data.stackFrameVariables, false);
    assert.equal(data.databaseQueryData, false);
    assert.equal(data.queues, false);
  });

  test("beforeSend is the shared scrubber", () => {
    const event = {
      message: "boom https://b.example/x?X-Amz-Signature=leak",
      exception: { values: [{ type: "Error", value: "sk_live_51Habcdefgh" }] },
      user: { id: "cus_1", email: "buyer@example.com" },
      request: { query_string: "client_secret=pi_123_secret_456", data: { note: "private" } },
    };

    const scrubbed = options.beforeSend(event);
    const serialised = JSON.stringify(scrubbed);

    assert.equal(serialised.includes("X-Amz-Signature"), false);
    assert.equal(serialised.includes("sk_live_51Habcdefgh"), false);
    assert.equal(serialised.includes("buyer@example.com"), false);
    assert.equal(serialised.includes("pi_123_secret_456"), false);
    assert.equal(serialised.includes("cus_1"), false);
    assert.equal(serialised.includes("private"), false);
    // The error type — the part that makes a report useful — survives.
    assert.equal(scrubbed.exception.values[0].type, "Error");
  });
});

describe("healthPayload", () => {
  test("answers a stable, cacheable-nothing liveness document", () => {
    const now = new Date("2026-12-03T10:00:00.000Z");
    assert.deepEqual(healthPayload(now), {
      status: "ok",
      service: "storefront",
      time: "2026-12-03T10:00:00.000Z",
    });
  });
});
