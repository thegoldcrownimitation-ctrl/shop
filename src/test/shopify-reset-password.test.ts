import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  validateAndNormalizeResetUrl,
  validateAndNormalizeActivationUrl,
  handleCustomerResetPassword,
  handleCustomerActivateAccount,
  getClientIp,
} from "@/server/shopify-reset-password";

const RESET_URL = "https://thegoldcrownimitation.myshopify.com/account/reset/123/abc";
const ENDPOINT = "https://thegoldcrownimitation.myshopify.com/api/2026-10/graphql.json";

let ipCounter = 0;
/** Each test uses its own client address so the per-IP limiter never couples tests. */
const nextIp = () => `203.0.113.${++ipCounter}`;

function resetRequest(
  body: unknown,
  headers: Record<string, string> = { "x-real-ip": nextIp() },
): Request {
  return new Request("https://thegoldcrownjewellery.com/api/customer/reset-password", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("Shopify Reset Password Backend Security", () => {
  describe("validateAndNormalizeResetUrl", () => {
    it("accepts valid Shopify reset URLs on myshopify domain", () => {
      const url =
        "https://thegoldcrownimitation.myshopify.com/account/reset/102462390644/abcdef123456";
      const result = validateAndNormalizeResetUrl(url);
      expect(result.valid).toBe(true);
      expect(result.normalizedUrl).toBe(url);
    });

    it("accepts valid Shopify reset URLs on custom domain and normalizes to canonical store", () => {
      const url =
        "https://thegoldcrownjewellery.com/account/reset/102462390644/abcdef123456?key=val";
      const result = validateAndNormalizeResetUrl(url);
      expect(result.valid).toBe(true);
      expect(result.normalizedUrl).toContain("/account/reset/102462390644/abcdef123456?key=val");
      expect(result.normalizedUrl).toMatch(/^https:\/\//);
    });

    it("rejects non-HTTPS URLs", () => {
      const url = "http://thegoldcrownimitation.myshopify.com/account/reset/123/abc";
      const result = validateAndNormalizeResetUrl(url);
      expect(result.valid).toBe(false);
      expect(result.error).toContain("HTTPS");
    });

    it("rejects untrusted domains (SSRF protection)", () => {
      const url = "https://malicious-site.com/account/reset/123/abc";
      const result = validateAndNormalizeResetUrl(url);
      expect(result.valid).toBe(false);
      expect(result.error).toContain("Invalid reset URL domain");
    });

    it("rejects invalid pathnames", () => {
      const url = "https://thegoldcrownimitation.myshopify.com/admin/auth/login";
      const result = validateAndNormalizeResetUrl(url);
      expect(result.valid).toBe(false);
      expect(result.error).toContain("Invalid password reset path");
    });

    it("rejects empty or malformed strings", () => {
      expect(validateAndNormalizeResetUrl("").valid).toBe(false);
      expect(validateAndNormalizeResetUrl("not-a-url").valid).toBe(false);
    });
  });

  describe("handleCustomerResetPassword request validation", () => {
    it("rejects non-POST HTTP methods", async () => {
      const req = new Request("https://thegoldcrownjewellery.com/api/customer/reset-password", {
        method: "GET",
      });
      const res = await handleCustomerResetPassword(req);
      expect(res.status).toBe(405);
    });

    it("rejects empty password", async () => {
      const req = new Request("https://thegoldcrownjewellery.com/api/customer/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          resetUrl: "https://thegoldcrownimitation.myshopify.com/account/reset/123/abc",
          password: "",
        }),
      });
      const res = await handleCustomerResetPassword(req);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain("Password is required");
    });

    it("rejects password shorter than 5 characters", async () => {
      const req = new Request("https://thegoldcrownjewellery.com/api/customer/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          resetUrl: "https://thegoldcrownimitation.myshopify.com/account/reset/123/abc",
          password: "1234",
        }),
      });
      const res = await handleCustomerResetPassword(req);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain("at least 5 characters");
    });

    it("rejects missing resetUrl", async () => {
      const req = new Request("https://thegoldcrownjewellery.com/api/customer/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          password: "ValidPassword123!",
        }),
      });
      const res = await handleCustomerResetPassword(req);
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain("missing or invalid");
    });
  });
  describe("handleCustomerResetPassword against Shopify (mocked)", () => {
    let fetchMock: ReturnType<typeof vi.fn>;
    let shopifyReply: () => Response | Promise<Response>;

    beforeEach(() => {
      vi.stubEnv("SHOPIFY_STOREFRONT_DOMAIN", "");
      vi.stubEnv("VITE_SHOPIFY_STORE_DOMAIN", "");
      vi.stubEnv("SHOPIFY_STOREFRONT_ACCESS_TOKEN", "public-token");
      vi.stubEnv("SHOPIFY_STOREFRONT_PRIVATE_TOKEN", "");
      vi.stubEnv("VERCEL", "");
      shopifyReply = () =>
        jsonResponse({
          data: {
            customerResetByUrl: {
              customer: { id: "gid://shopify/Customer/1" },
              customerAccessToken: { accessToken: "t", expiresAt: "2027-01-01" },
              customerUserErrors: [],
            },
          },
        });
      fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) !== ENDPOINT) throw new Error(`unexpected fetch ${String(input)}`);
        return shopifyReply();
      });
      vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock as unknown as typeof fetch);
      vi.spyOn(console, "error").mockImplementation(() => {});
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    const sentHeaders = () => new Headers((fetchMock.mock.calls[0]![1] as RequestInit).headers);

    it("resets the password and calls Shopify with a timeout signal and the public token", async () => {
      const res = await handleCustomerResetPassword(
        resetRequest({ resetUrl: RESET_URL, password: "NewPassword1" }),
      );
      expect(res.status).toBe(200);
      expect((await res.json()).ok).toBe(true);

      const init = fetchMock.mock.calls[0]![1] as RequestInit;
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(sentHeaders().get("X-Shopify-Storefront-Access-Token")).toBe("public-token");
      expect(sentHeaders().has("Shopify-Storefront-Buyer-IP")).toBe(false);
      expect(JSON.parse(String(init.body)).variables).toEqual({
        resetUrl: RESET_URL,
        password: "NewPassword1",
      });
    });

    it("uses the server-only private token and forwards the buyer IP when configured", async () => {
      vi.stubEnv("SHOPIFY_STOREFRONT_PRIVATE_TOKEN", "shpat_private");
      const res = await handleCustomerResetPassword(
        resetRequest(
          { resetUrl: RESET_URL, password: "NewPassword1" },
          { "x-real-ip": "198.51.100.77" },
        ),
      );
      expect(res.status).toBe(200);
      expect(sentHeaders().get("Shopify-Storefront-Private-Token")).toBe("shpat_private");
      expect(sentHeaders().get("Shopify-Storefront-Buyer-IP")).toBe("198.51.100.77");
      expect(sentHeaders().has("X-Shopify-Storefront-Access-Token")).toBe(false);
    });

    it("returns 503 without calling Shopify when no Storefront token is configured", async () => {
      vi.stubEnv("SHOPIFY_STOREFRONT_ACCESS_TOKEN", "");
      vi.stubEnv("VITE_SHOPIFY_STOREFRONT_TOKEN", "");
      const res = await handleCustomerResetPassword(
        resetRequest({ resetUrl: RESET_URL, password: "NewPassword1" }),
      );
      expect(res.status).toBe(503);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
      ["EXPIRED", "Token expired", "LINK_EXPIRED_OR_INVALID"],
      ["INVALID", "Reset URL is invalid", "LINK_EXPIRED_OR_INVALID"],
      ["PASSWORD_TOO_SHORT", "Password is too short", "PASSWORD_TOO_SHORT"],
    ])("maps customerUserErrors %s to a stable code", async (code, message, expected) => {
      shopifyReply = () =>
        jsonResponse({
          data: {
            customerResetByUrl: {
              customer: null,
              customerAccessToken: null,
              customerUserErrors: [{ code, field: ["password"], message }],
            },
          },
        });
      const res = await handleCustomerResetPassword(
        resetRequest({ resetUrl: RESET_URL, password: "NewPassword1" }),
      );
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe(expected);
    });

    it("maps a top-level 'Unidentified customer' error to an expired-link message", async () => {
      shopifyReply = () => jsonResponse({ errors: [{ message: "Unidentified customer" }] });
      const res = await handleCustomerResetPassword(
        resetRequest({ resetUrl: RESET_URL, password: "NewPassword1" }),
      );
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("LINK_EXPIRED_OR_INVALID");
    });

    it("maps a Shopify HTTP error to 502 with a friendly message", async () => {
      shopifyReply = () => new Response("oops", { status: 500 });
      const res = await handleCustomerResetPassword(
        resetRequest({ resetUrl: RESET_URL, password: "NewPassword1" }),
      );
      expect(res.status).toBe(502);
      expect((await res.json()).error).toMatch(/try again/i);
    });

    it("maps an upstream timeout to 504 with the friendly retry message", async () => {
      shopifyReply = () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      };
      const res = await handleCustomerResetPassword(
        resetRequest({ resetUrl: RESET_URL, password: "NewPassword1" }),
      );
      expect(res.status).toBe(504);
      const body = await res.json();
      expect(body.ok).toBe(false);
      expect(body.error).toBe("A network or server error occurred. Please try again in a moment.");
    });

    it("normalizes custom-domain links to the currently configured store domain", () => {
      vi.stubEnv("SHOPIFY_STOREFRONT_DOMAIN", "other-store.myshopify.com");
      const result = validateAndNormalizeResetUrl(
        "https://thegoldcrownjewellery.com/account/reset/1/token",
      );
      expect(result.normalizedUrl).toBe("https://other-store.myshopify.com/account/reset/1/token");
    });

    it("validates and activates legacy account activation links", async () => {
      const activationUrl = "https://thegoldcrownimitation.myshopify.com/account/activate/123/tok";
      expect(validateAndNormalizeActivationUrl(activationUrl)).toEqual({
        valid: true,
        normalizedUrl: activationUrl,
      });
      expect(
        validateAndNormalizeActivationUrl("https://thegoldcrownimitation.myshopify.com/account/reset/1/t")
          .valid,
      ).toBe(false);

      shopifyReply = () =>
        jsonResponse({
          data: {
            customerActivateByUrl: {
              customer: { id: "gid://shopify/Customer/1" },
              customerAccessToken: { accessToken: "t", expiresAt: "2027-01-01" },
              customerUserErrors: [],
            },
          },
        });
      const req = new Request("https://thegoldcrownjewellery.com/api/customer/activate", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-real-ip": nextIp() },
        body: JSON.stringify({ activationUrl, password: "NewPassword1" }),
      });
      const res = await handleCustomerActivateAccount(req);
      expect(res.status).toBe(200);
      expect((await res.json()).ok).toBe(true);
    });
  });

  describe("rate limiting", () => {
    beforeEach(() => {
      vi.stubEnv("VERCEL", "");
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    // An empty JSON body is rejected after the limiter runs, so no Shopify call is needed.
    const burst = async (headers: () => Record<string, string>, count: number) => {
      const statuses: number[] = [];
      for (let i = 0; i < count; i++) {
        statuses.push((await handleCustomerResetPassword(resetRequest({}, headers()))).status);
      }
      return statuses;
    };

    it("allows 10 requests per minute per client, then answers 429", async () => {
      const ip = nextIp();
      const statuses = await burst(() => ({ "x-real-ip": ip }), 11);
      expect(statuses.slice(0, 10).every((s) => s === 400)).toBe(true);
      expect(statuses[10]).toBe(429);
      // A different client is unaffected.
      expect((await burst(() => ({ "x-real-ip": nextIp() }), 1))[0]).toBe(400);
    });

    it("can't be bypassed by rotating the client-supplied first X-Forwarded-For hop", async () => {
      const proxyHop = nextIp();
      let n = 0;
      const statuses = await burst(() => ({ "x-forwarded-for": `10.9.${++n}.1, ${proxyHop}` }), 11);
      expect(statuses[10]).toBe(429);
    });

    it("prefers the platform-set client address headers", () => {
      const req = (headers: Record<string, string>) =>
        new Request("https://shop.test/api/customer/reset-password", { headers });
      expect(
        getClientIp(req({ "cf-connecting-ip": "1.1.1.1", "x-forwarded-for": "9.9.9.9" })),
      ).toBe("1.1.1.1");
      expect(getClientIp(req({ "x-forwarded-for": "6.6.6.6, 2.2.2.2" }))).toBe("2.2.2.2");
      expect(getClientIp(req({}))).toBeNull();

      vi.stubEnv("VERCEL", "1");
      expect(
        getClientIp(req({ "x-vercel-forwarded-for": "3.3.3.3", "cf-connecting-ip": "4.4.4.4" })),
      ).toBe("3.3.3.3");
    });

    it("does not start a module-scope timer on import (lazy pruning instead)", async () => {
      const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
      vi.resetModules();
      await import("@/server/shopify-reset-password");
      expect(setIntervalSpy).not.toHaveBeenCalled();
    });
  });
});
