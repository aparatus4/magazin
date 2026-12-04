import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  CLIENT_ERROR_ENDPOINT,
  MAX_CLIENT_REPORTS_PER_PAGE,
  buildClientErrorReport,
  installClientErrorReporter,
  parseClientErrorReport,
} from "../src/lib/observability/client-error.ts";

/**
 * The browser error beacon (§8.6, §9.9).
 *
 * The browser talks to this site, not to Sentry, so what has to be right is the
 * shape it sends and the shape the route accepts: bounded, exactly four fields,
 * no query string, and a loop cap so a broken page cannot turn into a request
 * storm.
 */

const REPORT = {
  kind: "error",
  message: "boom https://b.example/x?X-Amz-Signature=leak",
  stack: "Error: boom\n    at /_next/static/chunks/x.js:1:1",
  route: "/ro/checkout",
};

describe("buildClientErrorReport", () => {
  test("keeps the four fields and bounds each one", () => {
    const report = buildClientErrorReport({
      kind: "error",
      message: "x".repeat(2_000),
      stack: "s".repeat(9_000),
      route: "/ro/account/orders/abc",
    });

    assert.equal(report.message.length, 512);
    assert.equal(report.stack.length, 4_096);
    assert.equal(report.route, "/ro/account/orders/abc");
  });

  test("never carries a query string", () => {
    const report = buildClientErrorReport({
      kind: "unhandledrejection",
      message: "nope",
      route: "/ro/checkout?client_secret=pi_123",
    });
    assert.equal(report.route, "/ro/checkout");
  });

  test("refuses a report with no message", () => {
    assert.equal(buildClientErrorReport({ kind: "error", message: "   ", route: "/ro" }), null);
    assert.equal(buildClientErrorReport({ kind: "error", message: null, route: "/ro" }), null);
  });

  test("strips control characters a stack could carry", () => {
    const report = buildClientErrorReport({
      kind: "error",
      message: "line\u0000one\u0007two",
      route: "/ro",
    });
    assert.equal(report.message, "line one two");
  });
});

describe("parseClientErrorReport", () => {
  test("accepts the built shape and nothing else", () => {
    assert.deepEqual(parseClientErrorReport(REPORT), REPORT);
  });

  test("refuses extra fields, bad kinds and a non-string route", () => {
    assert.equal(parseClientErrorReport({ ...REPORT, extra: "smuggled" }), null);
    assert.equal(parseClientErrorReport({ ...REPORT, kind: "console" }), null);
    assert.equal(parseClientErrorReport({ ...REPORT, route: 7 }), null);
    assert.equal(parseClientErrorReport({ ...REPORT, stack: 7 }), null);
    assert.equal(parseClientErrorReport([]), null);
    assert.equal(parseClientErrorReport("nope"), null);
  });

  test("accepts a null stack (an error with no stack)", () => {
    const report = parseClientErrorReport({ ...REPORT, stack: null });
    assert.equal(report?.stack, null);
  });
});

describe("installClientErrorReporter", () => {
  const fakeWindow = () => {
    const listeners = new Map();
    return {
      listeners,
      target: {
        location: { pathname: "/ro/shop" },
        addEventListener: (event, handler) => listeners.set(event, handler),
      },
    };
  };

  test("reports an uncaught error to this site's own endpoint", () => {
    const { target, listeners } = fakeWindow();
    const sent = [];
    installClientErrorReporter({ target, send: (report) => sent.push(report) });

    listeners.get("error")({ error: new Error("boom") });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].kind, "error");
    assert.equal(sent[0].message, "boom");
    assert.equal(sent[0].route, "/ro/shop");
  });

  test("reports a rejected promise, including a non-Error reason", () => {
    const { target, listeners } = fakeWindow();
    const sent = [];
    installClientErrorReporter({ target, send: (report) => sent.push(report) });

    listeners.get("unhandledrejection")({ reason: "plain string rejection" });
    assert.equal(sent[0].kind, "unhandledrejection");
    assert.equal(sent[0].message, "plain string rejection");
  });

  test("caps a looping page and never throws from the handler", () => {
    const { target, listeners } = fakeWindow();
    const sent = [];
    installClientErrorReporter({ target, send: (report) => sent.push(report) });

    for (let index = 0; index < MAX_CLIENT_REPORTS_PER_PAGE + 5; index += 1) {
      listeners.get("error")({ error: new Error(`loop ${index}`) });
    }
    assert.equal(sent.length, MAX_CLIENT_REPORTS_PER_PAGE);
  });

  test("the endpoint is same-origin and fixed", () => {
    assert.equal(CLIENT_ERROR_ENDPOINT, "/api/errors");
  });
});
