/**
 * Commerce adapter
 *
 * Real Shopify Storefront API integration.
 * Fetches real products, live collections, predictive search and product details.
 * Zero static dummy products are returned to customers.
 */

import { categories, type Product, type ShopifyCollection } from "@/data/store";
import {
  fetchAllShopifyProducts,
  fetchFeaturedShopifyProducts,
  fetchProductsByIds,
  fetchProductByHandle,
  fetchCollectionProducts,
  fetchCollections,
  searchShopifyProducts,
  fetchProductRecommendations,
  fetchUrlRedirect,
  fetchShopPolicies,
  type ShopPolicies,
} from "@/services/shopify-products";
import { isShopifyConfigured } from "@/lib/shopify";

/** Demo-mode cart line (used only by the demo cart provider when Shopify is not configured). */
export interface CartItem {
  productId: string;
  variant: string;
  quantity: number;
}

export interface CommerceAdapter {
  /** Every product. Rejects when the Storefront API fails so the UI can offer a retry. */
  listProducts(): Promise<Product[]>;
  /** Bounded list of newest products (for homepage) without downloading the full catalogue. */
  listFeaturedProducts(limit?: number): Promise<Product[]>;
  /** Specific products by ID / GID (for wishlist, recently viewed). */
  getProductsByIds(ids: string[]): Promise<Product[]>;
  /**
   * One product by handle. Resolves `null` only when the store has no such product;
   * rejects on network/API errors so the UI can tell "not found" from "couldn't load".
   */
  getProduct(slug: string): Promise<Product | null>;
  /**
   * Synchronous look-up of a product this session already loaded (catalogue, collection,
   * search or recommendations) within the cache window, so the product page can render
   * at once instead of showing a spinner. Always `null` on the server.
   */
  peekProduct(slug: string): Product | null;
  getCollectionProducts(
    handle: string,
  ): Promise<{ products: Product[]; title: string; description: string } | null>;
  /** Predictive search. Rejects on network/API errors instead of reporting "no results". */
  searchProducts(query: string): Promise<Product[]>;
  /** Best-effort: failures resolve to []. */
  getProductRecommendations(shopifyId: string): Promise<Product[]>;
  /** Live collections (for imagery/titles). Resolves to [] when unavailable. */
  listCollections(): Promise<ShopifyCollection[]>;
  /** Best-effort Shopify URL redirect lookup (for renamed products/collections). */
  getUrlRedirect(path: string): Promise<string | null>;
  /** Store policies published in Shopify Admin. Resolves null when unavailable. */
  getPolicies(): Promise<ShopPolicies | null>;
}

// Aliases mapping old or plural handles to live Shopify collection handles
const ALIASES: Record<string, string> = {
  "necklace-sets": "necklaces",
  "bangles-bracelets": "bracelets",
  rings: "ring",
};

// ─── Products already loaded this session ─────────────────────────────────────
// Every listing query uses the same ProductCoreFields fragment as productByHandle, so a
// product seen on /shop, a collection, search or recommendations is already complete.
// Reusing it (for the same window the Storefront cache uses) saves a round-trip and the
// full-page spinner when a shopper taps a card. Browser only: server module state is
// shared between requests and would also cause hydration mismatches.

const SEEN_TTL_MS = 60_000;
const seen = new Map<string, { at: number; product: Product }>();

function remember<T extends Product[]>(products: T): T {
  if (typeof window === "undefined") return products;
  const at = Date.now();
  for (const product of products) {
    // The Storefront cache hands back the same objects until it refetches; keep the first
    // timestamp so a re-read of cached data doesn't extend how long it is trusted.
    if (seen.get(product.slug)?.product === product) continue;
    seen.set(product.slug, { at, product });
  }
  return products;
}

function recall(slug: string): Product | null {
  if (typeof window === "undefined") return null;
  const hit = seen.get(slug);
  if (!hit) return null;
  if (Date.now() - hit.at >= SEEN_TTL_MS) {
    seen.delete(slug);
    return null;
  }
  return hit.product;
}

/** Test/maintenance hook: forget products remembered from earlier listings. */
export function clearCommerceCache(): void {
  seen.clear();
}

export const commerce: CommerceAdapter = {
  async listProducts(): Promise<Product[]> {
    if (!isShopifyConfigured) {
      return [];
    }

    // Let failures propagate so the UI can show its error state instead of a misleading
    // "no products found" when the Storefront API is down or misconfigured.
    return remember(await fetchAllShopifyProducts());
  },

  async listFeaturedProducts(limit = 8): Promise<Product[]> {
    if (!isShopifyConfigured) return [];
    return remember(await fetchFeaturedShopifyProducts(limit));
  },

  async getProductsByIds(ids: string[]): Promise<Product[]> {
    if (!isShopifyConfigured || ids.length === 0) return [];
    return remember(await fetchProductsByIds(ids));
  },

  async getProduct(slug: string): Promise<Product | null> {
    if (!isShopifyConfigured) return null;
    const known = recall(slug);
    if (known) return known;
    // null = Shopify has no product with this handle. Errors (network, timeout, 5xx,
    // GraphQL) propagate so the product page can offer a retry instead of "not found".
    const product = await fetchProductByHandle(slug);
    if (product) remember([product]);
    return product;
  },

  peekProduct(slug: string): Product | null {
    if (!isShopifyConfigured) return null;
    return recall(slug);
  },

  async getCollectionProducts(
    handle: string,
  ): Promise<{ products: Product[]; title: string; description: string } | null> {
    const realHandle = ALIASES[handle] ?? handle;
    if (!isShopifyConfigured) {
      return {
        products: [],
        title: handle,
        description: "",
      };
    }

    // 1. Try to fetch directly from Shopify collection. A real (even empty) collection
    //    returns immediately; only null ("no such handle") or a collection API failure
    //    considers the local fallback.
    let collectionError: unknown = null;
    try {
      const col = await fetchCollectionProducts(realHandle);
      if (col) {
        remember(col.products);
        return col;
      }
      // Shopify confirmed there is no collection with this handle. Only synthetic
      // storefront handles (new-arrivals or configured category slugs) fall back.
      const isKnownCategory =
        realHandle === "new-arrivals" ||
        categories.some((c) => c.slug === realHandle || c.slug === handle);
      if (!isKnownCategory) {
        return null;
      }
    } catch (err) {
      collectionError = err;
      console.warn(`[commerce] Fetching collection '${realHandle}' failed:`, err);
    }

    // 2. Fallback: fetch all products and filter by collection membership or category.
    //    If this also fails, let the error propagate so the UI offers Retry.
    try {
      const all = remember(await fetchAllShopifyProducts());
      const matched = all.filter((p) => {
        if (realHandle === "new-arrivals") return true;

        const colls = p.collections ?? [];
        return (
          colls.includes(realHandle) ||
          colls.includes(handle) ||
          p.category === realHandle ||
          p.category === handle
        );
      });

      const titleMap: Record<string, string> = {
        necklaces: "Necklaces",
        earrings: "Earrings",
        bracelets: "Bracelets",
        bangles: "Bangles",
        ring: "Rings",
        "new-arrivals": "New Arrivals",
      };

      return {
        products: matched,
        title:
          titleMap[realHandle] ??
          realHandle.replaceAll("-", " ").replace(/\b\w/g, (c) => c.toUpperCase()),
        description: "",
      };
    } catch (err) {
      console.warn(`[commerce] Collection fallback filtering failed:`, err);
      throw collectionError ?? err;
    }
  },

  async searchProducts(query: string): Promise<Product[]> {
    if (!isShopifyConfigured) return [];
    // Errors propagate: an outage must not be reported to the shopper as "no matches".
    return remember(await searchShopifyProducts(query));
  },

  async getProductRecommendations(shopifyId: string): Promise<Product[]> {
    if (isShopifyConfigured) {
      try {
        const recs = await fetchProductRecommendations(shopifyId);
        if (recs.length > 0) return remember(recs);
      } catch (err) {
        console.warn("[commerce] Recommendations failed:", err);
      }

      try {
        const all = remember(await fetchAllShopifyProducts());
        return all.filter((p) => p.shopifyId !== shopifyId).slice(0, 4);
      } catch (err) {
        console.warn("[commerce] Recommendation fallback failed:", err);
      }
    }

    return [];
  },

  async listCollections(): Promise<ShopifyCollection[]> {
    if (!isShopifyConfigured) return [];
    try {
      return await fetchCollections();
    } catch (err) {
      console.warn("[commerce] Fetching collections failed:", err);
      return [];
    }
  },

  async getUrlRedirect(path: string): Promise<string | null> {
    if (!isShopifyConfigured) return null;
    return fetchUrlRedirect(path);
  },

  async getPolicies(): Promise<ShopPolicies | null> {
    if (!isShopifyConfigured) return null;
    try {
      return await fetchShopPolicies();
    } catch (err) {
      console.warn("[commerce] Fetching shop policies failed:", err);
      return null;
    }
  },
};

export function validateCartItem(item: CartItem): boolean {
  if (
    !item ||
    typeof item.productId !== "string" ||
    !item.productId ||
    typeof item.variant !== "string" ||
    !item.variant ||
    !Number.isInteger(item.quantity) ||
    item.quantity <= 0 ||
    item.quantity > 99
  ) {
    return false;
  }

  return true;
}
