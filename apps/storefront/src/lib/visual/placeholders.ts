/**
 * PLACEHOLDER registry (PLAN.md D-85, "use the placeholder stuff until further
 * notice"). One grep finds everything that is standing in for owner-supplied
 * content:
 *
 *     grep -rn "PLACEHOLDER" apps/storefront/src/lib/visual
 *
 * The ten discipline taglines are the concept's own marketing copy. They are
 * real localized strings in `messages/{ro,en}.json` under
 * `Home.Disciplines.taglines`, which JSON cannot carry a comment in — so the
 * keys are listed here and a later pass deletes this file once the client's
 * copy replaces them.
 *
 * Not placeholders, and never to be treated as such:
 *
 * - a review (none is shown; inventing one is forbidden by §1.6/§9.2),
 * - a portrait price (still §3 decision 2),
 * - a product count (those are live Medusa counts).
 */
export const PLACEHOLDER_DISCIPLINE_TAGLINES = [
  "Home.Disciplines.taglines.personalised",
  "Home.Disciplines.taglines.home",
  "Home.Disciplines.taglines.art",
  "Home.Disciplines.taglines.jewellery",
  "Home.Disciplines.taglines.tech",
  "Home.Disciplines.taglines.toys",
  "Home.Disciplines.taglines.food",
  "Home.Disciplines.taglines.prototypes",
  "Home.Disciplines.taglines.health",
  "Home.Disciplines.taglines.automotive",
] as const;

/**
 * PLACEHOLDER imagery: the materials rail and the featured discipline cells use
 * the existing catalogue renders in `public/renders/`. They are CGI, labelled
 * as renders elsewhere on the site, and become studio photography when the
 * client supplies it.
 */
export const PLACEHOLDER_RENDER_IMAGES = [
  "/renders/aster-ring.jpg",
  "/renders/mobius-vase.jpg",
  "/renders/echo-house.jpg",
  "/renders/portrait-bust.jpg",
] as const;
