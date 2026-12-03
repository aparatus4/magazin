import type { Metadata, Viewport } from "next";
import { hasLocale, NextIntlClientProvider } from "next-intl";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { routing } from "@/i18n/routing";
import { JsonLd } from "@/components/seo/json-ld";
import { getSiteUrl } from "@/lib/env";
import { organizationJsonLd, websiteJsonLd } from "@/lib/seo/json-ld";
import "../../styles/tokens.css";
import "../../styles/globals.css";

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const safeLocale = hasLocale(routing.locales, locale)
    ? locale
    : routing.defaultLocale;
  const t = await getTranslations({ locale: safeLocale, namespace: "Metadata" });

  return {
    metadataBase: new URL(getSiteUrl()),
    title: {
      default: t("title"),
      template: "%s — FORMA",
    },
    description: t("description"),
    alternates: {
      canonical: `/${safeLocale}`,
      languages: {
        ro: "/ro",
        en: "/en",
        "x-default": "/ro",
      },
    },
    // Shared card fields only. `title`, `description` and `images` are
    // deliberately absent: Next fills them per page from that page's own
    // metadata and its `opengraph-image`, so a product link shows the product.
    // Declaring them here made every share say the site's tagline.
    openGraph: {
      type: "website",
      siteName: "FORMA",
      locale: safeLocale === "ro" ? "ro_RO" : "en_GB",
    },
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#faf9f6",
};

export default async function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;

  if (!hasLocale(routing.locales, locale)) {
    notFound();
  }

  const siteUrl = getSiteUrl();

  return (
    <html lang={locale} data-scroll-behavior="smooth">
      <body>
        <JsonLd data={organizationJsonLd({ siteUrl, locale })} />
        <JsonLd data={websiteJsonLd({ siteUrl, locale })} />
        <NextIntlClientProvider>{children}</NextIntlClientProvider>
      </body>
    </html>
  );
}
