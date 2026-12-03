import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { cmsDocTag, cmsIndexTag, isCmsSlug } from "@forma/contracts/cms";
import { routing } from "@/i18n/routing";
import { getCmsConfig } from "@/lib/env";
import { mapProjects, type CmsProject } from "./projects";

/**
 * Editorial reads from Payload (§9.8 Phase 5).
 *
 * The catalogue's two rules apply here too:
 *
 * 1. **`use cache` plus a tag from the shared contract.** `cms:index:project` and
 *    `cms:project:<slug>` are built by `@forma/contracts/cms` — the same builders
 *    the CMS signs and the storefront's `/api/revalidate` collects — so the tag
 *    an editor's publish clears is literally the tag this read set.
 * 2. **A read failure is an empty page, not an error page.** The CMS is optional
 *    (`CMS_BASE_URL` unset) and may be down; a broken read renders the honest
 *    empty state, and `verify:env` is where a misconfigured deployment is
 *    reported. `cacheLife("hours")` bounds how long a failure is remembered.
 *
 * One rule is specific to editorial content: **a missing translation is not a
 * missing document.** The CMS content is English today (the legacy copy), and
 * Payload returns *nothing* for a locale that holds no translation rather than
 * falling back — measured: `?locale=ro` answers documents with no `title`, while
 * `?locale=en` answers them whole. So a locale with no translation is served the
 * content locale's document, stamped with `contentLocale`, and the page says
 * plainly that it is the English version. Falling back *towards* Romanian is
 * never done: an English reader is not shown Romanian.
 */

/** The locale the CMS content is authored in until translations land. */
export const CMS_CONTENT_LOCALE = "en";

/** The CMS is ours: the page reads its whole published set in one request. */
const PROJECT_LIMIT = 100;

const normaliseLocale = (locale: string): string =>
  (routing.locales as readonly string[]).includes(locale) ? locale : routing.defaultLocale;

const projectQuery = (locale: string): URLSearchParams => {
  const params = new URLSearchParams();
  params.set("where[_status][equals]", "published");
  params.set("depth", "2");
  params.set("locale", locale);
  params.set("limit", String(PROJECT_LIMIT));
  return params;
};

async function fetchDocs(url: URL): Promise<unknown[] | null> {
  try {
    const response = await fetch(url, { headers: { accept: "application/json" } });
    if (!response.ok) return null;

    const body: unknown = await response.json();
    if (typeof body !== "object" || body === null) return null;

    const docs = (body as { docs?: unknown }).docs;
    return Array.isArray(docs) ? docs : null;
  } catch {
    // Network error, DNS failure, a CMS mid-restart: an empty read.
    return null;
  }
}

const projectListUrl = (baseUrl: string, locale: string): URL => {
  const params = projectQuery(locale);
  params.set("sort", "-year");
  return new URL(`/api/projects?${params.toString()}`, baseUrl);
};

async function readProjectList(locale: string): Promise<CmsProject[]> {
  "use cache";
  cacheLife("hours");
  cacheTag(cmsIndexTag("project"));

  const config = getCmsConfig();
  if (!config) return [];

  const docs = await fetchDocs(projectListUrl(config.baseUrl, locale));
  if (docs === null) return [];

  return mapProjects(docs, { cmsBaseUrl: config.baseUrl, contentLocale: locale });
}

/** Published projects, newest year first, in the requested locale when possible. */
export async function listProjects(locale: string): Promise<CmsProject[]> {
  const requested = normaliseLocale(locale);
  const projects = await readProjectList(requested);

  // `readProjectList` filters out untranslated documents (they arrive without a
  // title), so an empty list on a non-content locale means "no translation yet".
  if (projects.length > 0 || requested === CMS_CONTENT_LOCALE) return projects;

  return readProjectList(CMS_CONTENT_LOCALE);
}

/**
 * One published project by slug, or null.
 *
 * The slug comes from a URL segment and is used to build a cache tag, so it is
 * validated **before** the cached function: a malformed segment must be a
 * not-found, never a tag that throws (Next silently drops a tag over 256
 * characters, which would turn a bad URL into a permanently stale page).
 */
export async function getProjectBySlug(
  locale: string,
  slug: string,
): Promise<CmsProject | null> {
  if (!isCmsSlug(slug)) return null;

  const requested = normaliseLocale(locale);
  const project = await readProjectBySlug(requested, slug);

  if (project || requested === CMS_CONTENT_LOCALE) return project;

  return readProjectBySlug(CMS_CONTENT_LOCALE, slug);
}

async function readProjectBySlug(
  locale: string,
  slug: string,
): Promise<CmsProject | null> {
  "use cache";
  cacheLife("hours");
  cacheTag(cmsDocTag("project", slug), cmsIndexTag("project"));

  const config = getCmsConfig();
  if (!config) return null;

  const params = projectQuery(locale);
  params.set("limit", "1");
  params.set("where[slug][equals]", slug);

  const docs = await fetchDocs(new URL(`/api/projects?${params.toString()}`, config.baseUrl));
  if (docs === null) return null;

  const [mapped] = mapProjects(docs, { cmsBaseUrl: config.baseUrl, contentLocale: locale });
  return mapped ?? null;
}
