"use client";

import { loadStripe, type Stripe, type StripeElements, type StripePaymentElement } from "@stripe/stripe-js";
import { Lock } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  completeCheckoutAction,
  startCardPaymentAction,
} from "@/app/[locale]/(store)/actions/checkout";
import { Link } from "@/i18n/navigation";

/**
 * Stripe Payment Element, mounted against a Medusa-created Payment Session.
 *
 * Stripe.js is used directly rather than a React wrapper: the element owns its
 * own iframe and state, so a plain DOM mount keeps the React tree out of the
 * payment lifecycle (and the component stays a thin, auditable boundary).
 *
 * The client secret comes from a Server Action; the amount, currency, and
 * capture behaviour are Medusa's. This component never sees a secret key and
 * never computes a total.
 */

export interface StripePaymentLabels {
  start: string;
  starting: string;
  pay: string;
  paying: string;
  error: string;
  secure: string;
  retry: string;
  recovery: string;
  recoveryCta: string;
}

export interface StripeBillingDefaults {
  name?: string;
  email?: string;
  phone?: string;
  address?: {
    country?: string;
    postal_code?: string;
    state?: string;
    city?: string;
    line1?: string;
    line2?: string;
  };
}

interface StripePaymentProps {
  locale: string;
  providerId: string;
  publishableKey: string;
  labels: StripePaymentLabels;
  /**
   * The address already captured by the checkout form. Seeded into the Payment
   * Element so card billing details match the Medusa order instead of falling
   * back to Stripe's IP geolocation (which defaults to the wrong country).
   */
  billing?: StripeBillingDefaults;
}

type Phase = "idle" | "starting" | "mounted" | "error" | "recovery";

const stripeCache = new Map<string, Promise<Stripe | null>>();

const stripeFor = (publishableKey: string) => {
  const cached = stripeCache.get(publishableKey);
  if (cached) return cached;

  const promise = loadStripe(publishableKey);
  stripeCache.set(publishableKey, promise);
  return promise;
};

export function StripePayment({
  locale,
  providerId,
  publishableKey,
  labels,
  billing,
}: StripePaymentProps) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const elementRef = useRef<HTMLDivElement | null>(null);
  const elementsRef = useRef<StripeElements | null>(null);
  const stripeRef = useRef<Stripe | null>(null);

  // The billing defaults arrive as a server-serialized prop; a stable string
  // keeps the mount effect from tearing down the element on unrelated renders.
  const billingKey = billing ? JSON.stringify(billing) : "";

  useEffect(() => {
    if (!clientSecret) return;

    let disposed = false;
    const container = elementRef.current;
    let elements: StripeElements | null = null;
    let element: StripePaymentElement | null = null;
    const billingDefaults: StripeBillingDefaults | null = billingKey
      ? (JSON.parse(billingKey) as StripeBillingDefaults)
      : null;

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
        // Link would collect an email/phone outside the order and start a
        // Stripe-hosted account; the storefront keeps one customer record.
        wallets: { link: "never" },
        ...(billingDefaults ? { defaultValues: { billingDetails: billingDefaults } } : {}),
      });
      element.mount(container);
      setPhase("mounted");

      // The start button that opened this form is gone the moment it mounts,
      // and the browser drops focus to <body> with it. A cross-origin frame
      // accepts focus only once its document has loaded, so this is attempted
      // now and again on the frame's own load event — the first call is a
      // no-op in Chromium and the second is what actually lands.
      element.focus();
      container
        .querySelector("iframe")
        ?.addEventListener(
          "load",
          () => {
            if (!disposed) element?.focus();
          },
          { once: true },
        );
    })();

    return () => {
      disposed = true;
      element?.destroy();
      elementsRef.current = null;
      stripeRef.current = null;
    };
  }, [clientSecret, locale, publishableKey, billingKey]);

  const start = async () => {
    setPhase("starting");
    setError(null);

    const result = await startCardPaymentAction(providerId, locale);

    if (result.status === "ready") {
      setClientSecret(result.clientSecret);
      // The element is created by the effect once the container exists.
      setPhase("starting");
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
        return_url: `${window.location.origin}/${locale}/checkout/return`,
      },
      // Cards without a challenge settle inline; 3DS redirects to the return
      // page, which completes the cart server-side.
      redirect: "if_required",
    });

    if (confirmError) {
      setError(confirmError.message ?? labels.error);
      setSubmitting(false);
      return;
    }

    const result = await completeCheckoutAction(locale);
    if (result.status === "error") {
      // Stripe confirmed the payment but Medusa did not close the order. Paying
      // again would risk a second charge, so this is a distinct state: point the
      // customer at the order history instead of re-enabling the pay button.
      setPhase("recovery");
      setSubmitting(false);
    }
  };

  const reset = () => {
    setClientSecret(null);
    setError(null);
    setPhase("idle");
  };

  if (phase === "recovery") {
    return (
      <div className="stripe-start">
        <p className="cart-notice" role="alert">
          {labels.recovery}
        </p>
        <Link className="btn btn--light btn--small" href="/account">
          {labels.recoveryCta}
        </Link>
      </div>
    );
  }

  if (phase === "error") {
    return (
      <div className="stripe-start">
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
      <div className="stripe-start">
        <p className="checkout-step__copy">{labels.secure}</p>
        <button
          className="btn btn--dark btn--small"
          type="button"
          onClick={start}
          disabled={phase === "starting"}
        >
          <Lock size={15} strokeWidth={1.8} aria-hidden="true" />
          {phase === "starting" ? labels.starting : labels.start}
        </button>
      </div>
    );
  }

  return (
    <form className="stripe-form" onSubmit={pay}>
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
      <p className="cart-totals__note">{labels.secure}</p>
    </form>
  );
}
