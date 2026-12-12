import {
  Boxes,
  CakeSlice,
  Car,
  Cpu,
  Gamepad2,
  Gem,
  HeartPulse,
  Home,
  Landmark,
  UserRound,
  type LucideIcon,
} from "lucide-react";

/**
 * The ten disciplines' visual identity (PLAN.md §9.10 VF-4 / VF-11).
 *
 * Tints and icons are ported from the concept's `legacy/src/data/catalog.ts` and
 * `CategoryIcon.tsx`; the counts and the pill links are **not** — they come from
 * Medusa through `getNavCategories()` at render time, because the concept's
 * "24+ pieces" is a demo claim.
 *
 * This module is data only (no server-only import), so the mega menu — a Client
 * Component — and the server-rendered index share one definition.
 */

export interface DisciplineVisual {
  icon: LucideIcon;
  /** Card tint, kept light enough for `--ink` text at AA contrast. */
  tint: string;
  /** The two disciplines the concept featured carry imagery. */
  featuredImage?: string;
}

export const DISCIPLINE_VISUALS: Record<string, DisciplineVisual> = {
  personalised: { icon: UserRound, tint: "#efe4d7", featuredImage: "/renders/portrait-bust.jpg" },
  home: { icon: Home, tint: "#e3e8dd" },
  art: { icon: Landmark, tint: "#e7e1ec" },
  jewellery: { icon: Gem, tint: "#f0e1e0" },
  tech: { icon: Cpu, tint: "#e1e4e5" },
  toys: { icon: Gamepad2, tint: "#dde6ea" },
  food: { icon: CakeSlice, tint: "#f2e8d8" },
  prototypes: { icon: Boxes, tint: "#e6e5e0", featuredImage: "/renders/echo-house.jpg" },
  health: { icon: HeartPulse, tint: "#e2e9e8" },
  automotive: { icon: Car, tint: "#e4e1dc" },
};

const FALLBACK: DisciplineVisual = { icon: Boxes, tint: "var(--paper-deep)" };

export function disciplineVisual(handle: string): DisciplineVisual {
  return DISCIPLINE_VISUALS[handle] ?? FALLBACK;
}

export function isFeaturedDiscipline(handle: string): boolean {
  return Boolean(DISCIPLINE_VISUALS[handle]?.featuredImage);
}
