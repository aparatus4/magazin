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
      template: "%s — 3D Print Studio",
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
      siteName: "3D Print Studio",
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
      {/*
        The two faces above the fold are fetched when the browser first lays out
        text, which lands *after* the fallback has been painted: the italic
        serif swapped at 1424 ms and Inter Tight at 1881 ms, and each swap moved
        the hero (CLS 0.076 at 390 px, over the 0.1 budget once the two shifts
        add up). Preloading starts both requests with the HTML instead. React 19
        hoists these into <head>. Below-the-fold faces (the regular serif, the
        italics) stay lazy so they do not compete with the LCP image.
      */}
      <body>
        {/*
          These sit in <body>, not between <html> and <body>: React 19 hoists a
          <link> to <head> from anywhere in the tree, but a host element the
          parser would relocate (a link directly under <html>) is a hydration
          mismatch — the page still renders and simply stops being interactive,
          which is how it was caught.
        */}
        <link
          rel="preload"
          href="/fonts/instrument-serif-italic-latin.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        <link
          rel="preload"
          href="/fonts/inter-tight-latin.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        <JsonLd data={organizationJsonLd({ siteUrl, locale })} />
        <JsonLd data={websiteJsonLd({ siteUrl, locale })} />
        <NextIntlClientProvider>{children}</NextIntlClientProvider>
      </body>
    </html>
  );
}
