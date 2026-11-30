import { defineRouting } from "next-intl/routing";

export const routing = defineRouting({
  locales: ["ro", "en"],
  defaultLocale: "ro",
  localePrefix: "always",
  // Romanian is the primary market. Do not silently switch language from the
  // browser's Accept-Language header; `/` always lands on `/ro`.
  localeDetection: false,
});
