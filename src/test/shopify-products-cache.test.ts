import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  fetchAllShopifyProducts,
  fetchProductByHandle,
  fetchProductRecommendations,
  searchShopifyProducts,
  clearProductCache,
  mapShopifyProduct,
  type MappedProductOption,
  type ShopifyProductNode,
  type ShopifyVariantNode,
} from "@/services/shopify-products";

const productNode = (handle: string): ShopifyProductNode => ({
  id: `gid://shopify/Product/${handle}`,
  title: handle,
  handle,
  productType: "Necklace",
  tags: [],
  createdAt: "2026-01-01T00:00:00Z",
  description: "",
  descriptionHtml: "",
  availableForSale: true,
  priceRange: {
    minVariantPrice: { amount: "100.0", currencyCode: "INR" },
    maxVariantPrice: { amount: "100.0", currencyCode: "INR" },
  },
  compareAtPriceRange: { minVariantPrice: { amount: "0.0", currencyCode: "INR" } },
  images: { nodes: [] },
  collections: { nodes: [{ id: "c1", handle: "necklaces", title: "Necklaces" }] },
  variants: { nodes: [] },
  options: [],
  seo: { title: null, description: null },
});

const page = (nodes: unknown[], hasNextPage = false, endCursor: string | null = null) =>
  new Response(
    JSON.stringify({ data: { products: { pageInfo: { hasNextPage, endCursor }, nodes } } }),
  );

describe("product data layer", () => {
  beforeEach(() => clearProductCache());
  afterEach(() => vi.restoreAllMocks());

  it("shares one in-flight request between simultaneous callers and reuses the result", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => page([productNode("a")]));
    const [a, b, c] = await Promise.all([
      fetchAllShopifyProducts(),
      fetchAllShopifyProducts(),
      fetchAllShopifyProducts(),
    ]);
    expect(a).toBe(b);
    expect(b).toBe(c);
    await fetchAllShopifyProducts();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("follows pagination cursors until hasNextPage is false", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(page([productNode("a")], true, "cur1"))
      .mockResolvedValueOnce(page([productNode("b")], false, null));
    const products = await fetchAllShopifyProducts();
    expect(products.map((p) => p.slug)).toEqual(["a", "b"]);
    const second = JSON.parse(spy.mock.calls[1]?.[1]?.body as string);
    expect(second.variables.cursor).toBe("cur1");
  });

  it("does not cache failures — the next call retries", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("", { status: 401 }))
      .mockResolvedValueOnce(page([productNode("a")]));
    await expect(fetchAllShopifyProducts()).rejects.toThrow();
    await expect(fetchAllShopifyProducts()).resolves.toHaveLength(1);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("returns null (not an error) for an unknown product handle", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { product: null } })),
    );
    await expect(fetchProductByHandle("nope")).resolves.toBeNull();
  });

  it("loads the PDP with product(handle:) and optionValues, not the deprecated fields", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { product: null } })));
    await fetchProductByHandle("ring");
    const { query } = JSON.parse(spy.mock.calls[0]?.[1]?.body as string) as { query: string };
    expect(query).toMatch(/\bproduct\(handle: \$handle\)/);
    expect(query).not.toContain("productByHandle");
    expect(query).toMatch(/optionValues\s*{/);
    expect(query).not.toMatch(/options\s*{\s*name\s+values\b/);
  });

  it("pages through every PDP variant instead of silently stopping at the first page", async () => {
    const node = withVariants(productNode("big"), [variant("1", "100.0")]);
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              product: {
                ...node,
                variants: { ...node.variants, pageInfo: { hasNextPage: true, endCursor: "v1" } },
              },
            },
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              product: {
                variants: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [variant("2", "120.0"), variant("3", "140.0")],
                },
              },
            },
          }),
        ),
      );
    const product = await fetchProductByHandle("big");
    expect(product?.detail?.variants.map((v) => v.id)).toEqual([
      "gid://shopify/ProductVariant/1",
      "gid://shopify/ProductVariant/2",
      "gid://shopify/ProductVariant/3",
    ]);
    const second = JSON.parse(spy.mock.calls[1]?.[1]?.body as string);
    expect(second.variables).toEqual({ handle: "big", cursor: "v1" });
  });

  it("keeps the catalogue up when the token lacks the inventory scope (partial data)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const node = withVariants(productNode("a"), [
      { ...variant("1", "100.0"), quantityAvailable: null },
    ]);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: { products: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [node] } },
          errors: [
            {
              message: "Access denied for quantityAvailable field.",
              path: ["products", "nodes", 0, "variants", "nodes", 0, "quantityAvailable"],
              extensions: { code: "ACCESS_DENIED" },
            },
          ],
        }),
      ),
    );
    const products = await fetchAllShopifyProducts();
    expect(products).toHaveLength(1);
    expect(products[0]?.detail?.variants[0]?.quantityAvailable).toBeNull();
  });

  it("treats null recommendations / search results as empty lists", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { productRecommendations: null } })),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { predictiveSearch: null } })));
    await expect(fetchProductRecommendations("gid://shopify/Product/1")).resolves.toEqual([]);
    await expect(searchShopifyProducts("ring")).resolves.toEqual([]);
  });
});

// ─── Mapper ───────────────────────────────────────────────────────────────────

function variant(
  id: string,
  price: string,
  compareAt: string | null = null,
  title = `Variant ${id}`,
): ShopifyVariantNode {
  return {
    id: `gid://shopify/ProductVariant/${id}`,
    title,
    availableForSale: true,
    quantityAvailable: 3,
    selectedOptions: [{ name: "Finish", value: title }],
    price: { amount: price, currencyCode: "INR" },
    compareAtPrice: compareAt ? { amount: compareAt, currencyCode: "INR" } : null,
    image: null,
  };
}

function withVariants(
  node: ShopifyProductNode,
  variants: ShopifyVariantNode[],
): ShopifyProductNode {
  const prices = variants.map((v) => Number(v.price.amount));
  const compareAts = variants
    .map((v) => Number(v.compareAtPrice?.amount ?? 0))
    .filter((c) => c > 0);
  return {
    ...node,
    priceRange: {
      minVariantPrice: { amount: String(Math.min(...prices)), currencyCode: "INR" },
      maxVariantPrice: { amount: String(Math.max(...prices)), currencyCode: "INR" },
    },
    // Product-wide minimum over variants that have a compare-at (the case that misled cards).
    compareAtPriceRange: {
      minVariantPrice: {
        amount: compareAts.length ? String(Math.min(...compareAts)) : "0.0",
        currencyCode: "INR",
      },
    },
    variants: { nodes: variants },
  };
}

describe("mapShopifyProduct", () => {
  it("shows a sale only when the cheapest variant itself is discounted", () => {
    // Gold ₹500 (was ₹800) is the cheapest: the card's "from ₹500, was ₹800" is true.
    const discountedCheapest = mapShopifyProduct(
      withVariants(productNode("a"), [
        variant("1", "500.0", "800.0", "Gold"),
        variant("2", "700.0", null, "Silver"),
      ]),
    );
    expect(discountedCheapest.price).toBe(500);
    expect(discountedCheapest.compareAtPrice).toBe(800);
    expect(discountedCheapest.detail?.compareAtPrice).toBe(800);

    // Cheapest Silver ₹500 has no compare-at; Gold ₹700 was ₹750. Pairing ₹500 with ₹750 would be
    // a false saving, so no sale is shown on the card.
    const undiscountedCheapest = mapShopifyProduct(
      withVariants(productNode("b"), [
        variant("1", "700.0", "750.0", "Gold"),
        variant("2", "500.0", null, "Silver"),
      ]),
    );
    expect(undiscountedCheapest.price).toBe(500);
    expect(undiscountedCheapest.compareAtPrice).toBeNull();
    expect(undiscountedCheapest.detail?.compareAtPrice).toBeNull();
  });

  it("keeps each variant's own compare-at price", () => {
    const p = mapShopifyProduct(
      withVariants(productNode("c"), [
        variant("1", "500.0", "800.0", "Gold"),
        variant("2", "700.0", null, "Silver"),
      ]),
    );
    expect(p.detail?.variants.map((v) => [v.price, v.compareAtPrice])).toEqual([
      [500, 800],
      [700, null],
    ]);
  });

  it("ignores compare-at prices that are not above the price", () => {
    const p = mapShopifyProduct(withVariants(productNode("d"), [variant("1", "500.0", "500.0")]));
    expect(p.compareAtPrice).toBeNull();
  });

  it("falls back to the product-level range only when no variants were loaded", () => {
    const node = productNode("e");
    node.compareAtPriceRange.minVariantPrice.amount = "150.0";
    expect(mapShopifyProduct(node).compareAtPrice).toBe(150);
  });

  it("maps optionValues (and their swatches) to the option shape the PDP uses", () => {
    const node = productNode("f");
    node.options = [
      {
        name: "Finish",
        optionValues: [
          { name: "Gold", swatch: { color: "#d4af37", image: null } },
          {
            name: "Rose",
            swatch: { color: null, image: { previewImage: { url: "https://x/r.png" } } },
          },
          { name: "Plain", swatch: null },
        ],
      },
    ];
    const options = mapShopifyProduct(node).detail?.options as MappedProductOption[];
    expect(options).toEqual([
      {
        name: "Finish",
        values: ["Gold", "Rose", "Plain"],
        swatches: [
          { value: "Gold", color: "#d4af37", image: null },
          { value: "Rose", color: null, image: "https://x/r.png" },
        ],
      },
    ]);
  });

  it("derives the category from productType, else the first real collection", () => {
    expect(mapShopifyProduct(productNode("g")).category).toBe("necklace");
    const node = productNode("h");
    node.productType = "";
    node.collections = {
      nodes: [
        { id: "c0", handle: "frontpage", title: "Home" },
        { id: "c1", handle: "Earrings", title: "Earrings" },
      ],
    };
    expect(mapShopifyProduct(node).category).toBe("earrings");
  });

  it("copes with no images and missing tags", () => {
    const node = productNode("i");
    node.tags = null;
    const p = mapShopifyProduct(node);
    expect(p.image).toBe("");
    expect(p.festive).toBe(false);
    expect(p.variants).toEqual(["Default"]);
  });
});
