/**
 * Lightweight Shopify Storefront analytics (page views, product views, add-to-bag).
 *
 * Uses Shopify's public Monorail edge endpoint via `navigator.sendBeacon` (or non-blocking
 * `fetch` with `keepalive`), strictly best-effort so analytics never block navigation or throw.
 */

import { isShopifyConfigured, STORE_DOMAIN_EXPORT } from "@/lib/shopify";

const MONORAIL_ENDPOINT = "https://monorail-edge.shopifysvc.com/v1/produce";
const UNIQUE_TOKEN_KEY = "_shopify_y";
const SESSION_TOKEN_KEY = "_shopify_s";

function randomToken(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function getOrCreateToken(storage: "localStorage" | "sessionStorage", key: string): string {
  try {
    const store = window[storage];
    const existing = store.getItem(key);
    if (existing) return existing;
    const created = randomToken();
    store.setItem(key, created);
    return created;
  } catch {
    return randomToken();
  }
}

function produceEvent(schemaId: string, payload: Record<string, unknown>): void {
  if (!isShopifyConfigured || typeof window === "undefined") return;
  const body = JSON.stringify({
    schema_id: schemaId,
    payload: {
      ...payload,
      shop_domain: STORE_DOMAIN_EXPORT,
      unique_token: getOrCreateToken("localStorage", UNIQUE_TOKEN_KEY),
      visit_token: getOrCreateToken("sessionStorage", SESSION_TOKEN_KEY),
      page_url: window.location.href,
      path: window.location.pathname,
      referrer: document.referrer || undefined,
    },
    metadata: {
      event_created_at_ms: Date.now(),
    },
  });

  try {
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      const sent = navigator.sendBeacon(
        MONORAIL_ENDPOINT,
        new Blob([body], { type: "text/plain;charset=UTF-8" }),
      );
      if (sent) return;
    }
    if (typeof fetch === "function" && import.meta.env.MODE !== "test") {
      void fetch(MONORAIL_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
        body,
        keepalive: true,
      }).catch(() => {});
    }
  } catch {
    // Analytics must never interrupt the storefront.
  }
}

export function trackPageView(path?: string): void {
  produceEvent("trekkie_storefront_page_view/1.4", {
    page_type: path === "/" ? "home" : "page",
    ...(path ? { path } : {}),
  });
}

export function trackProductView(product: {
  shopifyId?: string;
  id: string;
  name: string;
  price: number;
  currencyCode?: string;
}): void {
  produceEvent("trekkie_storefront_product_view/1.4", {
    product_id: product.shopifyId ?? product.id,
    product_name: product.name,
    price: product.price,
    currency: product.currencyCode ?? "INR",
  });
}

export function trackAddToCart(params: {
  cartId?: string | null;
  merchandiseId: string;
  quantity: number;
}): void {
  produceEvent("trekkie_storefront_add_to_cart/1.4", {
    cart_id: params.cartId ?? undefined,
    variant_id: params.merchandiseId,
    quantity: params.quantity,
  });
}
