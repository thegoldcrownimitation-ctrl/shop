import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Product } from "@/data/store";

// No network: the Storefront layer is mocked, so these tests never depend on .env or Shopify.
const config = vi.hoisted(() => ({ configured: true }));
vi.mock("@/lib/shopify", () => ({
  get isShopifyConfigured() {
    return config.configured;
  },
}));

const shopify = vi.hoisted(() => ({
  fetchAllShopifyProducts: vi.fn(),
  fetchFeaturedShopifyProducts: vi.fn(),
  fetchProductsByIds: vi.fn(),
  fetchProductByHandle: vi.fn(),
  fetchCollectionProducts: vi.fn(),
  fetchCollections: vi.fn(),
  searchShopifyProducts: vi.fn(),
  fetchProductRecommendations: vi.fn(),
  fetchUrlRedirect: vi.fn(),
  fetchShopPolicies: vi.fn(),
}));
vi.mock("@/services/shopify-products", () => shopify);

import { clearCommerceCache, commerce, validateCartItem } from "@/services/commerce";

function product(slug: string, extra: Partial<Product> = {}): Product {
  return {
    id: slug,
    shopifyId: `gid://shopify/Product/${slug}`,
    slug,
    name: slug,
    category: "necklaces",
    collections: [],
    price: 999,
    image: `https://cdn.example/${slug}.jpg`,
    date: "2026-01-01",
    variants: ["Default Title"],
    festive: false,
    ...extra,
  };
}

const apiDown = () => new Error("Shopify API error: 503 Service Unavailable");

beforeEach(() => {
  config.configured = true;
  clearCommerceCache();
  for (const fn of Object.values(shopify)) fn.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Commerce validation and cart safety", () => {
  it("accepts valid cart items and positive quantities", () => {
    expect(validateCartItem({ productId: "prod-1", variant: "Default", quantity: 2 })).toBe(true);
    expect(
      validateCartItem({
        productId: "gid://shopify/ProductVariant/123",
        variant: "Default",
        quantity: 1,
      }),
    ).toBe(true);
  });

  it("rejects invalid products, variants and quantities", () => {
    for (const quantity of [0, -1, 1.5, 100]) {
      expect(validateCartItem({ productId: "prod-1", variant: "Default", quantity })).toBe(false);
    }
    expect(validateCartItem({ productId: "", variant: "Default", quantity: 1 })).toBe(false);
    expect(validateCartItem({ productId: "prod-1", variant: "", quantity: 1 })).toBe(false);
  });
});

describe("commerce.listProducts", () => {
  it("returns the live catalogue", async () => {
    const items = [product("a"), product("b")];
    shopify.fetchAllShopifyProducts.mockResolvedValue(items);
    await expect(commerce.listProducts()).resolves.toEqual(items);
  });

  it("propagates failures so the catalogue can show its error state", async () => {
    shopify.fetchAllShopifyProducts.mockRejectedValue(apiDown());
    await expect(commerce.listProducts()).rejects.toThrow("503");
  });

  it("returns nothing (without calling Shopify) when the store is not configured", async () => {
    config.configured = false;
    await expect(commerce.listProducts()).resolves.toEqual([]);
    expect(shopify.fetchAllShopifyProducts).not.toHaveBeenCalled();
  });
});

describe("commerce.getProduct — not found vs. failed", () => {
  it("resolves the product for a known handle", async () => {
    const p = product("gulabi-necklace-set");
    shopify.fetchProductByHandle.mockResolvedValue(p);
    await expect(commerce.getProduct("gulabi-necklace-set")).resolves.toBe(p);
    expect(shopify.fetchProductByHandle).toHaveBeenCalledWith("gulabi-necklace-set");
  });

  it("resolves null only when Shopify has no such product", async () => {
    shopify.fetchProductByHandle.mockResolvedValue(null);
    await expect(commerce.getProduct("no-such-piece")).resolves.toBeNull();
  });

  it("rejects on network/API errors instead of reporting 'not found'", async () => {
    shopify.fetchProductByHandle.mockRejectedValue(apiDown());
    await expect(commerce.getProduct("gulabi-necklace-set")).rejects.toThrow("503");
  });

  it("resolves null without calling Shopify when the store is not configured", async () => {
    config.configured = false;
    await expect(commerce.getProduct("anything")).resolves.toBeNull();
    expect(shopify.fetchProductByHandle).not.toHaveBeenCalled();
  });
});

describe("commerce.getProduct / peekProduct — reuse of products already loaded", () => {
  it("reuses a product from the catalogue instead of a second round-trip", async () => {
    const p = product("kundan-choker");
    shopify.fetchAllShopifyProducts.mockResolvedValue([p, product("jhumka")]);
    await commerce.listProducts();

    expect(commerce.peekProduct("kundan-choker")).toBe(p);
    await expect(commerce.getProduct("kundan-choker")).resolves.toBe(p);
    expect(shopify.fetchProductByHandle).not.toHaveBeenCalled();
  });

  it("remembers products seen in search, collections and recommendations", async () => {
    shopify.searchShopifyProducts.mockResolvedValue([product("from-search")]);
    shopify.fetchCollectionProducts.mockResolvedValue({
      products: [product("from-collection")],
      title: "Necklaces",
      description: "",
    });
    shopify.fetchProductRecommendations.mockResolvedValue([product("from-recs")]);

    await commerce.searchProducts("kundan");
    await commerce.getCollectionProducts("necklaces");
    await commerce.getProductRecommendations("gid://shopify/Product/x");

    for (const slug of ["from-search", "from-collection", "from-recs"]) {
      expect(commerce.peekProduct(slug)?.slug).toBe(slug);
    }
  });

  it("stops trusting a remembered product after the cache window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
    const stale = product("kundan-choker", { price: 999 });
    const fresh = product("kundan-choker", { price: 1099 });
    shopify.fetchAllShopifyProducts.mockResolvedValue([stale]);
    shopify.fetchProductByHandle.mockResolvedValue(fresh);
    await commerce.listProducts();

    vi.setSystemTime(new Date("2026-12-01T10:01:01Z"));
    expect(commerce.peekProduct("kundan-choker")).toBeNull();
    await expect(commerce.getProduct("kundan-choker")).resolves.toBe(fresh);
    expect(shopify.fetchProductByHandle).toHaveBeenCalledTimes(1);
  });

  it("does not extend the window when the same cached objects are listed again", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
    const items = [product("kundan-choker")];
    shopify.fetchAllShopifyProducts.mockResolvedValue(items);
    await commerce.listProducts();
    vi.setSystemTime(new Date("2026-12-01T10:00:50Z"));
    await commerce.listProducts(); // same array from the Storefront cache
    vi.setSystemTime(new Date("2026-12-01T10:01:01Z"));
    expect(commerce.peekProduct("kundan-choker")).toBeNull();
  });

  it("peeks nothing when the store is not configured", () => {
    config.configured = false;
    expect(commerce.peekProduct("kundan-choker")).toBeNull();
  });
});

describe("commerce.searchProducts", () => {
  it("returns live search results", async () => {
    const hits = [product("kundan-choker")];
    shopify.searchShopifyProducts.mockResolvedValue(hits);
    await expect(commerce.searchProducts("kundan")).resolves.toEqual(hits);
    expect(shopify.searchShopifyProducts).toHaveBeenCalledWith("kundan");
  });

  it("rejects on errors instead of claiming there are no matches", async () => {
    shopify.searchShopifyProducts.mockRejectedValue(apiDown());
    await expect(commerce.searchProducts("kundan")).rejects.toThrow("503");
  });

  it("returns no results without calling Shopify when the store is not configured", async () => {
    config.configured = false;
    await expect(commerce.searchProducts("kundan")).resolves.toEqual([]);
    expect(shopify.searchShopifyProducts).not.toHaveBeenCalled();
  });
});

describe("commerce.getCollectionProducts", () => {
  it("maps legacy handles to live Shopify collections", async () => {
    const col = { products: [product("a")], title: "Necklaces", description: "" };
    shopify.fetchCollectionProducts.mockResolvedValue(col);
    await expect(commerce.getCollectionProducts("necklace-sets")).resolves.toBe(col);
    expect(shopify.fetchCollectionProducts).toHaveBeenCalledWith("necklaces");
  });

  it("falls back to filtering the catalogue when the collection lookup fails", async () => {
    shopify.fetchCollectionProducts.mockRejectedValue(apiDown());
    shopify.fetchAllShopifyProducts.mockResolvedValue([
      product("ring-1", { category: "ring" }),
      product("necklace-1", { category: "necklaces" }),
      product("ring-2", { category: "jewellery", collections: ["ring"] }),
    ]);
    const result = await commerce.getCollectionProducts("rings");
    expect(result?.title).toBe("Rings");
    expect(result?.products.map((p) => p.slug)).toEqual(["ring-1", "ring-2"]);
  });

  it("returns an empty live collection directly without downloading the full catalogue", async () => {
    const emptyCol = { products: [], title: "Bangles", description: "Coming soon" };
    shopify.fetchCollectionProducts.mockResolvedValue(emptyCol);
    await expect(commerce.getCollectionProducts("bangles")).resolves.toBe(emptyCol);
    expect(shopify.fetchAllShopifyProducts).not.toHaveBeenCalled();
  });

  it("returns null for an unknown collection handle", async () => {
    shopify.fetchCollectionProducts.mockResolvedValue(null);
    await expect(commerce.getCollectionProducts("no-such-collection")).resolves.toBeNull();
    expect(shopify.fetchAllShopifyProducts).not.toHaveBeenCalled();
  });

  it("propagates errors when both collection lookup and fallback fail", async () => {
    shopify.fetchCollectionProducts.mockRejectedValue(apiDown());
    shopify.fetchAllShopifyProducts.mockRejectedValue(apiDown());
    await expect(commerce.getCollectionProducts("necklaces")).rejects.toThrow("503");
  });
});

describe("best-effort lookups stay silent", () => {
  it("falls back to other products when recommendations fail", async () => {
    shopify.fetchProductRecommendations.mockRejectedValue(apiDown());
    shopify.fetchAllShopifyProducts.mockResolvedValue([
      product("self", { shopifyId: "gid://shopify/Product/self" }),
      product("other"),
    ]);
    const recs = await commerce.getProductRecommendations("gid://shopify/Product/self");
    expect(recs.map((p) => p.slug)).toEqual(["other"]);
  });

  it("resolves [] when both recommendation sources fail", async () => {
    shopify.fetchProductRecommendations.mockRejectedValue(apiDown());
    shopify.fetchAllShopifyProducts.mockRejectedValue(apiDown());
    await expect(commerce.getProductRecommendations("gid://shopify/Product/x")).resolves.toEqual(
      [],
    );
  });

  it("resolves [] when collections can't be loaded", async () => {
    shopify.fetchCollections.mockRejectedValue(apiDown());
    await expect(commerce.listCollections()).resolves.toEqual([]);
  });
});
