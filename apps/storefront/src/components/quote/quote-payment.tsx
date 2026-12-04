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
import {
  completeQuotePaymentAction,
  startQuotePaymentAction,
} from "@/app/[locale]/(store)/actions/quotes";

/**
 * The accepted quote, paid.
 *
 * Two halves that must not be confused: Stripe confirming the card, and Medusa
 * completing the cart into an order. The first happens in this component; the
 * second is a Server Action, because a browser cannot declare an order paid. A
 * confirmed payment whose completion fails keeps the payment form disabled and
 * says so — re-enabling the button would offer a second charge.
 *
 * Stripe.js is used directly rather than a React wrapper, exactly as the shop
 * checkout and the commission step do: the element owns its own iframe, and the
 * client secret is the only payment value that ever reaches this component.
 */

export interface QuotePaymentLabels {
  formTitle: string;
  formIntro: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  address1: string;
  address2: string;
  city: string;
  province: string;
  postalCode: string;
  optional: string;
  deliveryNote: string;
  start: string;
  starting: string;
  pay: string;
  paying: string;
  secure: string;
  retry: string;
  completing: string;
  completeFailed: string;
  errorAddress: string;
  errorSession: string;
  errorThrottled: string;
  errorPaymentUnavailable: string;
  errorGeneric: string;
  unavailable: string;
}

export interface QuotePaymentDefaults {
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
}

export interface QuotePaymentProps {
  quoteId: string;
  locale: string;
  publishableKey: string | null;
  labels: QuotePaymentLabels;
  defaults: QuotePaymentDefaults;
}

type Phase = "form" | "starting" | "mounted" | "paying" | "completing" | "completeFailed";

const stripeCache = new Map<string, Promise<Stripe | null>>();

const stripeFor = (publishableKey: string) => {
  const cached = stripeCache.get(publishableKey);
  if (cached) return cached;

  const promise = loadStripe(publishableKey);
  stripeCache.set(publishableKey, promise);
  return promise;
};

/** The cart's own total, which the server computed; this only renders it. */
const formatAmount = (amount: number, currency: string, locale: string) =>
  new Intl.NumberFormat(locale === "ro" ? "ro-RO" : "en-RO", {
    style: "currency",
    currency: currency.toUpperCase(),
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount);

const FIELDS = [
  { name: "firstName", label: "firstName", autoComplete: "given-name", wide: false },
  { name: "lastName", label: "lastName", autoComplete: "family-name", wide: false },
  { name: "email", label: "email", autoComplete: "email", wide: false },
  { name: "phone", label: "phone", autoComplete: "tel", wide: false },
  { name: "address1", label: "address1", autoComplete: "address-line1", wide: true },
  { name: "address2", label: "address2", autoComplete: "address-line2", wide: true },
  { name: "city", label: "city", autoComplete: "address-level2", wide: false },
  { name: "province", label: "province", autoComplete: "address-level1", wide: false },
  { name: "postalCode", label: "postalCode", autoComplete: "postal-code", wide: false },
] as const;

type FieldName = (typeof FIELDS)[number]["name"];

export function QuotePayment({
  quoteId,
  locale,
  publishableKey,
  labels,
  defaults,
}: QuotePaymentProps) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("form");
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [amountLabel, setAmountLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<FieldName, string>>({
    firstName: defaults.firstName ?? "",
    lastName: defaults.lastName ?? "",
    email: defaults.email ?? "",
    phone: defaults.phone ?? "",
    address1: "",
    address2: "",
    city: "",
    province: "",
    postalCode: "",
  });

  const elementRef = useRef<HTMLDivElement | null>(null);
  const elementsRef = useRef<StripeElements | null>(null);
  const stripeRef = useRef<Stripe | null>(null);
  const billingName = [fields.firstName, fields.lastName].filter(Boolean).join(" ");
  const billingEmail = fields.email;

  useEffect(() => {
    if (!clientSecret) return;

    let disposed = false;
    const container = elementRef.current;
    let elements: StripeElements | null = null;
    let element: StripePaymentElement | null = null;

    void (async () => {
      const stripe = await stripeFor(publishableKey ?? "");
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
        // The delivery address is collected above; Stripe still needs card
        // billing details, so it asks for those and nothing else.
        defaultValues: {
          billingDetails: {
            name: billingName || undefined,
            email: billingEmail || undefined,
          },
        },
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
    // The element is mounted once per client secret; the address fields are
    // frozen while it is mounted, so they cannot change under the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientSecret, locale, publishableKey]);

  const labelFor = (key: string): string => {
    const table: Record<string, string> = {
      errorThrottled: labels.errorThrottled,
      errorRateLimited: labels.errorThrottled,
      errorSessionExpired: labels.errorSession,
      errorAddress: labels.errorAddress,
      errorPaymentUnavailable: labels.errorPaymentUnavailable,
      errorNotFound: labels.errorGeneric,
      PRICE_DRIFT: labels.errorGeneric,
    };
    return table[key] ?? labels.errorGeneric;
  };

  const update = (name: FieldName) => (event: { target: { value: string } }) => {
    setFields((current) => ({ ...current, [name]: event.target.value }));
  };

  const start = async (event: FormEvent) => {
    event.preventDefault();
    setPhase("starting");
    setError(null);

    if (!publishableKey) {
      setPhase("form");
      setError(labels.unavailable);
      return;
    }

    const result = await startQuotePaymentAction({ quoteId, locale, ...fields });

    if (result.status === "ready") {
      setAmountLabel(formatAmount(result.amount, result.currency, locale));
      setClientSecret(result.clientSecret);
      return;
    }

    setPhase("form");
    setError(labelFor(result.key));
  };

  const pay = async (event: FormEvent) => {
    event.preventDefault();

    const stripe = stripeRef.current;
    const elements = elementsRef.current;
    if (!stripe || !elements) return;

    setPhase("paying");
    setError(null);

    const { error: confirmError } = await stripe.confirmPayment({
      elements,
      confirmParams: {
        return_url: `${window.location.origin}/${locale}/account/quotes/${quoteId}?payment=processing`,
      },
      redirect: "if_required",
    });

    if (confirmError) {
      setError(confirmError.message ?? labels.pay);
      setPhase("mounted");
      return;
    }

    setPhase("completing");

    const completion = await completeQuotePaymentAction(quoteId, locale);

    // Success redirects on the server and never returns; anything that does
    // return is a refusal, and the button is not re-enabled because the card
    // may already have been charged.
    if (completion.status === "error") {
      setPhase("completeFailed");
      setError(labelFor(completion.key));
      return;
    }

    router.refresh();
  };

  if (phase === "completeFailed") {
    return (
      <div className="quote-payment">
        <p className="cart-notice" role="alert">
          {error ?? labels.completeFailed}
        </p>
        <p className="quote-payment__note">{labels.completeFailed}</p>
      </div>
    );
  }

  if (clientSecret) {
    return (
      <form className="quote-payment" onSubmit={pay}>
        {amountLabel ? <p className="quote-payment__amount">{amountLabel}</p> : null}
        <div className="stripe-element" ref={elementRef} />
        {error ? (
          <p className="add-to-cart__error" role="alert">
            {error}
          </p>
        ) : null}
        <button
          className="btn btn--dark btn--small"
          type="submit"
          disabled={phase !== "mounted"}
        >
          <Lock size={15} strokeWidth={1.8} aria-hidden="true" />
          {phase === "completing"
            ? labels.completing
            : phase === "paying"
              ? labels.paying
              : labels.pay}
        </button>
        <p className="quote-payment__note">{labels.secure}</p>
      </form>
    );
  }

  return (
    <form className="quote-payment" onSubmit={start}>
      <p className="quote-payment__title">{labels.formTitle}</p>
      <p className="quote-payment__note">{labels.formIntro}</p>

      <div className="checkout-form quote-payment__form">
        {FIELDS.map((field) => {
          const id = `quote-${field.name}`;
          const optional = field.name === "address2" || field.name === "province";
          const type =
            field.name === "email" ? "email" : field.name === "phone" ? "tel" : "text";

          return (
            <div
              key={field.name}
              className={`checkout-field${field.wide ? " checkout-field--wide" : ""}`}
            >
              <label htmlFor={id}>
                {labels[field.label]}
                {optional ? <small className="field__hint"> · {labels.optional}</small> : null}
              </label>
              <input
                id={id}
                name={field.name}
                type={type}
                autoComplete={field.autoComplete}
                inputMode={
                  field.name === "postalCode"
                    ? "numeric"
                    : field.name === "phone"
                      ? "tel"
                      : undefined
                }
                required={!optional}
                disabled={phase === "starting"}
                value={fields[field.name]}
                onChange={update(field.name)}
              />
            </div>
          );
        })}
      </div>

      {error ? (
        <p className="add-to-cart__error" role="alert">
          {error}
        </p>
      ) : null}

      <p className="quote-payment__note">{labels.deliveryNote}</p>

      <button
        className="btn btn--dark btn--small"
        type="submit"
        disabled={phase === "starting"}
      >
        <Lock size={15} strokeWidth={1.8} aria-hidden="true" />
        {phase === "starting" ? labels.starting : labels.start}
      </button>
      <p className="quote-payment__note">{labels.secure}</p>
    </form>
  );
}
