export const CATEGORY_HANDLES = [
  "personalised",
  "home",
  "art",
  "jewellery",
  "tech",
  "toys",
  "food",
  "prototypes",
  "health",
  "automotive",
] as const;

export type CategoryHandle = (typeof CATEGORY_HANDLES)[number];

export function isCategoryHandle(value: string): value is CategoryHandle {
  return (CATEGORY_HANDLES as readonly string[]).includes(value);
}
