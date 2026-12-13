/**
 * Contract tests for the CMS → storefront revalidation vocabulary (§9.8 Phase 5).
 *
 * The tag builders are asserted by name because the failure this contract
 * exists to prevent is silent: Next never assigns a tag over 256 characters,
 * and a tag built from free text (an unslugged title, a filename) would simply
 * never match, so a publish would look like it revalidated nothing. A bad slug
 * must be refused by the builder, not interpolated.
 *
 * Run against the built output (`pnpm --filter @forma/contracts test` builds
 * first) so the package is exercised exactly as the storefront and CMS consume it.
 */
const assert = require("node:assert/strict")
const { test, describe } = require("node:test")

const {
  CMS_DOC_KINDS,
  CMS_GLOBALS,
  CMS_SLUG_PATTERN,
  cmsAllTag,
  cmsDocTag,
  cmsGlobalTag,
  cmsIndexTag,
  cmsRevalidateBodySchema,
  collectCmsTags,
  isCmsSlug,
} = require("../dist/cms.js")

describe("the CMS tag vocabulary", () => {
  test("is the four document kinds and two globals, and nothing else", () => {
    assert.deepEqual([...CMS_DOC_KINDS], ["project", "journal", "material", "testimonial"])
    assert.deepEqual([...CMS_GLOBALS], ["homepage", "about"])
  })

  test("builds namespaced, stable tags", () => {
    assert.equal(cmsGlobalTag("homepage"), "cms:homepage")
    assert.equal(cmsGlobalTag("about"), "cms:about")
    assert.equal(cmsDocTag("project", "mobius-vase"), "cms:project:mobius-vase")
    assert.equal(cmsIndexTag("journal"), "cms:index:journal")
    assert.equal(cmsAllTag(), "cms:all")
  })

  test("stays well under Next's 256-character tag limit for the longest legal slug", () => {
    const longest = "a".repeat(128)
    assert.ok(isCmsSlug(longest))
    assert.ok(cmsDocTag("material", longest).length < 256)
    assert.equal(CMS_SLUG_PATTERN.test("Uppercase"), false)
    assert.equal(isCmsSlug("../etc/passwd"), false)
    assert.equal(isCmsSlug("has space"), false)
  })
})

describe("collectCmsTags", () => {
  test("maps a project publish to its index and document tags", () => {
    assert.deepEqual(collectCmsTags({ projects: ["mobius-vase"] }), [
      "cms:index:project",
      "cms:project:mobius-vase",
    ])
  })

  test("maps the globals and testimonials", () => {
    assert.deepEqual(collectCmsTags({ homepage: true }), ["cms:homepage"])
    assert.deepEqual(collectCmsTags({ about: true }), ["cms:about"])
    // A testimonial has no slug line, so it clears the kind index and the all tag.
    assert.deepEqual(collectCmsTags({ testimonials: true }), ["cms:index:testimonial", "cms:all"])
  })

  test("dedupes and never yields an empty tag", () => {
    const tags = collectCmsTags({ projects: ["a", "a"], journal: ["b"] })
    assert.deepEqual(tags, ["cms:index:project", "cms:project:a", "cms:index:journal", "cms:journal:b"])
    assert.equal(new Set(tags).size, tags.length)
    assert.ok(tags.every((tag) => tag.length > 0))
  })

  test("returns nothing for an absent or empty body", () => {
    assert.deepEqual(collectCmsTags(undefined), [])
    assert.deepEqual(collectCmsTags({}), [])
  })
})

describe("cmsRevalidateBodySchema", () => {
  test("is strict: an unknown key is refused, not stripped", () => {
    assert.equal(cmsRevalidateBodySchema.safeParse({ homepage: true }).success, true)
    assert.equal(cmsRevalidateBodySchema.safeParse({ homepge: true }).success, false)
  })

  test("refuses a slug-shaped mistake before it becomes an unrevalidatable tag", () => {
    assert.equal(cmsRevalidateBodySchema.safeParse({ projects: ["Not A Slug"] }).success, false)
    assert.equal(cmsRevalidateBodySchema.safeParse({ projects: ["ok-slug"] }).success, true)
  })
})
