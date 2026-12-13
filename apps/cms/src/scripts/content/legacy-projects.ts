/**
 * The legacy concept site's project case studies, the source for the CMS seed
 * (§5.5 "Projects -> CMS seed", §9.8 phase 5 item 2).
 *
 * GENERATED - do not hand-edit: every string is copied verbatim from
 * `legacy/src/data/catalog.ts` by a one-off generator, so the migrated copy is
 * exactly the copy the frozen Vite app served. From here on, copy lives in
 * Payload - this file is a migration source, not a second source of truth.
 *
 * Two deliberate properties:
 *
 * - **English only.** The legacy catalogue is English, and inventing a Romanian
 *   translation at seed time would put unreviewed prose in front of customers.
 *   The Romanian fields stay empty until §9.8's "Localize all customer-facing
 *   pages" item lands real translations; until then the storefront serves the
 *   English document on the Romanian route with a visible note (see
 *   `apps/storefront/src/lib/cms/client.ts`).
 * - **The cover path is repo-relative.** The seed uploads each file into the
 *   Media collection so the CMS owns its own copies instead of reaching into
 *   the storefront's public folder.
 *
 * These are the studio's own published concept case studies. Before public
 * launch §9.8 replaces them with real studio work and photography.
 */

export interface LegacyProjectSeed {
  /** URL segment; derived from the title with the same rule the CMS applies. */
  slug: string
  year: number
  /** Repo-relative image path, uploaded into the Media collection. */
  cover: string
  alt: string
  title: string
  client: string
  location: string
  services: string[]
  materials: string
  duration: string
  brief: string
  process: string
}

export const LEGACY_PROJECTS: LegacyProjectSeed[] = [
  {
    "slug": "a-portrait-for-maya",
    "year": 2026,
    "cover": "apps/storefront/public/renders/project-maya.jpg",
    "alt": "A 24 cm porcelain portrait bust in a satin finish.",
    "title": "A portrait for Maya",
    "client": "Private commission",
    "location": "Brooklyn, NY",
    "services": [
      "Personalised",
      "Portrait"
    ],
    "materials": "Porcelain, satin finish",
    "duration": "17 studio days",
    "brief": "A 24 cm porcelain portrait, made for a 40th birthday from three quiet photographs.",
    "process": "Maya’s family sent three photographs taken in the same kitchen over a decade. Our sculptor focused on the way she held her head when listening. After one preview and a small adjustment to the jawline, the portrait was printed in 0.06 mm layers and finished by hand. It now sits on the family’s piano, next to the photographs that started it."
  },
  {
    "slug": "the-wren-house",
    "year": 2025,
    "cover": "apps/storefront/public/renders/project-wren.jpg",
    "alt": "A 1:100 sectional architectural model of a courtyard house.",
    "title": "The Wren House",
    "client": "Wren Studio",
    "location": "Hudson Valley, NY",
    "services": [
      "Industry",
      "Architecture"
    ],
    "materials": "Bone white PLA, matte sealed",
    "duration": "3 weeks",
    "brief": "A 1:100 sectional model for a courtyard house — 28 printed parts and 46 hours of machine time.",
    "process": "Wren Studio needed a model that would travel to three client presentations without losing its edges. We split the house into 28 interlocking parts printed at 0.08 mm, assembled them around a hidden magnetic core, and shipped it in a custom foam case. The model now lives in the studio’s library."
  },
  {
    "slug": "halo-for-noon",
    "year": 2025,
    "cover": "apps/storefront/public/renders/project-noon.jpg",
    "alt": "Twelve ivory halo pendants above a cafe counter.",
    "title": "Halo for Noon",
    "client": "Noon Coffee",
    "location": "Amsterdam, NL",
    "services": [
      "Home",
      "Lighting"
    ],
    "materials": "Translucent ivory, hand-polished",
    "duration": "4 weeks",
    "brief": "Twelve warm halo pendants for a corner café that wanted to feel like a living room.",
    "process": "Noon asked for lighting that would make a small café feel like a home at dusk. We printed twelve Halo shades in warm ivory, tuned the translucency for a 2700K source, and delivered them in two batches. The café now keeps a spare on the shelf — just in case."
  },
  {
    "slug": "the-aster-collection",
    "year": 2026,
    "cover": "apps/storefront/public/renders/project-aster.jpg",
    "alt": "Six prototype rings in castable resin on a studio table.",
    "title": "The Aster Collection",
    "client": "Aster Atelier",
    "location": "Milan, IT",
    "services": [
      "Jewellery",
      "Collection"
    ],
    "materials": "Castable resin, silver masters",
    "duration": "4 weeks",
    "brief": "A six-piece prototype collection in castable resin, refined over six iterations in a month.",
    "process": "Aster Atelier came to us with hand-drawn forms that were difficult to fabricate at scale. We modelled and printed the collection in castable resin, refined each iteration with their goldsmith, and handed over production-ready masters. The final rings are now cast in recycled silver and gold."
  },
  {
    "slug": "kite-country",
    "year": 2024,
    "cover": "apps/storefront/public/renders/project-kite.jpg",
    "alt": "A modular tabletop ruin set in a dry-stone finish.",
    "title": "Kite & Country",
    "client": "Private commission",
    "location": "Portland, OR",
    "services": [
      "Games",
      "Tabletop"
    ],
    "materials": "Tough resin, dry stone finish",
    "duration": "6 weeks",
    "brief": "A modular tabletop ruin, commissioned as a gift for a game master and now an edition of 50.",
    "process": "What began as a single tabletop set for a birthday became our most requested collaboration. We refined the nine interlocking pieces for durability, designed a felt-lined travel box, and produced a limited run of fifty sets. Each is numbered under the base."
  },
  {
    "slug": "pulse-in-the-field",
    "year": 2025,
    "cover": "apps/storefront/public/renders/project-pulse.jpg",
    "alt": "A field-trial batch of carbon-fibre drone frames on a workshop bench.",
    "title": "Pulse, in the field",
    "client": "Fieldwork Robotics",
    "location": "Rotterdam, NL",
    "services": [
      "Tech",
      "Prototype"
    ],
    "materials": "Carbon-fibre nylon, sealed",
    "duration": "10 days",
    "brief": "A field trial batch of carbon-fibre drone frames, printed and finished in ten days.",
    "process": "Fieldwork needed twenty frames for a survey season in the polder. We printed their geometry in carbon-fibre nylon, reinforced the motor mounts, and finished every frame by hand. The frames logged over 200 hours of flight with no structural failures. The next run is in design."
  }
]
