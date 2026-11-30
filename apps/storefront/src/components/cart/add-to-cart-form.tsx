"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import {
  addToCartAction,
  type CartActionState,
} from "@/app/[locale]/(store)/actions/cart";

export interface AddToCartVariant {
  id: string;
  label: string;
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
  variants,
  labels,
}: {
  locale: string;
  variants: AddToCartVariant[];
  labels: AddToCartLabels;
}) {
  const [state, formAction] = useActionState(addToCartAction, INITIAL_STATE);

  const first = variants[0];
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
              <option key={variant.id} value={variant.id}>
                {variant.label}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <input type="hidden" name="variantId" value={first.id} />
      )}

      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="quantity" value="1" />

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
