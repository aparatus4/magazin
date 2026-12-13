import type { Metadata } from "next";
import { ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { PageHero } from "@/components/ui/page-hero";
import { FocusOnMount } from "@/components/ui/focus-on-mount";
import { Link } from "@/i18n/navigation";
import { readOrderId } from "@/lib/checkout/order-cookie";
import { pageMetadata } from "@/lib/seo/page-metadata";

/**
 * The confirmation is reached by a Server Action redirect, which is a soft
 * navigation: nothing announces it on its own. The title names it for the tab
 * and the history entry, and the heading is focused on mount so a screen-reader
 * user hears "Comandă confirmată" (and then the order reference) instead of
 * being silently dropped on `<body>` after paying.
 */
/** The heading a keyboard user lands on; see the note above `generateMetadata`. */
const CONFIRMATION_FOCUS_ID = "checkout-confirmation";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Checkout" });

  return {
    title: t("confirmedLabel"),
    ...pageMetadata({ locale, path: "/checkout/confirmation" }),
    robots: { index: false, follow: false },
  };
}

export default function ConfirmationPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  return (
    <Suspense fallback={null}>
      <Confirmation params={params} />
    </Suspense>
  );
}

/**
 * Reads the short-lived order cookie written by `completeCheckout`. The page
 * shows the order reference and nothing else: it never fetches another
 * customer's order and never echoes address or payment detail.
 */
async function Confirmation({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Checkout" });
  const orderId = await readOrderId();

  return (
    <>
      <FocusOnMount targetId={CONFIRMATION_FOCUS_ID} />
      <PageHero
        focusId={CONFIRMATION_FOCUS_ID}
        label={t("confirmedLabel")}
        title={t.rich("confirmedTitle", {
          em: (chunks) => <em className="serif">{chunks}</em>,
        })}
        intro={t("confirmedCopy")}
      />

      <section className="section section--flush">
        <div className="container">
          <div className="empty-band">
            {orderId ? (
              <>
                <h2 className="checkout-order-ref">{orderId}</h2>
                <p>{t("orderNumberCopy")}</p>
              </>
            ) : (
              <h2>{t("confirmedFallback")}</h2>
            )}
            <Link className="link-arrow" href="/shop">
              {t("confirmedCta")}
              <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
