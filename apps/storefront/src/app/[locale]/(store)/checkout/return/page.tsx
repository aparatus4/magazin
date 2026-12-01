import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { completeCheckout } from "@/lib/checkout/payment";
import { CheckoutError } from "@/lib/checkout/policy";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

/**
 * This route completes the cart and redirects on a payment return, so it reads
 * request-only state (the cart cookie) and has no static UI to prerender.
 */
export const instant = false;


/**
 * Stripe redirects here after a payment that needed a 3D Secure challenge or
 * another redirect-based method. The cart is completed server-side, so a
 * client-side "success" can never create an order on its own.
 */
export default async function CheckoutReturnPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;

  let failed = false;

  try {
    await completeCheckout();
  } catch (error) {
    if (error instanceof CheckoutError) {
      failed = true;
    } else {
      throw error;
    }
  }

  redirect(
    failed ? `/${locale}/checkout?checkout=payment_failed` : `/${locale}/checkout/confirmation`,
  );
}
