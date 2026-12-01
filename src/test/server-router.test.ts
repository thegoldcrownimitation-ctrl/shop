import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  ssrFetch: vi.fn(),
  handleReset: vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })),
  handleActivate: vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })),
  fetchAllProducts: vi.fn(async () => [{ slug: "kundan-necklace" }]),
  fetchCollections: vi.fn(async () => [{ handle: "festive-edit" }]),
  isShopifyConfigured: true,
}));

vi.mock("@tanstack/react-start/server-entry", () => ({
  default: {
    fetch: mocks.ssrFetch,
  },
}));

vi.mock("@/server/shopify-reset-password", () => ({
  handleCustomerResetPassword: mocks.handleReset,
  handleCustomerActivateAccount: mocks.handleActivate,
}));

vi.mock("@/services/shopify-products", () => ({
  fetchAllShopifyProducts: mocks.fetchAllProducts,
  fetchCollections: mocks.fetchCollections,
}));

vi.mock("@/lib/shopify", () => ({
  get isShopifyConfigured() {
    return mocks.isShopifyConfigured;
  },
}));

import server from "@/server";

describe("server.ts router & hardening", () => {
  beforeEach(() => {
    vi.stubEnv("SHOPIFY_STOREFRONT_DOMAIN", "thegoldcrownimitation.myshopify.com");
    vi.stubEnv("VITE_SITE_URL", "https://www.thegoldcrownjewellery.com");
    mocks.ssrFetch.mockReset();
    mocks.ssrFetch.mockResolvedValue(new Response("<html>ok</html>", { status: 200 }));
    mocks.handleReset.mockClear();
    mocks.handleActivate.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("sets baseline security headers and allows Lovable preview framing via CSP", async () => {
    const res = await server.fetch(new Request("https://www.thegoldcrownjewellery.com/"), {}, {});
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(res.headers.get("X-Frame-Options")).toBeNull();
    expect(res.headers.get("Content-Security-Policy")).toContain("https://lovable.dev");
  });

  it("routes reset-password and activate API endpoints", async () => {
    await server.fetch(
      new Request("https://www.thegoldcrownjewellery.com/api/customer/reset-password", {
        method: "POST",
      }),
      {},
      {},
    );
    expect(mocks.handleReset).toHaveBeenCalledTimes(1);

    await server.fetch(
      new Request("https://www.thegoldcrownjewellery.com/api/customer/activate", {
        method: "POST",
      }),
      {},
      {},
    );
    expect(mocks.handleActivate).toHaveBeenCalledTimes(1);
  });

  it("redirects legacy /account/reset/* and /account/activate/* links to /reset-password", async () => {
    const resetRes = await server.fetch(
      new Request("https://www.thegoldcrownjewellery.com/account/reset/123/tok?a=1"),
      {},
      {},
    );
    expect(resetRes.status).toBe(302);
    expect(resetRes.headers.get("Location")).toBe(
      "https://www.thegoldcrownjewellery.com/reset-password?reset_url=" +
        encodeURIComponent("https://thegoldcrownimitation.myshopify.com/account/reset/123/tok?a=1"),
    );

    const activateRes = await server.fetch(
      new Request("https://www.thegoldcrownjewellery.com/account/activate/456/act-tok"),
      {},
      {},
    );
    expect(activateRes.status).toBe(302);
    expect(activateRes.headers.get("Location")).toBe(
      "https://www.thegoldcrownjewellery.com/reset-password?activation_url=" +
        encodeURIComponent(
          "https://thegoldcrownimitation.myshopify.com/account/activate/456/act-tok",
        ),
    );
  });

  it("redirects Shopify-hosted checkout/order/discount paths with a loop guard", async () => {
    const checkoutRes = await server.fetch(
      new Request("https://www.thegoldcrownjewellery.com/cart/c/abc?key=1"),
      {},
      {},
    );
    expect(checkoutRes.status).toBe(302);
    expect(checkoutRes.headers.get("Location")).toBe(
      "https://thegoldcrownimitation.myshopify.com/cart/c/abc?key=1",
    );

    const orderRes = await server.fetch(
      new Request("https://www.thegoldcrownjewellery.com/orders/12345"),
      {},
      {},
    );
    expect(orderRes.status).toBe(302);
    expect(orderRes.headers.get("Location")).toBe(
      "https://thegoldcrownimitation.myshopify.com/orders/12345",
    );

    // Loop guard: if request host matches storeDomain, do not redirect to itself.
    const sameHostRes = await server.fetch(
      new Request("https://thegoldcrownimitation.myshopify.com/cart/c/abc"),
      {},
      {},
    );
    expect(sameHostRes.status).toBe(200);
    expect(mocks.ssrFetch).toHaveBeenCalledTimes(1);
  });

  it("resolves /_t/* tracking URLs and guards against /_t/* redirect loops", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { Location: "https://thegoldcrownimitation.myshopify.com/account/activate/1/t" },
      }),
    );
    const activateRedirect = await server.fetch(
      new Request("https://www.thegoldcrownjewellery.com/_t/c/v3/xyz"),
      {},
      {},
    );
    expect(activateRedirect.status).toBe(302);
    expect(activateRedirect.headers.get("Location")).toContain("activation_url=");

    // Loop guard when upstream bounces back to /_t/*
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { Location: "https://www.thegoldcrownjewellery.com/_t/c/v3/loop" },
      }),
    );
    const loopRes = await server.fetch(
      new Request("https://www.thegoldcrownjewellery.com/_t/c/v3/loop"),
      {},
      {},
    );
    expect(loopRes.status).toBe(302);
    expect(loopRes.headers.get("Location")).toBe("https://www.thegoldcrownjewellery.com/");
  });

  it("serves /sitemap.xml and /robots.txt", async () => {
    const sitemapRes = await server.fetch(
      new Request("https://www.thegoldcrownjewellery.com/sitemap.xml"),
      {},
      {},
    );
    expect(sitemapRes.status).toBe(200);
    expect(sitemapRes.headers.get("Content-Type")).toContain("application/xml");
    const xml = await sitemapRes.text();
    expect(xml).toContain("https://www.thegoldcrownjewellery.com/shop");
    expect(xml).toContain("https://www.thegoldcrownjewellery.com/collections/festive-edit");
    expect(xml).toContain("https://www.thegoldcrownjewellery.com/products/kundan-necklace");

    const robotsRes = await server.fetch(
      new Request("https://www.thegoldcrownjewellery.com/robots.txt"),
      {},
      {},
    );
    expect(robotsRes.status).toBe(200);
    const robots = await robotsRes.text();
    expect(robots).toContain("Sitemap: https://www.thegoldcrownjewellery.com/sitemap.xml");
    expect(robots).toContain("Disallow: /account");
  });

  it("normalizes h3 swallowed SSR errors and thrown SSR errors to a 500 HTML page", async () => {
    mocks.ssrFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ unhandled: true, message: "HTTPError" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      }),
    );
    const h3Res = await server.fetch(
      new Request("https://www.thegoldcrownjewellery.com/shop"),
      {},
      {},
    );
    expect(h3Res.status).toBe(500);
    expect(h3Res.headers.get("content-type")).toContain("text/html");

    mocks.ssrFetch.mockRejectedValueOnce(new Error("boom"));
    const throwRes = await server.fetch(
      new Request("https://www.thegoldcrownjewellery.com/shop"),
      {},
      {},
    );
    expect(throwRes.status).toBe(500);
    expect(throwRes.headers.get("content-type")).toContain("text/html");
  });
});

