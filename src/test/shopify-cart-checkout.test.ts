import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  getFreshCheckoutUrl,
  updateCartBuyerIdentity,
  getCart,
  ensureCart,
  createCart,
  addCartLines,
  updateCartLines,
  removeCartLines,
  applyDiscountCode,
  isCartGoneError,
  isStockWarning,
  cartWarningsMessage,
  getPersistedCartId,
  persistCartId,
  resolveCheckoutUrl,
  type CartWarning,
  type ShopifyCart,
  type ShopifyCartLine,
} from "@/services/shopify-cart";
import { isUnknownOutcomeError } from "@/lib/shopify";

// ─── Typed fixtures matching the CartFields fragment ─────────────────────────

const money = (amount: string) => ({ amount, currencyCode: "INR" });

function cartLine(overrides: Partial<ShopifyCartLine> = {}): ShopifyCartLine {
  return {
    id: "gid://shopify/CartLine/1",
    quantity: 1,
    merchandise: {
      id: "gid://shopify/ProductVariant/1",
      title: "Gold",
      price: money("2500.0"),
      compareAtPrice: null,
      image: { url: "https://cdn.shopify.com/a.jpg", altText: null },
      product: { id: "gid://shopify/Product/1", title: "Kundan Set", handle: "kundan-set" },
      selectedOptions: [{ name: "Finish", value: "Gold" }],
      availableForSale: true,
      quantityAvailable: 5,
    },
    cost: { totalAmount: money("2500.0"), subtotalAmount: money("2500.0") },
    ...overrides,
  };
}

function cartFixture(overrides: Partial<ShopifyCart> = {}): ShopifyCart {
  const lines = overrides.lines?.nodes ?? [];
  return {
    id: "gid://shopify/Cart/123456",
    checkoutUrl: "https://thegoldcrownimitation.myshopify.com/cart/c/xyz",
    totalQuantity: lines.reduce((n, l) => n + l.quantity, 0),
    lines: { nodes: lines },
    cost: {
      subtotalAmount: money("2500.00"),
      totalAmount: money("2500.00"),
      totalTaxAmount: null,
    },
    discountCodes: [],
    ...overrides,
  };
}

const graphqlOk = (data: unknown) =>
  ({ ok: true, status: 200, json: async () => ({ data }) }) as Response;

const requestBody = (spy: { mock: { calls: unknown[][] } }, call = 0) =>
  JSON.parse((spy.mock.calls[call]?.[1] as RequestInit).body as string) as {
    query: string;
    variables: Record<string, unknown>;
  };

describe("Shopify Cart & Headless Checkout Service", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("queries fresh checkoutUrl for a given cartId", async () => {
    const mockCheckoutUrl =
      "https://thegoldcrownimitation.myshopify.com/cart/c/c1-fresh-checkout-123";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: {
          cart: {
            checkoutUrl: mockCheckoutUrl,
          },
        },
      }),
    } as Response);

    const result = await getFreshCheckoutUrl("gid://shopify/Cart/123456");
    expect(result).toBe(mockCheckoutUrl);
    expect(fetchSpy).toHaveBeenCalled();
  });

  it("throws clear error if cart is not found or expired when querying fresh checkoutUrl", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: {
          cart: null,
        },
      }),
    } as Response);

    await expect(getFreshCheckoutUrl("gid://shopify/Cart/expired-cart")).rejects.toThrow(
      "Your cart has expired or was not found",
    );
  });

  it("attaches buyer identity (email) to Shopify cart via cartBuyerIdentityUpdate", async () => {
    const mockCart = cartFixture();

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: {
          cartBuyerIdentityUpdate: {
            cart: mockCart,
            userErrors: [],
          },
        },
      }),
    } as Response);

    const result = await updateCartBuyerIdentity("gid://shopify/Cart/123456", {
      email: "test@thegoldcrownjewellery.com",
    });

    expect(result).not.toBeNull();
    expect(fetchSpy).toHaveBeenCalled();
    const requestBody = JSON.parse(fetchSpy.mock.calls[0]?.[1]?.body as string);
    expect(requestBody.query).toContain("cartBuyerIdentityUpdate");
    expect(requestBody.variables.buyerIdentity.email).toBe("test@thegoldcrownjewellery.com");
  });

  it("attaches customerAccessToken to buyer identity when provided for logged-in user", async () => {
    const mockCart = cartFixture();

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: {
          cartBuyerIdentityUpdate: {
            cart: mockCart,
            userErrors: [],
          },
        },
      }),
    } as Response);

    await updateCartBuyerIdentity("gid://shopify/Cart/123456", {
      email: "test@thegoldcrownjewellery.com",
      customerAccessToken: "customer-access-token-abc",
    });

    const requestBody = JSON.parse(fetchSpy.mock.calls[0]?.[1]?.body as string);
    expect(requestBody.variables.buyerIdentity.customerAccessToken).toBe(
      "customer-access-token-abc",
    );
    expect(requestBody.variables.buyerIdentity.email).toBe("test@thegoldcrownjewellery.com");
  });

  it("handles user errors gracefully from cartBuyerIdentityUpdate", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: {
          cartBuyerIdentityUpdate: {
            cart: null,
            userErrors: [{ field: ["email"], message: "Invalid email" }],
          },
        },
      }),
    } as Response);

    await expect(
      updateCartBuyerIdentity("gid://shopify/Cart/123456", { email: "invalid-email" }),
    ).rejects.toThrow("Invalid email");
  });

  describe("cart resilience", () => {
    beforeEach(() => {
      localStorage.clear();
    });

    it("recognises Shopify's 'cart does not exist' userError as an expired cart", async () => {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            cartLinesAdd: {
              cart: null,
              userErrors: [
                {
                  code: "INVALID",
                  field: ["cartId"],
                  message: "The specified cart does not exist.",
                },
              ],
            },
          },
        }),
      } as Response);
      const err = await addCartLines("gid://shopify/Cart/gone", [
        { merchandiseId: "gid://shopify/ProductVariant/1", quantity: 1 },
      ]).catch((e) => e);
      expect(isCartGoneError(err)).toBe(true);
    });

    it("surfaces variant userErrors (e.g. sold out) without treating them as an expired cart", async () => {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            cartLinesAdd: {
              cart: null,
              userErrors: [
                { code: "INVALID", field: ["lines", "0", "merchandiseId"], message: "Sold out" },
              ],
            },
          },
        }),
      } as Response);
      const err = await addCartLines("gid://shopify/Cart/1", [
        { merchandiseId: "gid://shopify/ProductVariant/1", quantity: 1 },
      ]).catch((e) => e);
      expect(isCartGoneError(err)).toBe(false);
      expect((err as Error).message).toBe("Sold out");
    });

    it("getCart returns null only when Shopify says the cart is gone, and throws on API failure", async () => {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: { cart: null } }),
      } as Response);
      await expect(getCart("gid://shopify/Cart/gone")).resolves.toBeNull();

      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
        ok: false,
        status: 401,
        statusText: "Unauthorized",
      } as Response);
      await expect(getCart("gid://shopify/Cart/1")).rejects.toThrow(/token/i);
    });

    it("ensureCart keeps the saved cart id when Shopify is temporarily unreachable", async () => {
      persistCartId("gid://shopify/Cart/keep-me");
      vi.spyOn(globalThis, "fetch").mockResolvedValue({
        ok: false,
        status: 401,
        statusText: "Unauthorized",
      } as Response);
      await expect(ensureCart()).rejects.toThrow();
      expect(getPersistedCartId()).toBe("gid://shopify/Cart/keep-me");
    });

    it("ensureCart replaces the saved id only after Shopify confirms the cart is gone", async () => {
      persistCartId("gid://shopify/Cart/old");
      vi.spyOn(globalThis, "fetch")
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ data: { cart: null } }),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            data: {
              cartCreate: {
                cart: {
                  id: "gid://shopify/Cart/new",
                  checkoutUrl: "https://x.myshopify.com/cart/c/new",
                },
                userErrors: [],
              },
            },
          }),
        } as Response);
      const cart = await ensureCart();
      expect(cart.id).toBe("gid://shopify/Cart/new");
      expect(getPersistedCartId()).toBe("gid://shopify/Cart/new");
    });

    it("applyDiscountCode sends the full desired code list and returns applicability", async () => {
      const spy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            cartDiscountCodesUpdate: {
              cart: {
                id: "gid://shopify/Cart/1",
                discountCodes: [{ code: "BOGUS", applicable: false }],
              },
              userErrors: [],
            },
          },
        }),
      } as Response);
      const cart = await applyDiscountCode("gid://shopify/Cart/1", ["BOGUS"]);
      expect(cart.discountCodes[0]?.applicable).toBe(false);
      const body = JSON.parse(spy.mock.calls[0]?.[1]?.body as string);
      expect(body.variables.discountCodes).toEqual(["BOGUS"]);
    });
  });

  describe("cart warnings (partial / empty adds)", () => {
    it("requests warnings on every cart mutation and stock data on every line", async () => {
      const spy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () =>
          graphqlOk(
            Object.fromEntries(
              [
                "cartCreate",
                "cartLinesAdd",
                "cartLinesUpdate",
                "cartLinesRemove",
                "cartDiscountCodesUpdate",
                "cartBuyerIdentityUpdate",
              ].map((k) => [k, { cart: cartFixture(), userErrors: [], warnings: [] }]),
            ),
          ),
        );
      await createCart();
      await addCartLines("c", [{ merchandiseId: "v", quantity: 1 }]);
      await updateCartLines("c", [{ id: "l", quantity: 2 }]);
      await removeCartLines("c", ["l"]);
      await applyDiscountCode("c", []);
      await updateCartBuyerIdentity("c", { email: "a@b.co" });
      expect(spy).toHaveBeenCalledTimes(6);
      for (let i = 0; i < 6; i++) {
        const { query } = requestBody(spy, i);
        expect(query).toMatch(/warnings\s*{\s*code\s+message\s+target\s*}/);
        expect(query).toMatch(/availableForSale\s+quantityAvailable/);
      }
    });

    it("returns Shopify's warnings with the cart when only part of the quantity was added", async () => {
      const warning: CartWarning = {
        code: "MERCHANDISE_NOT_ENOUGH_STOCK",
        message: "Only 2 items were added to your cart due to availability.",
        target: "gid://shopify/CartLine/1",
      };
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        graphqlOk({
          cartLinesAdd: {
            cart: cartFixture({ lines: { nodes: [cartLine({ quantity: 2 })] } }),
            userErrors: [],
            warnings: [warning],
          },
        }),
      );
      const cart = await addCartLines("gid://shopify/Cart/1", [
        { merchandiseId: "gid://shopify/ProductVariant/1", quantity: 5 },
      ]);
      expect(cart.totalQuantity).toBe(2);
      expect(cart.warnings).toEqual([warning]);
      expect(isStockWarning(cart.warnings[0]!)).toBe(true);
      expect(cartWarningsMessage(cart.warnings)).toBe(warning.message);
      expect(cart.lines.nodes[0]?.merchandise.quantityAvailable).toBe(5);
    });

    it("returns an empty warnings list when Shopify has none (or omits the field)", async () => {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        graphqlOk({ cartLinesUpdate: { cart: cartFixture(), userErrors: [] } }),
      );
      const cart = await updateCartLines("c", [{ id: "l", quantity: 1 }]);
      expect(cart.warnings).toEqual([]);
      expect(cartWarningsMessage(cart.warnings)).toBeNull();
    });

    it("words warnings for shoppers, de-duplicated, with fallbacks for blank messages", () => {
      expect(cartWarningsMessage(null)).toBeNull();
      expect(
        cartWarningsMessage([
          { code: "MERCHANDISE_OUT_OF_STOCK", message: "", target: "a" },
          { code: "MERCHANDISE_OUT_OF_STOCK", message: " ", target: "b" },
        ]),
      ).toBe("This piece is out of stock.");
      expect(
        isStockWarning({ code: "DISCOUNT_NOT_FOUND", message: "Code not found", target: "x" }),
      ).toBe(false);
    });
  });

  describe("no duplicate writes after an ambiguous failure", () => {
    it("sends cartLinesAdd once when the response is lost, and flags the outcome as unknown", async () => {
      const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
        throw Object.assign(new Error("The operation timed out."), { name: "TimeoutError" });
      });
      const err = await addCartLines("gid://shopify/Cart/1", [
        { merchandiseId: "gid://shopify/ProductVariant/1", quantity: 1 },
      ]).catch((e) => e);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(isUnknownOutcomeError(err)).toBe(true);
      expect(isCartGoneError(err)).toBe(false);
    });

    it("sends cartCreate and cartLinesRemove once on a 5xx", async () => {
      const spy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => ({ ok: false, status: 502 }) as Response);
      await expect(createCart()).rejects.toSatisfy(isUnknownOutcomeError);
      await expect(removeCartLines("c", ["l"])).rejects.toSatisfy(isUnknownOutcomeError);
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it("retries set-style cartLinesUpdate after a 5xx (repeating it is harmless)", async () => {
      vi.useFakeTimers();
      try {
        const spy = vi
          .spyOn(globalThis, "fetch")
          .mockResolvedValueOnce({ ok: false, status: 503 } as Response)
          .mockResolvedValueOnce(
            graphqlOk({ cartLinesUpdate: { cart: cartFixture(), userErrors: [], warnings: [] } }),
          );
        const promise = updateCartLines("c", [{ id: "l", quantity: 3 }]);
        await vi.runAllTimersAsync();
        await expect(promise).resolves.toMatchObject({ id: "gid://shopify/Cart/123456" });
        expect(spy).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("missing inventory scope", () => {
    it("still loads the cart when quantityAvailable is access-denied", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const line = cartLine();
      line.merchandise.quantityAvailable = null;
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: { cart: cartFixture({ lines: { nodes: [line] } }) },
          errors: [
            {
              message: "Access denied for quantityAvailable field.",
              path: ["cart", "lines", "nodes", 0, "merchandise", "quantityAvailable"],
              extensions: { code: "ACCESS_DENIED" },
            },
          ],
        }),
      } as Response);
      const cart = await getCart("gid://shopify/Cart/1");
      expect(cart?.lines.nodes[0]?.merchandise.quantityAvailable).toBeNull();
    });
  });

  describe("checkout redirect safety", () => {
    it("rejects non-https and malformed checkout URLs", () => {
      expect(() => resolveCheckoutUrl("http://shop.example/cart/c/1")).toThrow();
      expect(() => resolveCheckoutUrl("javascript:alert(1)")).toThrow();
      expect(() => resolveCheckoutUrl("not a url")).toThrow();
    });

    it("keeps Shopify's own checkout host untouched", () => {
      const url = "https://thegoldcrownimitation.myshopify.com/cart/c/abc?key=1";
      expect(resolveCheckoutUrl(url, "www.thegoldcrownjewellery.com")).toBe(url);
    });

    it("never sends the buyer to the headless site's own host (which doesn't serve checkout)", () => {
      const out = resolveCheckoutUrl(
        "https://www.thegoldcrownjewellery.com/cart/c/abc?key=1",
        "www.thegoldcrownjewellery.com",
      );
      expect(new URL(out).hostname).not.toBe("www.thegoldcrownjewellery.com");
      expect(new URL(out).pathname).toBe("/cart/c/abc");
      expect(new URL(out).search).toBe("?key=1");
    });
  });
});
