import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  shopifyFetch,
  throwOnUserErrors,
  ShopifyApiError,
  API_VERSION,
  SHOPIFY_ENDPOINT,
  STORE_DOMAIN_EXPORT,
  getOperationType,
  isUnknownOutcomeError,
  UNKNOWN_OUTCOME,
} from "@/lib/shopify";

const ok = (data: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ data }), { status: 200, headers });

const timeoutError = () =>
  Object.assign(new Error("The operation timed out."), { name: "TimeoutError" });
const networkError = () => new TypeError("Failed to fetch");

const CART_LINES_ADD = `
  # mutation-free comment: the fragment below must not hide the operation type
  fragment CartFields on Cart {
    id
  }
  mutation CartLinesAdd($cartId: ID!, $lines: [CartLineInput!]!) {
    cartLinesAdd(cartId: $cartId, lines: $lines) {
      cart {
        ...CartFields
      }
    }
  }
`;

describe("Shopify Storefront client", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("pins a currently supported stable API version (>= 2026-01)", () => {
    expect(API_VERSION >= "2026-01").toBe(true);
    expect(SHOPIFY_ENDPOINT).toContain(`/api/${API_VERSION}/graphql.json`);
  });

  it("sends the public Storefront token header and returns data", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(ok({ shop: { name: "x" } }));
    const data = await shopifyFetch<{ shop: { name: string } }>("{ shop { name } }");
    expect(data.shop.name).toBe("x");
    const init = spy.mock.calls[0]?.[1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(Object.keys(headers)).toContain("X-Shopify-Storefront-Access-Token");
    expect(Object.keys(headers)).not.toContain("Shopify-Storefront-Private-Token");
  });

  it("retries on HTTP 429 and succeeds", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("", { status: 429, headers: { "retry-after": "1" } }))
      .mockResolvedValueOnce(ok({ ok: true }));
    const promise = shopifyFetch<{ ok: boolean }>("{ x }");
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toEqual({ ok: true });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("retries on THROTTLED GraphQL errors", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(ok({ ok: true }));
    const promise = shopifyFetch("{ x }");
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toEqual({ ok: true });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("gives up after 3 attempts on persistent 503 with a typed, retryable error", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("", { status: 503 }));
    const promise = shopifyFetch("{ x }");
    const assertion = expect(promise).rejects.toMatchObject({ status: 503, retryable: true });
    await vi.runAllTimersAsync();
    await assertion;
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it("does not retry auth failures and explains them", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("", { status: 401 }));
    await expect(shopifyFetch("{ x }")).rejects.toThrow(/access token/i);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("reports 403 as a missing-permission problem", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("", { status: 403 }));
    await expect(shopifyFetch("{ x }")).rejects.toThrow(/permission/i);
  });

  it("throws ShopifyApiError carrying the GraphQL error code", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          errors: [
            { message: "Field 'nope' doesn't exist", extensions: { code: "undefinedField" } },
          ],
        }),
        { status: 200 },
      ),
    );
    await expect(shopifyFetch("{ nope }")).rejects.toMatchObject({
      name: "ShopifyApiError",
      code: "undefinedField",
      retryable: false,
    });
  });

  it("unit tests run against injected placeholder credentials, never the real store", () => {
    // vitest.config.ts injects these so a fresh clone / CI without .env passes.
    expect(STORE_DOMAIN_EXPORT).toBe("test-shop.myshopify.com");
    expect(SHOPIFY_ENDPOINT).toBe(
      `https://test-shop.myshopify.com/api/${API_VERSION}/graphql.json`,
    );
  });

  describe("operation type detection", () => {
    it("detects mutations, including fragment-first documents", () => {
      expect(getOperationType(CART_LINES_ADD)).toBe("mutation");
      expect(
        getOperationType('mutation { customerRecover(email: "a@b.c") { userErrors { message } } }'),
      ).toBe("mutation");
      expect(getOperationType("fragment F on Shop { name } query Q { shop { ...F } }")).toBe(
        "query",
      );
    });

    it("is not fooled by comments, strings, variables or fields named 'mutation'", () => {
      expect(getOperationType("{ shop { name } }")).toBe("query");
      expect(getOperationType("# mutation\nquery Q { shop { name } }")).toBe("query");
      expect(getOperationType('query Q { search(query: "mutation") { id } }')).toBe("query");
      expect(getOperationType("query Q($mutation: String) { node { mutation } }")).toBe("query");
      expect(getOperationType('query Q { a(x: """\nmutation M { y }\n""") { id } }')).toBe("query");
    });
  });

  describe("retry policy", () => {
    it("retries a query after a network error", async () => {
      const spy = vi
        .spyOn(globalThis, "fetch")
        .mockRejectedValueOnce(networkError())
        .mockResolvedValueOnce(ok({ ok: true }));
      const promise = shopifyFetch("{ x }");
      await vi.runAllTimersAsync();
      await expect(promise).resolves.toEqual({ ok: true });
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it("retries a query after a timeout and reports a retryable timeout when it persists", async () => {
      const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
        throw timeoutError();
      });
      const promise = shopifyFetch("{ x }");
      const assertion = expect(promise).rejects.toMatchObject({
        message: "Shopify request timed out.",
        retryable: true,
      });
      await vi.runAllTimersAsync();
      await assertion;
      expect(spy).toHaveBeenCalledTimes(3);
    });

    it("never re-sends a mutation that timed out (it may already have been applied)", async () => {
      const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
        throw timeoutError();
      });
      const err = await shopifyFetch(CART_LINES_ADD, { cartId: "c", lines: [] }).catch((e) => e);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(isUnknownOutcomeError(err)).toBe(true);
      expect(err).toMatchObject({
        name: "ShopifyApiError",
        code: UNKNOWN_OUTCOME,
        retryable: false,
      });
    });

    it("never re-sends a mutation after a network error", async () => {
      const spy = vi.spyOn(globalThis, "fetch").mockRejectedValue(networkError());
      const err = await shopifyFetch(CART_LINES_ADD).catch((e) => e);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(isUnknownOutcomeError(err)).toBe(true);
    });

    it("never re-sends a mutation after a 5xx", async () => {
      const spy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => new Response("", { status: 504 }));
      const err = await shopifyFetch(CART_LINES_ADD).catch((e) => e);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(err).toMatchObject({ code: UNKNOWN_OUTCOME, status: 504, retryable: false });
    });

    it("still retries a mutation on HTTP 429 (Shopify did not run it)", async () => {
      const spy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(new Response("", { status: 429 }))
        .mockResolvedValueOnce(ok({ cartLinesAdd: { cart: null } }));
      const promise = shopifyFetch(CART_LINES_ADD);
      await vi.runAllTimersAsync();
      await expect(promise).resolves.toEqual({ cartLinesAdd: { cart: null } });
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it("still retries a mutation on a THROTTLED GraphQL error", async () => {
      const spy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }],
            }),
          ),
        )
        .mockResolvedValueOnce(ok({ done: true }));
      const promise = shopifyFetch(CART_LINES_ADD);
      await vi.runAllTimersAsync();
      await expect(promise).resolves.toEqual({ done: true });
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it("lets callers opt a set-style mutation into retries, or a query out of them", async () => {
      const spy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(new Response("", { status: 503 }))
        .mockResolvedValueOnce(ok({ set: true }));
      const promise = shopifyFetch(CART_LINES_ADD, undefined, { idempotent: true });
      await vi.runAllTimersAsync();
      await expect(promise).resolves.toEqual({ set: true });
      expect(spy).toHaveBeenCalledTimes(2);

      spy.mockReset();
      spy.mockRejectedValue(networkError());
      const err = await shopifyFetch("{ x }", undefined, { idempotent: false }).catch((e) => e);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(isUnknownOutcomeError(err)).toBe(true);
    });
  });

  describe("partial data", () => {
    const denied = (path: (string | number)[]) => ({
      message: "Access denied for quantityAvailable field.",
      path,
      extensions: { code: "ACCESS_DENIED" },
    });
    const partial = (data: unknown, errors: unknown[]) =>
      new Response(JSON.stringify({ data, errors }), { status: 200 });
    const data = { products: { nodes: [{ id: "p1", quantityAvailable: null }] } };

    it("returns data when only nested fields were access-denied and allowPartial is set", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
        partial(data, [denied(["products", "nodes", 0, "quantityAvailable"])]),
      );
      await expect(shopifyFetch("{ x }", undefined, { allowPartial: true })).resolves.toEqual(data);
      await expect(shopifyFetch("{ x }", undefined, { allowPartial: true })).resolves.toEqual(data);
      const deniedWarnings = warn.mock.calls.filter((c) =>
        String(c[0]).includes("quantityAvailable"),
      );
      expect(deniedWarnings.length).toBeLessThanOrEqual(1);
    });

    it("stays strict without allowPartial", async () => {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        partial(data, [denied(["products", "nodes", 0, "quantityAvailable"])]),
      );
      await expect(shopifyFetch("{ x }")).rejects.toMatchObject({ code: "ACCESS_DENIED" });
    });

    it("still throws when the root field itself is denied, data is missing, or other errors exist", async () => {
      const spy = vi.spyOn(globalThis, "fetch");
      spy.mockResolvedValueOnce(partial({ products: null }, [denied(["products"])]));
      await expect(shopifyFetch("{ x }", undefined, { allowPartial: true })).rejects.toThrow();

      spy.mockResolvedValueOnce(partial(null, [denied(["products", "nodes", 0, "tags"])]));
      await expect(shopifyFetch("{ x }", undefined, { allowPartial: true })).rejects.toThrow();

      spy.mockResolvedValueOnce(
        partial(data, [
          denied(["products", "nodes", 0, "quantityAvailable"]),
          {
            message: "Internal error",
            path: ["products"],
            extensions: { code: "INTERNAL_SERVER_ERROR" },
          },
        ]),
      );
      await expect(shopifyFetch("{ x }", undefined, { allowPartial: true })).rejects.toThrow(
        /Internal error/,
      );
    });
  });

  it("throwOnUserErrors joins messages and keeps the first code", () => {
    expect(() => throwOnUserErrors([])).not.toThrow();
    expect(() => throwOnUserErrors(null)).not.toThrow();
    try {
      throwOnUserErrors([
        { message: "a", code: "INVALID" },
        { message: "b", code: "OTHER" },
      ]);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ShopifyApiError);
      expect((err as ShopifyApiError).message).toBe("a; b");
      expect((err as ShopifyApiError).code).toBe("INVALID");
    }
  });
});
