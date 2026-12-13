"use client";

import {
  loadStripe,
  type Stripe,
  type StripeElements,
  type StripePaymentElement,
} from "@stripe/stripe-js";
import { Lock } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { startCommissionCheckoutAction } from "@/app/[locale]/(store)/actions/commissions";

/**
 * The deposit (and later the balance), paid against a Medusa Payment Session.
 *
 * The server creates the cart, the Payment Collection and the PaymentIntent and
 * returns only the client secret; this component never sees an amount it could
 * change. Stripe.js is used directly rather than a React wrapper, as in the
 * checkout step, so the element owns its own iframe.
 */

export interface CommissionCheckoutLabels {
  start: string;
  starting: string;
  pay: string;
  paying: string;
  secure: string;
  error: string;
  retry: string;
}

export interface CommissionCheckoutProps {
  commissionId: string;
  purpose: "deposit" | "balance";
  amountLabel: string;
  locale: string;
  publishableKey: string;
  labels: CommissionCheckoutLabels;
}

type Phase = "idle" | "starting" | "mounted" | "error";

const stripeCache = new Map<string, Promise<Stripe | null>>();

const stripeFor = (publishableKey: string) => {
  const cached = stripeCache.get(publishableKey);
  if (cached) return cached;

  const promise = loadStripe(publishableKey);
  stripeCache.set(publishableKey, promise);
  return promise;
};

export function CommissionCheckout({
  commissionId,
  purpose,
  amountLabel,
  locale,
  publishableKey,
  labels,
}: CommissionCheckoutProps) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("idle");
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const elementRef = useRef<HTMLDivElement | null>(null);
  const elementsRef = useRef<StripeElements | null>(null);
  const stripeRef = useRef<Stripe | null>(null);

  useEffect(() => {
    if (!clientSecret) return;

    let disposed = false;
    const container = elementRef.current;
    let elements: StripeElements | null = null;
    let element: StripePaymentElement | null = null;

    void (async () => {
      const stripe = await stripeFor(publishableKey);
      if (disposed || !stripe || !container) return;

      stripeRef.current = stripe;
      elements = stripe.elements({
        clientSecret,
        locale: locale === "ro" ? "ro" : "en",
        appearance: {
          theme: "stripe",
          variables: { borderRadius: "8px", colorPrimary: "#161613" },
        },
      });
      elementsRef.current = elements;

      element = elements.create("payment", {
        layout: "tabs",
        wallets: { link: "never" },
      });
      element.mount(container);
      setPhase("mounted");
    })();

    return () => {
      disposed = true;
      element?.destroy();
      elementsRef.current = null;
      stripeRef.current = null;
    };
  }, [clientSecret, locale, publishableKey]);

  const start = async () => {
    setPhase("starting");
    setError(null);

    const result = await startCommissionCheckoutAction(commissionId, purpose);

    if (result.status === "ready" && result.checkout.client_secret) {
      setClientSecret(result.checkout.client_secret);
      return;
    }

    setPhase("error");
    setError(labels.error);
  };

  const pay = async (event: FormEvent) => {
    event.preventDefault();

    const stripe = stripeRef.current;
    const elements = elementsRef.current;
    if (!stripe || !elements) return;

    setSubmitting(true);
    setError(null);

    const { error: confirmError } = await stripe.confirmPayment({
      elements,
      confirmParams: {
        return_url: `${window.location.origin}/${locale}/account/commissions/${commissionId}?payment=processing`,
      },
      redirect: "if_required",
    });

    if (confirmError) {
      setError(confirmError.message ?? labels.error);
      setSubmitting(false);
      return;
    }

    // The capture is the backend's: Stripe's webhook and Medusa's reconciler
    // record it. The page only reports that it is being confirmed.
    router.push(`/${locale}/account/commissions/${commissionId}?payment=processing`);
    router.refresh();
  };

  const reset = () => {
    setClientSecret(null);
    setError(null);
    setPhase("idle");
  };

  if (phase === "error") {
    return (
      <div className="commission-checkout">
        <p className="cart-notice" role="alert">
          {error ?? labels.error}
        </p>
        <button className="btn btn--dark btn--small" type="button" onClick={reset}>
          <Lock size={15} strokeWidth={1.8} aria-hidden="true" />
          {labels.retry}
        </button>
      </div>
    );
  }

  if (!clientSecret) {
    return (
      <div className="commission-checkout">
        <p className="commission-checkout__amount">{amountLabel}</p>
        <button
          className="btn btn--dark btn--small"
          type="button"
          onClick={start}
          disabled={phase === "starting"}
        >
          <Lock size={15} strokeWidth={1.8} aria-hidden="true" />
          {phase === "starting" ? labels.starting : labels.start}
        </button>
        <p className="commission-checkout__note">{labels.secure}</p>
      </div>
    );
  }

  return (
    <form className="commission-checkout" onSubmit={pay}>
      <p className="commission-checkout__amount">{amountLabel}</p>
      <div className="stripe-element" ref={elementRef} />
      {error ? (
        <p className="add-to-cart__error" role="alert">
          {error}
        </p>
      ) : null}
      <button
        className="btn btn--dark btn--small"
        type="submit"
        disabled={phase !== "mounted" || submitting}
      >
        {submitting ? labels.paying : labels.pay}
      </button>
      <p className="commission-checkout__note">{labels.secure}</p>
    </form>
  );
}
