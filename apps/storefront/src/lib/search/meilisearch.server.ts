import "server-only";
import { z } from "zod";
import { getSearchConfig } from "@/lib/env";
import {
  SEARCH_INDEX,
  SEARCH_SETTINGS,
  type SearchDocument,
} from "./documents";
import {
  emptySuggestionsResponse,
  toSuggestions,
  type SearchSuggestionsResponse,
  type SuggestionRequest,
} from "./request";

/**
 * The only module that talks to Meilisearch (PLAN.md §9.5).
 *
 * Server-only: the API key is read through `getSearchConfig()` which reads
 * process environment, so this file can never be pulled into a Client
 * Component. The browser reaches search through `GET /api/search` only.
 *
 * Everything fails soft. Search is an enhancement: an unreachable or
 * unconfigured instance degrades the suggestion list, never a page. Callers get
 * a typed reason instead of an exception so the UI can stay quiet.
 */

const REQUEST_TIMEOUT_MS = 2_500;
const TASK_TIMEOUT_MS = 20_000;
const TASK_POLL_MS = 120;
const DOCUMENT_BATCH = 100;

export type SearchConfig = { host: string; apiKey: string };

function apiKeyPreview(key: string): string {
  // Never log the key itself; the length alone is enough to spot a truncated
  // value in a sync report.
  return `${key.length} chars`;
}

async function meili(
  config: SearchConfig,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(new URL(path, config.host), {
    ...init,
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
    cache: "no-store",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

function meiliErrorCode(body: unknown): string | null {
  const parsed = z
    .object({ code: z.string(), message: z.string() })
    .safeParse(body);
  return parsed.success ? parsed.data.code : null;
}

const searchResponseSchema = z.object({
  hits: z.array(z.unknown()).default([]),
  estimatedTotalHits: z.number().int().nonnegative().optional(),
  totalHits: z.number().int().nonnegative().optional(),
  processingTimeMs: z.number().nonnegative().default(0),
});

/**
 * Run a bounded suggestion query. Returns a response body the route can send
 * unchanged: a partial index yields fewer hits, a broken index yields
 * `available: false` with a reason.
 */
export async function searchCatalogue(
  request: SuggestionRequest,
): Promise<SearchSuggestionsResponse> {
  const config = getSearchConfig();
  if (!config) return emptySuggestionsResponse(request.q, "disabled");

  let response: Response;
  try {
    response = await meili(config, `/indexes/${SEARCH_INDEX}/search`, {
      method: "POST",
      body: JSON.stringify({
        q: request.q,
        limit: request.limit,
        attributesToRetrieve: [
          "id",
          "type",
          "handle",
          "title",
          "categoryName",
          "availability",
          "priceMinor",
        ],
        attributesToHighlight: [],
        attributesToCrop: [],
        showRankingScore: false,
      }),
    });
  } catch (cause) {
    console.error("[search] Meilisearch request failed.", describe(cause));
    return emptySuggestionsResponse(request.q, "unreachable");
  }

  const body = await readJson(response);

  if (response.status === 404 && meiliErrorCode(body) === "index_not_found") {
    // A fresh instance that has never been synced: not an outage, but there is
    // nothing to suggest yet.
    return emptySuggestionsResponse(request.q, "unindexed");
  }

  if (!response.ok) {
    console.error(
      `[search] Meilisearch rejected the query (${response.status}, ${meiliErrorCode(body) ?? "unknown"}).`,
    );
    return emptySuggestionsResponse(request.q, "rejected");
  }

  const parsed = searchResponseSchema.safeParse(body);
  if (!parsed.success) {
    console.error("[search] Meilisearch returned an unexpected response shape.");
    return emptySuggestionsResponse(request.q, "rejected");
  }

  const suggestions = toSuggestions(parsed.data.hits);

  return {
    query: request.q,
    available: true,
    reason: null,
    total: parsed.data.estimatedTotalHits ?? parsed.data.totalHits ?? suggestions.length,
    tookMs: Math.round(parsed.data.processingTimeMs),
    suggestions,
  };
}

interface TaskState {
  status: "enqueued" | "processing" | "succeeded" | "failed" | "canceled";
  error: { code: string; message: string } | null;
}

const taskSchema = z.object({
  // `GET /tasks/{uid}` reports the id as `uid`; the enqueue response calls it
  // `taskUid`. Only the enqueue side is read through `readTaskUid`.
  uid: z.number().int().nonnegative(),
  status: z.enum(["enqueued", "processing", "succeeded", "failed", "canceled"]),
  error: z.object({ code: z.string(), message: z.string() }).nullable().default(null),
});

async function readTaskUid(response: Response): Promise<number | null> {
  const body = await readJson(response);
  const parsed = z.object({ taskUid: z.number().int().nonnegative() }).safeParse(body);
  return parsed.success ? parsed.data.taskUid : null;
}

export async function waitForTask(
  config: SearchConfig,
  taskUid: number,
  timeoutMs = TASK_TIMEOUT_MS,
): Promise<TaskState> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const response = await meili(config, `/tasks/${taskUid}`);
    const parsed = taskSchema.safeParse(await readJson(response));

    if (!parsed.success) {
      throw new Error(`Meilisearch task ${taskUid} returned an unexpected shape.`);
    }

    const task = parsed.data;
    if (task.status === "succeeded" || task.status === "canceled") {
      return { status: task.status, error: task.error };
    }
    if (task.status === "failed") {
      throw new Error(
        `Meilisearch task ${taskUid} failed (${task.error?.code ?? "unknown"}).`,
      );
    }

    await new Promise((resolve) => setTimeout(resolve, TASK_POLL_MS));
  }

  throw new Error(`Meilisearch task ${taskUid} did not finish within ${timeoutMs}ms.`);
}

/**
 * Create the index if it is missing and apply the settings. Idempotent: an
 * existing index answers `index_already_exists`, which is the expected path on
 * every sync after the first.
 */
export async function ensureSearchIndex(config: SearchConfig): Promise<void> {
  const created = await meili(config, "/indexes", {
    method: "POST",
    body: JSON.stringify({ uid: SEARCH_INDEX, primaryKey: "id" }),
  });

  if (!created.ok && created.status !== 409) {
    const body = await readJson(created);
    if (meiliErrorCode(body) !== "index_already_exists") {
      throw new Error(
        `Could not create the ${SEARCH_INDEX} index (${created.status}, ${
          meiliErrorCode(body) ?? "unknown"
        }).`,
      );
    }
  }

  const settings = await meili(config, `/indexes/${SEARCH_INDEX}/settings`, {
    method: "PATCH",
    body: JSON.stringify(SEARCH_SETTINGS),
  });

  if (!settings.ok) {
    throw new Error(
      `Could not apply ${SEARCH_INDEX} settings (${settings.status}, ${
        meiliErrorCode(await readJson(settings)) ?? "unknown"
      }).`,
    );
  }
}

const documentListSchema = z.object({
  results: z.array(z.object({ id: z.string() })),
  total: z.number().int().nonnegative(),
});

async function listIndexedIds(config: SearchConfig): Promise<Set<string>> {
  const response = await meili(
    config,
    `/indexes/${SEARCH_INDEX}/documents?limit=1000&fields=id`,
  );

  if (
    response.status === 404 &&
    meiliErrorCode(await readJson(response)) === "index_not_found"
  ) {
    return new Set();
  }

  if (!response.ok) {
    throw new Error(`Could not list ${SEARCH_INDEX} documents (${response.status}).`);
  }

  const parsed = documentListSchema.safeParse(await readJson(response));
  if (!parsed.success) {
    throw new Error(`The ${SEARCH_INDEX} document list had an unexpected shape.`);
  }

  return new Set(parsed.data.results.map((document) => document.id));
}

export interface ReplaceResult {
  indexed: number;
  removed: number;
  /** Meilisearch task ids, surfaced so a sync report can be traced. */
  tasks: number[];
}

/**
 * Replace the catalogue documents wholesale: create/refresh the index, upsert
 * every document in bounded batches, then delete ids that no longer exist in
 * Medusa. A product unpublished in Medusa therefore leaves the index on the
 * next sync instead of lingering as a dead suggestion.
 */
export async function replaceCatalogueDocuments(
  config: SearchConfig,
  documents: readonly SearchDocument[],
): Promise<ReplaceResult> {
  await ensureSearchIndex(config);

  const existing = await listIndexedIds(config);
  const incoming = new Set(documents.map((document) => document.id));
  const stale = [...existing].filter((id) => !incoming.has(id));
  const tasks: number[] = [];

  for (let start = 0; start < documents.length; start += DOCUMENT_BATCH) {
    const batch = documents.slice(start, start + DOCUMENT_BATCH);
    const response = await meili(config, `/indexes/${SEARCH_INDEX}/documents`, {
      method: "POST",
      body: JSON.stringify(batch),
    });

    if (!response.ok) {
      throw new Error(
        `Upserting ${SEARCH_INDEX} documents failed (${response.status}, ${
          meiliErrorCode(await readJson(response)) ?? "unknown"
        }).`,
      );
    }

    const taskUid = await readTaskUid(response);
    if (taskUid !== null) tasks.push(taskUid);
  }

  if (stale.length > 0) {
    const response = await meili(
      config,
      `/indexes/${SEARCH_INDEX}/documents/delete-batch`,
      { method: "POST", body: JSON.stringify(stale) },
    );

    if (!response.ok) {
      throw new Error(
        `Deleting stale ${SEARCH_INDEX} documents failed (${response.status}).`,
      );
    }

    const taskUid = await readTaskUid(response);
    if (taskUid !== null) tasks.push(taskUid);
  }

  for (const taskUid of tasks) {
    await waitForTask(config, taskUid);
  }

  return { indexed: documents.length, removed: stale.length, tasks };
}

export function describeSearchConfig(config: SearchConfig): string {
  return `${config.host} (key: ${apiKeyPreview(config.apiKey)})`;
}

function describe(cause: unknown): string {
  if (cause instanceof Error) return `${cause.name}: ${cause.message}`;
  return "unknown error";
}
