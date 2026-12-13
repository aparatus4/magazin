"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Cloudflare Turnstile, rendered only when a site key is configured.
 *
 * The widget answers a hidden `turnstileToken` field, so the form posts the
 * token exactly like any other input and the Server Action forwards it to the
 * Medusa route, which verifies it server-side for accounts younger than 24 hours
 * (§8.7.3 I). Without a site key nothing renders and no token is sent — the same
 * "the form does not pretend" rule the newsletter band follows. The Medusa side
 * is what decides whether a challenge was required; a browser that ships no
 * widget simply fails that check for a new account.
 */

declare global {
  interface Window {
    turnstile?: {
      render(
        container: HTMLElement,
        options: {
          sitekey: string;
          callback: (token: string) => void;
          "expired-callback"?: () => void;
          "error-callback"?: () => void;
          theme?: "auto" | "light" | "dark";
        },
      ): string;
      remove(widgetId: string): void;
    };
  }
}

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const READY_POLL_MS = 250;
const READY_TIMEOUT_MS = 15_000;

export function TurnstileField({
  siteKey,
  label,
}: {
  siteKey: string;
  label: string;
}) {
  const container = useRef<HTMLDivElement | null>(null);
  const [token, setToken] = useState("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!siteKey) return;

    let cancelled = false;
    let widgetId: string | null = null;
    let elapsed = 0;

    // The script is shared by every mount; only add it once. `window.turnstile`
    // appears when it finishes loading, which is why readiness is polled rather
    // than trusted to a single `load` listener (a second mount would never see
    // that event).
    if (!document.querySelector("script[data-forma-turnstile]")) {
      const script = document.createElement("script");
      script.src = SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      script.dataset.formaTurnstile = "1";
      document.head.appendChild(script);
    }

    const render = () => {
      if (cancelled || widgetId || !container.current || !window.turnstile) return false;
      widgetId = window.turnstile.render(container.current, {
        sitekey: siteKey,
        callback: (value) => {
          setToken(value);
          setFailed(false);
        },
        "expired-callback": () => setToken(""),
        "error-callback": () => {
          setToken("");
          setFailed(true);
        },
      });
      return true;
    };

    if (!render()) {
      const timer = setInterval(() => {
        elapsed += READY_POLL_MS;
        if (render() || elapsed >= READY_TIMEOUT_MS) {
          clearInterval(timer);
          // A challenge that never rendered is a failed challenge, not an
          // absent one: tell the visitor instead of silently posting no token.
          if (elapsed >= READY_TIMEOUT_MS) setFailed(true);
        }
      }, READY_POLL_MS);

      return () => {
        cancelled = true;
        clearInterval(timer);
        if (widgetId && window.turnstile) window.turnstile.remove(widgetId);
      };
    }

    return () => {
      cancelled = true;
      if (widgetId && window.turnstile) window.turnstile.remove(widgetId);
    };
  }, [siteKey]);

  if (!siteKey) return null;

  return (
    <div className="commission-form__turnstile">
      <input type="hidden" name="turnstileToken" value={token} />
      <div ref={container} data-testid="turnstile-widget" />
      {failed ? (
        <p className="commission-form__error" role="alert">
          {label}
        </p>
      ) : null}
    </div>
  );
}
