"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import {
  registerAction,
  signInAction,
  type AccountActionState,
} from "@/app/[locale]/(store)/actions/account";

export interface AuthFormLabels {
  email: string;
  password: string;
  confirmPassword: string;
  firstName: string;
  lastName: string;
  submit: string;
  pending: string;
  passwordHint: string;
  errors: Record<string, string>;
}

const INITIAL_STATE: AccountActionState = { status: "idle" };

/**
 * The form is the only interactive part of the account pages; the surrounding
 * page stays a Server Component. `useActionState` keeps a rejected sign-in on
 * the page with a message instead of a full navigation.
 */
export function AuthForm({
  mode,
  locale,
  labels,
  next,
}: {
  mode: "signIn" | "register";
  locale: string;
  labels: AuthFormLabels;
  /** Same-origin path to land on after signing in (validated server-side). */
  next?: string;
}) {
  const [state, formAction] = useActionState(
    mode === "signIn" ? signInAction : registerAction,
    INITIAL_STATE,
  );

  const error =
    state.status === "error"
      ? (labels.errors[state.key] ?? labels.errors.errorGeneric ?? null)
      : null;

  return (
    <form action={formAction} className="checkout-form account-form">
      <input type="hidden" name="locale" value={locale} />
      {next && mode === "signIn" ? (
        <input type="hidden" name="next" value={next} />
      ) : null}

      {mode === "register" ? (
        <>
          <div className="checkout-field">
            <label htmlFor="account-first-name">{labels.firstName}</label>
            <input
              id="account-first-name"
              name="firstName"
              type="text"
              autoComplete="given-name"
              maxLength={80}
            />
          </div>
          <div className="checkout-field">
            <label htmlFor="account-last-name">{labels.lastName}</label>
            <input
              id="account-last-name"
              name="lastName"
              type="text"
              autoComplete="family-name"
              maxLength={80}
            />
          </div>
        </>
      ) : null}

      <div className="checkout-field checkout-field--wide">
        <label htmlFor="account-email">{labels.email}</label>
        <input
          id="account-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          maxLength={254}
        />
      </div>

      <div className="checkout-field checkout-field--wide">
        <label htmlFor="account-password">{labels.password}</label>
        <input
          id="account-password"
          name="password"
          type="password"
          autoComplete={mode === "register" ? "new-password" : "current-password"}
          required
          minLength={mode === "register" ? 8 : undefined}
          maxLength={128}
          aria-describedby={mode === "register" ? "account-password-hint" : undefined}
        />
        {mode === "register" ? (
          <p id="account-password-hint" className="checkout-field__static">
            {labels.passwordHint}
          </p>
        ) : null}
      </div>

      {mode === "register" ? (
        <div className="checkout-field checkout-field--wide">
          <label htmlFor="account-password-confirm">{labels.confirmPassword}</label>
          <input
            id="account-password-confirm"
            name="confirmPassword"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            maxLength={128}
          />
        </div>
      ) : null}

      <div className="checkout-field checkout-field--wide">
        <SubmitButton label={labels.submit} pendingLabel={labels.pending} />
      </div>

      {error ? (
        <p className="add-to-cart__error checkout-field--wide" role="alert">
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
