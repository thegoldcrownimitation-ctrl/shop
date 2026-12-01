/**
 * CartProvider state machine against a fake Storefront API (fetch is mocked; nothing reaches
 * Shopify). Covers queue serialisation, expired-cart recovery and discount revert.
 */
import type { ReactNode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { CartProvider, useCart } from "@/components/storefront/cart-context";
import { getPersistedCartId, persistCartId } from "@/services/shopify-cart";

vi.mock("@/components/storefront/customer-context", () => ({
  useCustomer: () => ({ customer: null, token: null }),
}));

// ─── Fake Storefront cart backend ─────────────────────────────────────────────

interface FakeLine {
  id: string;
  merchandiseId: string;
  quantity: number;
}
interface FakeCart {
  id: string;
  lines: FakeLine[];
  discountCodes: string[];
}

const VALID_CODES = new Set(["SAVE10"]);

function createFakeShopify() {
  const carts = new Map<string, FakeCart>();
  const calls: string[] = [];
  let nextCart = 1;
  let nextLine = 1;

  const money = (amount: number) => ({ amount: amount.toFixed(2), currencyCode: "INR" });
  const toCart = (c: FakeCart) => ({
    id: c.id,
    checkoutUrl: `https://test-shop.myshopify.com/cart/c/${c.id.split("/").at(-1)}`,
    totalQuantity: c.lines.reduce((n, l) => n + l.quantity, 0),
    lines: {
      nodes: c.lines.map((l) => ({
        id: l.id,
        quantity: l.quantity,
        merchandise: {
          id: l.merchandiseId,
          title: "Gold",
          price: money(100),
          compareAtPrice: null,
          image: null,
          product: { id: "gid://shopify/Product/1", title: "Kundan Set", handle: "kundan-set" },
          selectedOptions: [],
          availableForSale: true,
          quantityAvailable: 10,
        },
        cost: { totalAmount: money(100 * l.quantity), subtotalAmount: money(100 * l.quantity) },
      })),
    },
    cost: {
      subtotalAmount: money(c.lines.reduce((n, l) => n + 100 * l.quantity, 0)),
      totalAmount: money(c.lines.reduce((n, l) => n + 100 * l.quantity, 0)),
      totalTaxAmount: null,
    },
    discountCodes: c.discountCodes.map((code) => ({
      code,
      applicable: VALID_CODES.has(code.toUpperCase()),
    })),
  });
  const gone = {
    cart: null,
    userErrors: [
      { code: "INVALID", field: ["cartId"], message: "The specified cart does not exist." },
    ],
    warnings: [],
  };
  const payload = (c: FakeCart) => ({ cart: toCart(c), userErrors: [], warnings: [] });

  function handle(operation: string, v: Record<string, unknown>): unknown {
    const cart = typeof v["cartId"] === "string" ? carts.get(v["cartId"]) : undefined;
    switch (operation) {
      case "GetCart":
        return { cart: cart ? toCart(cart) : null };
      case "CartCreate": {
        const created: FakeCart = {
          id: `gid://shopify/Cart/${nextCart++}`,
          lines: [],
          discountCodes: [],
        };
        carts.set(created.id, created);
        return { cartCreate: payload(created) };
      }
      case "CartLinesAdd": {
        if (!cart) return { cartLinesAdd: gone };
        for (const input of v["lines"] as { merchandiseId: string; quantity: number }[]) {
          const existing = cart.lines.find((l) => l.merchandiseId === input.merchandiseId);
          if (existing) existing.quantity += input.quantity;
          else
            cart.lines.push({
              id: `gid://shopify/CartLine/${nextLine++}`,
              merchandiseId: input.merchandiseId,
              quantity: input.quantity,
            });
        }
        return { cartLinesAdd: payload(cart) };
      }
      case "CartDiscountCodesUpdate": {
        if (!cart) return { cartDiscountCodesUpdate: gone };
        cart.discountCodes = [...(v["discountCodes"] as string[])];
        return { cartDiscountCodesUpdate: payload(cart) };
      }
      default:
        throw new Error(`Fake Shopify: unhandled operation ${operation}`);
    }
  }

  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const body = JSON.parse((init as RequestInit).body as string) as {
      query: string;
      variables?: Record<string, unknown>;
    };
    const operation = /\b(?:query|mutation)\s+(\w+)/.exec(body.query)?.[1] ?? "anonymous";
    calls.push(operation);
    // Let concurrent callers interleave if the provider failed to serialise them.
    await new Promise((r) => setTimeout(r, 0));
    return new Response(JSON.stringify({ data: handle(operation, body.variables ?? {}) }), {
      status: 200,
    });
  });

  return { carts, calls, fetchMock };
}

const wrapper = ({ children }: { children: ReactNode }) => <CartProvider>{children}</CartProvider>;

describe("CartProvider (Shopify mode)", () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("serialises rapid add-to-bag clicks into one cart (no duplicate cartCreate)", async () => {
    const shopify = createFakeShopify();
    const { result } = renderHook(() => useCart(), { wrapper });

    await act(async () => {
      await Promise.all([
        result.current.addItem("gid://shopify/ProductVariant/1"),
        result.current.addItem("gid://shopify/ProductVariant/2", 2),
      ]);
    });

    expect(shopify.calls.filter((c) => c === "CartCreate")).toHaveLength(1);
    expect(shopify.calls.filter((c) => c === "CartLinesAdd")).toHaveLength(2);
    expect(shopify.carts.size).toBe(1);
    expect(result.current.count).toBe(3);
    expect(result.current.lines.map((l) => l.merchandiseId)).toEqual([
      "gid://shopify/ProductVariant/1",
      "gid://shopify/ProductVariant/2",
    ]);
    expect(getPersistedCartId()).toBe([...shopify.carts.keys()][0]);
  });

  it("recreates an expired cart and still adds the item", async () => {
    const shopify = createFakeShopify();
    shopify.carts.set("gid://shopify/Cart/old", {
      id: "gid://shopify/Cart/old",
      lines: [],
      discountCodes: [],
    });
    persistCartId("gid://shopify/Cart/old");

    const { result } = renderHook(() => useCart(), { wrapper });
    await waitFor(() => expect(shopify.calls).toContain("GetCart"));
    await waitFor(() => expect(result.current.loading).toBe(false));

    shopify.carts.delete("gid://shopify/Cart/old"); // Shopify expired it after the restore
    await act(async () => {
      await result.current.addItem("gid://shopify/ProductVariant/9");
    });

    const newId = getPersistedCartId();
    expect(newId).not.toBe("gid://shopify/Cart/old");
    expect(shopify.carts.get(newId!)?.lines).toEqual([
      expect.objectContaining({ merchandiseId: "gid://shopify/ProductVariant/9", quantity: 1 }),
    ]);
    expect(result.current.count).toBe(1);
    expect(result.current.error).toBeNull();
  });

  it("reverts a rejected discount code and reports it", async () => {
    const shopify = createFakeShopify();
    const { result } = renderHook(() => useCart(), { wrapper });
    await act(async () => {
      await result.current.addItem("gid://shopify/ProductVariant/1");
    });

    let rejection: unknown;
    await act(async () => {
      rejection = await result.current.applyDiscount("BOGUS").catch((e: unknown) => e);
    });

    expect(rejection).toBeInstanceOf(Error);
    expect((rejection as Error).message).toMatch(/not valid|does not apply/i);
    const cart = shopify.carts.get(getPersistedCartId()!);
    expect(cart?.discountCodes).toEqual([]);
    expect(result.current.discountCodes).toEqual([]);
    expect(shopify.calls.filter((c) => c === "CartDiscountCodesUpdate")).toHaveLength(2);

    await act(async () => {
      await result.current.applyDiscount("SAVE10");
    });
    expect(result.current.discountCodes).toEqual([{ code: "SAVE10", applicable: true }]);
  });
});
