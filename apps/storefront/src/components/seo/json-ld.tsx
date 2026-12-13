import { serializeJsonLd, type JsonLdNode } from "@/lib/seo/json-ld";

/**
 * Inlines one schema.org record. Server Component only: the builders read the
 * catalogue and the site URL, never anything private.
 */
export function JsonLd({ data }: { data: JsonLdNode | null }) {
  if (!data) return null;

  return (
    <script
      type="application/ld+json"
      // `<` is escaped by serializeJsonLd, so catalogue copy cannot close the tag.
      dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }}
    />
  );
}
