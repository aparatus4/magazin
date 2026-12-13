import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  RECENT_REPORT_WINDOW_MS,
  claimRecentReport,
  recentReportKey,
  resetRecentReports,
} from "../src/lib/analytics/recent.ts";

/**
 * The one-minute memory in front of the server-side page events.
 *
 * The server renders a route twice for a single navigation; these pin that the
 * second render is not a second visitor, and that the window is short enough to
 * let a real reload through.
 */

const ID = "0123456789abcdef0123456789abcdef";

describe("the recent-report window", () => {
  test("the same visitor, event and properties report once", () => {
    resetRecentReports();
    const key = recentReportKey({
      id: ID,
      name: "view_item_list",
      data: { list_type: "shop", item_count: 12 },
    });

    assert.equal(claimRecentReport(key, 1_000), true);
    assert.equal(claimRecentReport(key, 1_250), false);
  });

  test("a different visitor, event or count is a different report", () => {
    resetRecentReports();
    const base = { name: "view_item_list", data: { list_type: "shop", item_count: 12 } };

    assert.equal(claimRecentReport(recentReportKey({ id: ID, ...base }), 1_000), true);
    assert.equal(
      claimRecentReport(recentReportKey({ id: "ffffffffffffffffffffffffffffffff", ...base }), 1_000),
      true,
    );

    resetRecentReports();
    assert.equal(claimRecentReport(recentReportKey({ id: ID, ...base }), 1_000), true);
    assert.equal(
      claimRecentReport(
        recentReportKey({ id: ID, name: "view_item_list", data: { list_type: "shop", item_count: 24 } }),
        1_000,
      ),
      true,
    );
  });

  test("a reload after the window counts again", () => {
    resetRecentReports();
    const key = recentReportKey({ id: ID, name: "view_item", data: { product_handle: "the-portrait" } });

    assert.equal(claimRecentReport(key, 1_000), true);
    assert.equal(claimRecentReport(key, 1_000 + RECENT_REPORT_WINDOW_MS), true);
  });

  test("property order does not change the identity", () => {
    const one = recentReportKey({ id: ID, name: "view_item_list", data: { a: "1", b: "2" } });
    const two = recentReportKey({ id: ID, name: "view_item_list", data: { b: "2", a: "1" } });
    assert.equal(one, two);
  });
});
