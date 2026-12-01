/**
 * Wishlist hook — favourite product IDs persisted in localStorage.
 *
 * Every caller (header badge, each product card, the product page and /wishlist) reads one
 * module-level store through useSyncExternalStore, so:
 *  - all of them see the same list, and hearting one card can no longer overwrite another;
 *  - the server snapshot is always empty, so the server HTML and the hydrating client render
 *    agree; React re-renders with the saved list straight after hydration;
 *  - other open tabs stay in sync through the window "storage" event.
 */

import { useCallback, useSyncExternalStore } from "react";
import type { Product } from "@/data/store";

const WISHLIST_KEY = "gc_wishlist";
const EMPTY: readonly string[] = [];

/** Stored JSON is untrusted (old builds, extensions, manual edits): keep only unique strings. */
function parseIds(raw: string | null): readonly string[] {
  if (!raw) return EMPTY;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return EMPTY;
    return [...new Set(parsed.filter((x): x is string => typeof x === "string" && x !== ""))];
  } catch {
    return EMPTY;
  }
}

function readStorage(): readonly string[] {
  try {
    return parseIds(window.localStorage.getItem(WISHLIST_KEY));
  } catch {
    return EMPTY; // storage blocked (private mode, sandboxed iframe)
  }
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

// ─── Store ──────────────────────────────────────────────────────────────────────
// Module state is only ever read or written in the browser: the server renders from
// getServerSnapshot and never calls the mutators.

let ids: readonly string[] = EMPTY;
let loaded = false;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function getSnapshot(): readonly string[] {
  if (!loaded) {
    ids = readStorage();
    loaded = true;
  }
  return ids;
}

function getServerSnapshot(): readonly string[] {
  return EMPTY;
}

/** Adopt the stored list (after another tab changed it) without writing it back. */
function syncFromStorage(): void {
  const next = readStorage();
  loaded = true;
  if (sameIds(next, ids)) return;
  ids = next;
  emit();
}

function commit(next: readonly string[]): void {
  ids = next;
  loaded = true;
  try {
    window.localStorage.setItem(WISHLIST_KEY, JSON.stringify(next));
  } catch {
    // Storage full or blocked: the list still works for this page view.
  }
  emit();
}

function onStorage(event: StorageEvent): void {
  // key === null means another tab called localStorage.clear().
  if (event.key === null || event.key === WISHLIST_KEY) syncFromStorage();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener("storage", onStorage);
    // Another tab may have changed the list while nothing here was listening.
    syncFromStorage();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

// Mutators live at module level, so they are referentially stable for every caller.

function toggle(product: Pick<Product, "id">): void {
  const current = getSnapshot();
  commit(
    current.includes(product.id)
      ? current.filter((id) => id !== product.id)
      : [...current, product.id],
  );
}

/** Drop the given IDs (for example saved products that are no longer published). */
function remove(idsToRemove: readonly string[]): void {
  const current = getSnapshot();
  const next = current.filter((id) => !idsToRemove.includes(id));
  if (next.length !== current.length) commit(next);
}

function clearWishlist(): void {
  if (getSnapshot().length > 0) commit(EMPTY);
}

// "Has this component hydrated yet?" without an effect: false on the server and during
// hydration, true for every later render.
const noopSubscribe = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

export function useWishlist() {
  const wishlistIds = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const hydrated = useSyncExternalStore(noopSubscribe, clientSnapshot, serverSnapshot);

  // Reads the rendered snapshot (not live module state) so the hydration render matches the
  // server HTML.
  const isWishlisted = useCallback(
    (productId: string) => wishlistIds.includes(productId),
    [wishlistIds],
  );

  return {
    wishlistIds,
    toggle,
    isWishlisted,
    remove,
    clearWishlist,
    count: wishlistIds.length,
    /** False until the saved list has been read in the browser (always false during SSR). */
    hydrated,
  };
}
