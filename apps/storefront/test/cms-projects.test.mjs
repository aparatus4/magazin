import assert from "node:assert/strict";
import { test } from "node:test";

import { richTextToParagraphs } from "../src/lib/cms/projects.ts";
import {
  buildProjectListQuery,
  firstParagraph,
  mapProject,
  mapProjects,
  mergeLocalizedProjects,
} from "../src/lib/cms/projects.ts";

const CMS = "http://localhost:3001";

const paragraph = (text) => ({
  type: "paragraph",
  version: 1,
  children: [{ type: "text", text, version: 1 }],
});

const lexical = (...texts) => ({
  root: { type: "root", children: texts.map(paragraph) },
});

const media = (overrides = {}) => ({
  id: 1,
  url: "/api/media/file/project-maya.jpg",
  alt: "A porcelain bust",
  width: 1480,
  height: 1110,
  sizes: { card: { url: null } },
  ...overrides,
});

const doc = (overrides = {}) => ({
  slug: "a-portrait-for-maya",
  title: "A portrait for Maya",
  client: "Private commission",
  location: "Brooklyn, NY",
  year: 2026,
  services: [{ name: "Personalised" }, { name: "Portrait" }],
  materials: "Porcelain, satin finish",
  duration: "17 studio days",
  cover: media(),
  gallery: [{ image: media({ url: "/api/media/file/gallery-1.jpg" }) }],
  brief: lexical("A 24 cm portrait."),
  challenge: lexical("The kitchen lighting."),
  process: lexical("Three photographs.", "A small adjustment."),
  result: lexical(),
  clientQuote: "It sits on the piano.",
  seo: { title: "A portrait for Maya", description: "From three photographs." },
  updatedAt: "2026-12-03T20:11:04.346Z",
  ...overrides,
});

// --- rich text -------------------------------------------------------------

test("paragraphs come back in document order", () => {
  assert.deepEqual(richTextToParagraphs(lexical("one", "two")), ["one", "two"]);
});

test("the visible words survive marks, links and unknown inline nodes", () => {
  const value = {
    root: {
      children: [
        {
          type: "paragraph",
          children: [
            { type: "text", text: "bold", format: 1 },
            {
              type: "link",
              fields: { url: "http://example.org" },
              children: [{ type: "text", text: " and a link" }],
            },
            { type: "linebreak" },
          ],
        },
      ],
    },
  };

  assert.deepEqual(richTextToParagraphs(value), ["bold and a link"]);
});

test("a list keeps its items as paragraphs, without bullet glyphs", () => {
  const value = {
    root: {
      children: [
        {
          type: "list",
          listType: "bullet",
          children: [
            { type: "listitem", children: [paragraph("first step")] },
            { type: "listitem", children: [paragraph("second step")] },
          ],
        },
      ],
    },
  };

  assert.deepEqual(richTextToParagraphs(value), ["first step", "second step"]);
});

test("an unknown block contributes no paragraph of its own", () => {
  const value = {
    root: { children: [{ type: "superunknown", children: [paragraph("hidden")] }] },
  };

  assert.deepEqual(richTextToParagraphs(value), []);
});

test("a malformed or absent value is an empty list, never a crash", () => {
  assert.deepEqual(richTextToParagraphs(null), []);
  assert.deepEqual(richTextToParagraphs("porcelain"), []);
  assert.deepEqual(richTextToParagraphs({ root: { children: "not an array" } }), []);
  assert.deepEqual(richTextToParagraphs({ root: { children: [null, 42] } }), []);
});

test("an empty paragraph does not become an empty string", () => {
  assert.deepEqual(richTextToParagraphs(lexical("   ")), []);
});

// --- mapping ---------------------------------------------------------------

test("a document maps field by field", () => {
  const project = mapProject(doc(), { cmsBaseUrl: CMS, contentLocale: "en" });

  assert.ok(project);
  assert.equal(project.slug, "a-portrait-for-maya");
  assert.equal(project.title, "A portrait for Maya");
  assert.equal(project.contentLocale, "en");
  assert.equal(project.year, 2026);
  assert.deepEqual(project.services, ["Personalised", "Portrait"]);
  assert.deepEqual(project.brief, ["A 24 cm portrait."]);
  assert.deepEqual(project.process, ["Three photographs.", "A small adjustment."]);
  assert.deepEqual(project.result, []);
  assert.equal(project.clientQuote, "It sits on the piano.");
  assert.equal(project.seoTitle, "A portrait for Maya");
  assert.equal(project.updatedAt, "2026-12-03T20:11:04.346Z");
});

test("a media URL is made absolute against the CMS origin", () => {
  const project = mapProject(doc(), { cmsBaseUrl: CMS, contentLocale: "en" });

  assert.equal(project.cover.url, `${CMS}/api/media/file/project-maya.jpg`);
  // No `card` derivative (sharp is not installed), so the card uses the original.
  assert.equal(project.cover.cardUrl, project.cover.url);
  assert.equal(
    project.gallery[0].url,
    `${CMS}/api/media/file/gallery-1.jpg`,
  );
});

test("a generated card derivative is preferred for the grid", () => {
  const project = mapProject(
    doc({ cover: media({ sizes: { card: { url: "/api/media/file/project-maya-768.jpg" } } }) }),
    { cmsBaseUrl: CMS, contentLocale: "en" },
  );

  assert.equal(project.cover.url, `${CMS}/api/media/file/project-maya.jpg`);
  assert.equal(project.cover.cardUrl, `${CMS}/api/media/file/project-maya-768.jpg`);
});

test("an unexpanded relation is not an image", () => {
  const project = mapProject(doc({ cover: 7, gallery: [{ image: 9 }] }), {
    cmsBaseUrl: CMS,
    contentLocale: "en",
  });

  assert.equal(project.cover, null);
  assert.deepEqual(project.gallery, []);
});

test("a document without a title or with an unslugged handle is not a project", () => {
  const options = { cmsBaseUrl: CMS, contentLocale: "en" };

  assert.equal(mapProject(doc({ title: null }), options), null);
  assert.equal(mapProject(doc({ title: "   " }), options), null);
  assert.equal(mapProject(doc({ slug: null }), options), null);
  assert.equal(mapProject(doc({ slug: "Not A Slug" }), options), null);
  assert.equal(mapProject(null, options), null);
  assert.equal(mapProject("nope", options), null);
});

test("a document without a seo group or a year still maps", () => {
  const project = mapProject(doc({ seo: undefined, year: "2025" }), {
    cmsBaseUrl: CMS,
    contentLocale: "ro",
  });

  assert.equal(project.year, 2025);
  assert.equal(project.seoTitle, null);
  assert.equal(project.seoDescription, null);
  assert.equal(project.contentLocale, "ro");
});

test("an unknown services shape is dropped rather than coerced", () => {
  const project = mapProject(doc({ services: ["Portrait", null, { nope: 1 }] }), {
    cmsBaseUrl: CMS,
    contentLocale: "en",
  });

  assert.deepEqual(project.services, []);
});

test("a list maps only its valid documents, preserving order", () => {
  const projects = mapProjects(
    [doc({ slug: "b-second" }), { slug: 1 }, doc({ slug: "a-first" })],
    { cmsBaseUrl: CMS, contentLocale: "en" },
  );

  assert.deepEqual(
    projects.map((project) => project.slug),
    ["b-second", "a-first"],
  );
});

test("a non-array payload maps to an empty list", () => {
  assert.deepEqual(mapProjects(undefined, { cmsBaseUrl: CMS, contentLocale: "en" }), []);
  assert.deepEqual(mapProjects({ docs: [] }, { cmsBaseUrl: CMS, contentLocale: "en" }), []);
});

test("firstParagraph answers null instead of undefined", () => {
  assert.equal(firstParagraph([]), null);
  assert.equal(firstParagraph(["only"]), "only");
});

// --- the read wiring -------------------------------------------------------

test("the list query asks for published documents in one locale, with fallback off", () => {
  const params = buildProjectListQuery("en");

  assert.equal(params.get("where[_status][equals]"), "published");
  assert.equal(params.get("locale"), "en");
  assert.equal(params.get("limit"), "100");
  assert.equal(params.get("depth"), "2");
  // Without this, a project authored only in Romanian comes back with Romanian
  // copy on an English read (measured against Payload 3.94.2) and the mapper
  // would stamp it `contentLocale: "en"`.
  assert.equal(params.get("fallbackLocale"), "none");
  assert.equal(params.get("where[slug][equals]"), null);
});

test("the single-document query filters by slug and asks for one row", () => {
  const params = buildProjectListQuery("ro", { slug: "halo-for-noon", limit: 1 });

  assert.equal(params.get("where[slug][equals]"), "halo-for-noon");
  assert.equal(params.get("limit"), "1");
  assert.equal(params.get("locale"), "ro");
  assert.equal(params.get("fallbackLocale"), "none");
});

// --- the locale merge ------------------------------------------------------

const stub = (slug, contentLocale = "en") => ({
  slug,
  title: slug,
  contentLocale,
});

test("a locale's own documents keep their order and win over the fallback", () => {
  const merged = mergeLocalizedProjects(
    [stub("translated-a", "ro"), stub("translated-b", "ro")],
    [stub("translated-a"), stub("english-only")],
  );

  assert.deepEqual(
    merged.map((project) => [project.slug, project.contentLocale]),
    [
      ["translated-a", "ro"],
      ["translated-b", "ro"],
      ["english-only", "en"],
    ],
  );
});

test("partial translations append the untranslated documents instead of hiding them", () => {
  // The failure this replaces: a non-empty preferred list used to short-circuit
  // the fallback, so `english-only` vanished from this locale's index.
  const merged = mergeLocalizedProjects([stub("translated-a", "ro")], [
    stub("translated-a"),
    stub("english-only"),
    stub("another-english-one"),
  ]);

  assert.deepEqual(
    merged.map((project) => project.slug),
    ["translated-a", "english-only", "another-english-one"],
  );
});

test("an empty locale list is entirely the fallback, and vice versa", () => {
  assert.deepEqual(
    mergeLocalizedProjects([], [stub("a"), stub("b")]).map((p) => p.slug),
    ["a", "b"],
  );
  assert.deepEqual(
    mergeLocalizedProjects([stub("a", "ro")], []).map((p) => p.slug),
    ["a"],
  );
  assert.deepEqual(mergeLocalizedProjects([], []), []);
});

test("the merge does not mutate its inputs", () => {
  const preferred = [stub("a", "ro")];
  const fallback = [stub("a"), stub("b")];
  const merged = mergeLocalizedProjects(preferred, fallback);

  assert.notEqual(merged, preferred);
  assert.equal(preferred.length, 1);
  assert.equal(fallback.length, 2);
});
