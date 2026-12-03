import { isCmsSlug } from "@forma/contracts/cms";

/**
 * Payload documents -> the shape the storefront renders (§9.8 Phase 5, item 2).
 *
 * One module owns both halves of "read a CMS document": the small Lexical
 * rich-text reader and the field mapping. They live together because the
 * storefront's `node --test` runner imports source files directly and Node does
 * no extensionless resolution - a second local module would need `.ts`
 * specifiers the app's `moduleResolution: "bundler"` config does not allow. The
 * inputs are still two clearly separated sections.
 *
 * The document is **untrusted input**: it crosses a network boundary, an editor
 * writes it, and a schema change on the CMS side must not become a crash or a
 * half-rendered page. So every field is read defensively and anything
 * unrecognised is dropped rather than coerced:
 *
 * - A document without a valid slug or a title is **not a project** and maps to
 *   `null`; the list read filters those out. A card with no title would be an
 *   invisible link.
 * - Media relations may arrive as an id (unexpanded) or as an object; only the
 *   object form yields an image, and its URL is made absolute against the CMS
 *   origin because the storefront's `next/image` loader neads an origin.
 * - Rich text becomes plain paragraph strings; **no HTML is ever produced**, so
 *   an editor cannot inject markup into a page.
 *
 * Pure: no fetch, no `server-only`, no lock - the writer lives in `./client.ts`.
 */

// --- rich text -------------------------------------------------------------

/**
 * A deliberately small reader for Payload's Lexical rich text.
 *
 * The storefront renders editorial paragraphs, nothing else. Rather than ship a
 * full editor renderer (and its XSS surface) the CMS does not yet use, this
 * extracts **paragraph-level plain text** and refuses everything else:
 *
 * - `paragraph`, `quote`, `heading` and list items become one string each.
 * - The visible words of every descendant are kept; `bold`/`italic`/`underline`
 *   marks, link targets and other attributes are dropped, because the site's
 *   typography comes from its own stylesheet and an editor pasting arbitrary
 *   inline styles must not be able to restyle it.
 * - A node type this renderer does not understand contributes **no paragraph** -
 *   a `horizontalrule` or an `upload` must not silently become prose.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The visible words of a block, from every descendant node. Formatting marks,
 * link targets and any other attribute are discarded: the words are what a
 * reader must not lose, the styling is the site's own.
 */
const collectText = (nodes: unknown): string => {
  if (!Array.isArray(nodes)) return "";

  return nodes
    .map((child) => {
      if (!isRecord(child)) return "";
      if (typeof child.text === "string") return child.text;
      return collectText(child.children);
    })
    .join("");
};

const BLOCK_TYPES = new Set(["paragraph", "quote", "listitem", "list-item", "heading"]);

const walk = (nodes: unknown, out: string[]): void => {
  if (!Array.isArray(nodes)) return;

  for (const child of nodes) {
    if (!isRecord(child)) continue;

    const type = typeof child.type === "string" ? child.type : null;
    if (!type) continue;

    if (type === "list") {
      // Kept as paragraphs: a list of steps reads fine as sentences, and a
      // bullet glyph would naad styles the CMS does not control.
      walk(child.children ?? (Array.isArray(child.listItems) ? child.listItems : []), out);
      continue;
    }

    if (BLOCK_TYPES.has(type)) {
      const text = collectText(child.children).trim();
      if (text.length > 0) out.push(text);
    }
    // Everything else (link, upload, horizontalrule, ...) is skipped on purpose.
  }
};

/**
 * Paragraph strings from a Lexical document, or an empty array when the value is
 * absent, malformed, or contains nothing this renderer understands. An empty
 * array is the honost answer: the page then renders no body rather than a
 * half-parsed one.
 */
export function richTextToParagraphs(value: unknown): string[] {
  if (!isRecord(value)) return [];

  const out: string[] = [];
  walk(value.root && isRecord(value.root) ? value.root.children : undefined, out);

  return out;
}

// --- mapping ---------------------------------------------------------------

export interface CmsImage {
  /** Full-size URL, absolute. */
  url: string;
  /** The `card` derivative when the CMS generated one; otherwise `url`. */
  cardUrl: string;
  alt: string;
  width: number | null;
  height: number | null;
}

export interface CmsProject {
  slug: string;
  title: string;
  /**
   * The locale the served copy actually came from. It equals the requested page
   * locale when that locale holds a translation, and the CMS's content locale
   * (`en`) when it does not - the page then says so instead of presenting
   * untranslated prose as if it were Romannian.
   */
  contentLocale: string;
  client: string | null;
  location: string | null;
  year: number | null;
  services: string[];
  materials: string | null;
  duration: string | null;
  cover: CmsImage | null;
  gallery: CmsImage[];
  brief: string[];
  challenge: string[];
  process: string[];
  result: string[];
  clientQuote: string | null;
  seoTitle: string | null;
  seoDescription: string | null;
  updatedAt: string | null;
}

export interface ProjectMappingOptions {
  /** The CMS origin, without a trailing slash. */
  cmsBaseUrl: string;
  /** The locale the document was requested in; stamped onto the result. */
  contentLocale: string;
}

const readString = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const readNumber = (value: unknown): number | null => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

const readStringArray = (value: unknown, key: string): string[] => {
  if (!Array.isArray(value)) return [];

  return value
    .map((entry) => (isRecord(entry) ? readString(entry[key]) : null))
    .filter((entry): entry is string => entry !== null);
};

/**
 * An absolute media URL. Payload stores a root-relative `url`
 * (`/api/media/file/<filename>`) or, with `serverURL` set, an absolute one;
 * either way `next/image` needs an origin.
 */
const toAbsoluteUrl = (url: string | null, baseUrl: string): string | null => {
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) return url;
  return `${baseUrl}${url.startsWith("/") ? "" : "/"}${url}`;
};

const readImage = (value: unknown, { cmsBaseUrl }: ProjectMappingOptions): CmsImage | null => {
  // An unexpanded relation is an id (a string): no bytes, no image.
  if (!isRecord(value)) return null;

  const url = toAbsoluteUrl(readString(value.url), cmsBaseUrl);
  if (!url) return null;

  const sizes = isRecord(value.sizes) ? value.sizes : {};
  const card = isRecord(sizes.card) ? sizes.card : {};

  return {
    url,
    cardUrl: toAbsoluteUrl(readString(card.url), cmsBaseUrl) ?? url,
    alt: readString(value.alt) ?? "",
    width: readNumber(value.width),
    height: readNumber(value.height),
  };
};

const readGallery = (value: unknown, options: ProjectMappingOptions): CmsImage[] => {
  if (!Array.isArray(value)) return [];

  return value
    .map((entry) =>
      // A gallery row is `{ image, id }`; the image itself is the relation.
      readImage(isRecord(entry) ? entry.image : null, options),
    )
    .filter((image): image is CmsImage => image !== null);
};

export function mapProject(
  doc: unknown,
  options: ProjectMappingOptions,
): CmsProject | null {
  if (!isRecord(doc)) return null;

  const slug = readString(doc.slug);
  const title = readString(doc.title);

  // No slug means no URL and no cache tag; no title means no link text.
  if (!slug || !isCmsSlug(slug) || !title) return null;

  const seo = isRecord(doc.seo) ? doc.seo : {};

  return {
    slug,
    title,
    contentLocale: options.contentLocale,
    client: readString(doc.client),
    location: readString(doc.location),
    year: readNumber(doc.year),
    services: readStringArray(doc.services, "name"),
    materials: readString(doc.materials),
    duration: readString(doc.duration),
    cover: readImage(doc.cover, options),
    gallery: readGallery(doc.gallery, options),
    brief: richTextToParagraphs(doc.brief),
    challenge: richTextToParagraphs(doc.challenge),
    process: richTextToParagraphs(doc.process),
    result: richTextToParagraphs(doc.result),
    clientQuote: readString(doc.clientQuote),
    seoTitle: readString(seo.title),
    seoDescription: readString(seo.description),
    updatedAt: readString(doc.updatedAt),
  };
}

/** Every document that maps to a project, in the order the CMS returned them. */
export function mapProjects(docs: unknown, options: ProjectMappingOptions): CmsProject[] {
  if (!Array.isArray(docs)) return [];

  return docs
    .map((doc) => mapProject(doc, options))
    .filter((project): project is CmsProject => project !== null);
}

/** The first paragraph of a section, for a card or an intro line. */
export const firstParagraph = (paragraphs: readonly string[]): string | null =>
  paragraphs.length > 0 ? paragraphs[0] : null;

/** How many documents a single CMS list read asks for. */
export const CMS_PROJECT_LIMIT = 100;

/**
 * The Payload REST query for a project read. Pure and exported so a test can
 * pin the wiring — every clause here has been wrong at least once:
 *
 * - `where[_status][equals]=published`, so a draft never reaches a public page.
 * - `depth=2`, so `cover` and `gallery` arrive as media documents (at depth 0
 *   they are ids, and an id is not an image).
 * - `fallbackLocale=none`. `payload.config.ts` sets `localization.fallback: true`
 *   with `defaultLocale: "ro"`, and Payload's `sanitizeFallbackLocale` then fills
 *   a value missing in the requested locale from the default one — measured: a
 *   project authored only in Romanian comes back with its Romanian `title` on a
 *   `?locale=en` request. Accepting that defeats this module's whole rule, since
 *   the mapper would see a title, stamp `contentLocale: "en"`, and serve Romanian
 *   prose to an English reader with no note. With `none`, a missing translation
 *   is always absent, and the only fallback left is the explicit one in
 *   `./client.ts`, which knows the direction it may travel.
 */
export function buildProjectListQuery(
  locale: string,
  options: { slug?: string; limit?: number } = {},
): URLSearchParams {
  const params = new URLSearchParams();
  params.set("where[_status][equals]", "published");
  params.set("depth", "2");
  params.set("locale", locale);
  params.set("fallbackLocale", "none");
  params.set("limit", String(options.limit ?? CMS_PROJECT_LIMIT));

  if (options.slug) params.set("where[slug][equals]", options.slug);

  return params;
}

/**
 * Combines a locale's own documents with the content locale's, without ever
 * serving one locale's copy as if it were another's.
 *
 * `preferred` keeps its order and its own entries win; documents from
 * `fallback` are appended only when their slug is absent from `preferred`, and
 * they carry the `contentLocale` the read stamped on them — which is what the
 * page uses to decide whether to show the "not translated yet" note.
 *
 * Pure and order-stable: `node --test` covers it, and no document is ever
 * mutated.
 */
export function mergeLocalizedProjects(
  preferred: readonly CmsProject[],
  fallback: readonly CmsProject[],
): CmsProject[] {
  const seen = new Set(preferred.map((project) => project.slug));

  return [
    ...preferred,
    ...fallback.filter((project) => !seen.has(project.slug)),
  ];
}
