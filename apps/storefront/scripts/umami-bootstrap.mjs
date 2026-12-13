#!/usr/bin/env node
/**
 * Creates the FORMA website and the portrait funnel in a running Umami.
 *
 * §9.6 item 2341 / D-42. The site id lives in Umami's own database, so it cannot
 * be committed; this is the one command that produces it. It is idempotent: a
 * second run finds the website by domain and updates the report in place, which
 * matters because the report's step list is the shared contract — when a seventh
 * event lands, the funnel is refreshed by re-running this, not by clicking.
 *
 *   UMAMI_URL=http://localhost:3005 \
 *   UMAMI_ADMIN_PASSWORD=umami \
 *   UMAMI_HOSTNAME=www.forma.example \
 *   pnpm --filter @forma/storefront umami:bootstrap
 *
 * Prints `UMAMI_WEBSITE_ID=<id>` for `deploy/.env`. Never prints the password or
 * the session token.
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

let ANALYTICS_FUNNELS;
try {
  ({ ANALYTICS_FUNNELS } = require("@forma/contracts/analytics"));
} catch {
  console.error(
    "[umami] @forma/contracts is not built; run `pnpm --filter @forma/contracts build` first.",
  );
  process.exit(1);
}

const BASE = (process.env.UMAMI_URL ?? "").trim().replace(/\/+$/, "");
const USERNAME = (process.env.UMAMI_ADMIN_USERNAME ?? "admin").trim();
const PASSWORD = process.env.UMAMI_ADMIN_PASSWORD ?? "umami";
const HOSTNAME = (process.env.UMAMI_HOSTNAME ?? "").trim().toLowerCase();
const WEBSITE_NAME = (process.env.UMAMI_WEBSITE_NAME ?? "FORMA").trim();

/** Minutes a visitor has to complete the next step; the six steps span weeks in reality, so this is generous on purpose. */
const REPORT_WINDOW_MINUTES = 60 * 24 * 30;
/** The range the report opens with; relative so a saved report never goes stale. */
const REPORT_DATE_RANGE = { value: "7day" };

if (!BASE) {
  console.error("[umami] UMAMI_URL is required (e.g. http://localhost:3005).");
  process.exit(1);
}
if (!HOSTNAME) {
  console.error("[umami] UMAMI_HOSTNAME is required (the site's domain, e.g. www.forma.example).");
  process.exit(1);
}

let token = null;

const headers = () => ({
  "content-type": "application/json",
  ...(token ? { authorization: `Bearer ${token}` } : {}),
});

const call = async (method, path, body) => {
  let response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method,
      headers: headers(),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    console.error(
      `[umami] ${method} ${path} failed: ${error instanceof Error ? error.name : "unknown"} (is Umami running at ${BASE}?)`,
    );
    process.exit(1);
  }

  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }

  if (!response.ok) {
    // The status and a code only: a body could echo a credential.
    console.error(`[umami] ${method} ${path} answered ${response.status}.`);
    process.exit(1);
  }

  return json;
};

const login = async () => {
  const result = await call("POST", "/api/auth/login", { username: USERNAME, password: PASSWORD });
  if (!result?.token) {
    console.error("[umami] login answered no token; check UMAMI_ADMIN_USERNAME/PASSWORD.");
    process.exit(1);
  }
  token = result.token;
};

const ensureWebsite = async () => {
  const list = await call("GET", "/api/websites?pageSize=100");
  const existing = (list?.data ?? []).find((site) => site.domain?.toLowerCase() === HOSTNAME);
  if (existing) return { website: existing, created: false };

  const created = await call("POST", "/api/websites", { name: WEBSITE_NAME, domain: HOSTNAME });
  if (!created?.id) {
    console.error("[umami] website creation answered no id.");
    process.exit(1);
  }
  return { website: created, created: true };
};

/**
 * One funnel from the contract's own definition, in place when it already exists.
 * A saved report needs `dateRange` in its parameters or the UI opens on "1 Issue"
 * with an empty chart, so it is written here rather than clicked.
 */
const ensureFunnel = async (websiteId, funnel, existingReports) => {
  const steps = funnel.steps.map((value) => ({ type: "event", value }));
  const parameters = {
    websiteId,
    steps,
    window: REPORT_WINDOW_MINUTES,
    dateRange: REPORT_DATE_RANGE,
  };

  const existing = existingReports.find((report) => report.name === funnel.name);

  if (!existing) {
    const created = await call("POST", "/api/reports", {
      websiteId,
      name: funnel.name,
      type: "funnel",
      description: funnel.description,
      parameters,
    });
    if (!created?.id) {
      console.error(`[umami] funnel ${funnel.name} answered no id.`);
      process.exit(1);
    }
    return { id: created.id, created: true, steps: steps.length };
  }

  await call("POST", `/api/reports/${existing.id}`, {
    websiteId,
    name: funnel.name,
    type: "funnel",
    description: funnel.description,
    parameters,
  });
  return { id: existing.id, created: false, steps: steps.length };
};

const main = async () => {
  await login();
  const { website, created } = await ensureWebsite();

  const reports = await call("GET", `/api/reports?websiteId=${website.id}&pageSize=100`);
  const existingReports = reports?.data ?? [];

  console.log(
    `[umami] website ${created ? "created" : "found"}: ${WEBSITE_NAME} (${HOSTNAME})`,
  );

  for (const definition of ANALYTICS_FUNNELS) {
    const funnel = await ensureFunnel(website.id, definition, existingReports);
    console.log(
      `[umami] funnel ${funnel.created ? "created" : "updated"}: ${definition.name}, ${funnel.steps} steps -> ${BASE}/reports/${funnel.id}`,
    );
  }

  console.log("");
  console.log(`UMAMI_WEBSITE_ID=${website.id}`);
};

await main();
