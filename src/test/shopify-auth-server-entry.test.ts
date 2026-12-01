import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import server from "../server.ts";

/** Exercises the custom server entry (src/server.ts) with a mocked network only. */
const fetchFromServer = (url: string, init?: RequestInit) =>
  server.fetch(new Request(url, init), {}, {});

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("server entry: Shopify Email tracking links (/_t/)", () => {
  beforeEach(() => {
    vi.stubEnv("SHOPIFY_STOREFRONT_DOMAIN", "unit-test-store.myshopify.com");
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("bounds the upstream call with a timeout and falls back to the home page when it fires", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });

    const res = await fetchFromServer("https://shop.test/_t/c/v3/abc?x=1");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("https://shop.test/");

    const [target, init] = fetchSpy.mock.calls[0]!;
    expect(String(target)).toBe("https://unit-test-store.myshopify.com/_t/c/v3/abc?x=1");
    expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
    expect((init as RequestInit).redirect).toBe("manual");
  });

  it("still rewrites tracking links that resolve to a password reset", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: "https://shop.test/account/reset/1/token" },
      }),
    );

    const res = await fetchFromServer("https://shop.test/_t/c/v3/reset");
    const location = new URL(res.headers.get("Location")!);
    expect(location.pathname).toBe("/reset-password");
    expect(location.searchParams.get("reset_url")).toBe(
      "https://unit-test-store.myshopify.com/account/reset/1/token",
    );
  });
});

describe("server entry: auth route exceptions", () => {
  beforeEach(() => {
    vi.stubEnv("SHOPIFY_CUSTOMER_ACCOUNT_CLIENT_ID", "client-1");
    vi.stubEnv("SHOPIFY_CUSTOMER_ACCOUNT_REDIRECT_URI", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/.well-known/openid-configuration")) {
        return jsonResponse({
          issuer: "https://shopify.com/authentication/1",
          authorization_endpoint: "https://shopify.com/authentication/1/oauth/authorize",
          token_endpoint: "https://shopify.com/authentication/1/oauth/token",
          end_session_endpoint: "https://shopify.com/authentication/1/logout",
        });
      }
      if (url.endsWith("/.well-known/customer-account-api")) {
        return jsonResponse({ graphql_api: "https://shopify.com/1/account/customer/api/graphql" });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("sends a failing sign-in navigation to /login instead of showing the raw error as JSON", async () => {
    // A weak SESSION_SECRET in production makes the login handler throw.
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SESSION_SECRET", "short");

    const res = await fetchFromServer("https://shop.test/api/auth/login?returnTo=%2Faccount");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/login?error=login_failed");
    expect(res.headers.get("Content-Type") ?? "").not.toContain("application/json");
    expect(await res.text()).not.toContain("SESSION_SECRET");
    // Security headers are still applied to the error response.
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});
