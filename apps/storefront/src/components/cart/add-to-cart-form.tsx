"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import {
  addToCartAction,
  type CartActionState,
} from "@/app/[locale]/(store)/actions/cart";
import { IDEMPOTENCY_FIELD } from "@/lib/security/policy";
import { useRequestKey } from "@/lib/security/use-request-key";

export interface AddToCartVariant {
  id: string;
  label: string;
  /** False when Medusa has no price for this variant in this region. */
  available?: boolean;
}

export interface AddToCartLabels {
  add: string;
  adding: string;
  variant: string;
  errors: Record<string, string>;
}

const INITIAL_STATE: CartActionState = { status: "idle" };

/**
 * The only interactive part of the product page. Everything else stays a Server
 * Component; this form needs `useActionState` so a rejected variant can explain
 * itself without a full navigation.
 */
export function AddToCartForm({
  locale,
  productHandle,
  variants,
  labels,
}: {
  locale: string;
  /** The product page's own slug, for the funnel's `add_to_cart` step. */
  productHandle: string;
  variants: AddToCartVariant[];
  labels: AddToCartLabels;
}) {
  const [state, formAction] = useActionState(addToCartAction, INITIAL_STATE);

  // One key per tab: a double submit or a retried action response carries the
  // same value, so the server can tell a replay from a new intent. Browser-only
  // on purpose — a prerendered key would be shared by every visitor.
  const requestKey = useRequestKey();

  const first = variants.find((variant) => variant.available !== false) ?? variants[0];
  if (!first) return null;

  const error =
    state.status === "error"
      ? (labels.errors[state.key] ?? labels.errors.errorGeneric ?? null)
      : null;

  return (
    <form action={formAction} className="add-to-cart">
      {variants.length > 1 ? (
        <label className="add-to-cart__field">
          <span className="spec__label">{labels.variant}</span>
          <select name="variantId" className="add-to-cart__select" defaultValue={first.id}>
            {variants.map((variant) => (
              <option
                key={variant.id}
                value={variant.id}
                disabled={variant.available === false}
              >
                {variant.label}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <input type="hidden" name="variantId" value={first.id} />
      )}

      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="productHandle" value={productHandle} />
      <input type="hidden" name="quantity" value="1" />
      {requestKey ? (
        <input type="hidden" name={IDEMPOTENCY_FIELD} value={requestKey} />
      ) : null}

      <SubmitButton label={labels.add} pendingLabel={labels.adding} />

      {error ? (
        <p className="add-to-cart__error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function SubmitButton({ label, pendingLabel }: { label: string; pendingLabel: string }) {
  const { pending } = useFormStatus();

  return (
    <button className="btn btn--dark" type="submit" disabled={pending}>
      {pending ? pendingLabel : label}
    </button>
  );
}
