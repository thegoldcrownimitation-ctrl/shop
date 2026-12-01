/**
 * Recently viewed products hook
 * Persists the last N product IDs viewed in localStorage.
 *
 * Same shape as the wishlist store: one module-level list read through useSyncExternalStore,
 * an empty server snapshot (no hydration mismatch), cross-tab sync via the "storage" event,
 * and a module-level `track` that is referentially stable (the product page lists it as an
 * effect dependency).
 */

import { useSyncExternalStore } from "react";
import type { Product } from "@/data/store";

const RECENT_KEY = "gc_recently_viewed";
const MAX_RECENT = 8;
const EMPTY: readonly string[] = [];

/** Stored JSON is untrusted: keep only unique strings, newest first, capped at MAX_RECENT. */
function parseIds(raw: string | null): readonly string[] {
  if (!raw) return EMPTY;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return EMPTY;
    const strings = parsed.filter((x): x is string => typeof x === "string" && x !== "");
    return [...new Set(strings)].slice(0, MAX_RECENT);
  } catch {
    return EMPTY;
  }
}

function readStorage(): readonly string[] {
  try {
    return parseIds(window.localStorage.getItem(RECENT_KEY));
  } catch {
    return EMPTY; // storage blocked (private mode, sandboxed iframe)
  }
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

// ─── Store (browser-only state; the server renders from getServerSnapshot) ──────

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

function syncFromStorage(): void {
  const next = readStorage();
  loaded = true;
  if (sameIds(next, ids)) return;
  ids = next;
  emit();
}

function onStorage(event: StorageEvent): void {
  // key === null means another tab called localStorage.clear().
  if (event.key === null || event.key === RECENT_KEY) syncFromStorage();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener("storage", onStorage);
    // Another tab may have viewed products while nothing here was listening.
    syncFromStorage();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

function track(product: Pick<Product, "id">): void {
  const current = getSnapshot();
  const next = [product.id, ...current.filter((id) => id !== product.id)].slice(0, MAX_RECENT);
  // Re-viewing the newest product changes nothing: skip the write and the re-render.
  if (sameIds(next, current)) return;
  ids = next;
  loaded = true;
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Storage full or blocked: the list still works for this page view.
  }
  emit();
}

export function useRecentlyViewed() {
  const recentIds = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return { recentIds, track };
}
