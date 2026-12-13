"use client";

import { useSyncExternalStore } from "react";
import { IDEMPOTENCY_KEY_SERVER, newIdempotencyKey } from "./policy";

/**
 * An idempotency key for one mounted add-to-cart form.
 *
 * Two properties matter and neither is free. It must not exist in server-rendered
 * HTML: a `useState(() => randomUUID())` initialiser also runs during SSR, which
 * baked one key into the prerendered page and handed the same value to every
 * visitor, so the second shopper's add looked like a replay of the first (this
 * was observed on the served HTML). And it must be stable for the life of one
 * form and fresh for the next: a double submit or a retried action response
 * carries the same key, while returning to the product page after an add starts
 * a new generation and can add again.
 *
 * `useSyncExternalStore` gives a null server snapshot (nothing rendered) and a
 * client value produced after hydration, with a re-render instead of a mismatch.
 * The store resets whenever the last subscriber unmounts.
 */

const listeners = new Set<() => void>();
let key: string | null = null;

function subscribe(listener: () => void): () => void {
  // First subscriber of a generation: start clean.
  if (listeners.size === 0) key = null;
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) key = null;
  };
}

function getClientKey(): string | null {
  if (key === null) key = newIdempotencyKey();
  return key;
}

export function useRequestKey(): string | null {
  return useSyncExternalStore(subscribe, getClientKey, () => IDEMPOTENCY_KEY_SERVER);
}
