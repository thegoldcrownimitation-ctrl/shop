import crypto from "node:crypto";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  sanitizeReturnTo,
  validateIdToken,
  normalizeCustomer,
  handleAuthLogin,
  handleAuthCallback,
  handleAuthLogout,
  handleAuthSession,
  handleCustomerGraphQLProxy,
  handleAuthStatus,
  authRouteErrorResponse,
} from "../server/shopify-auth";

const ISSUER = "https://shopify.com/authentication/1";
const TOKEN_ENDPOINT = "https://shopify.com/authentication/1/oauth/token";
const END_SESSION_ENDPOINT = "https://shopify.com/authentication/1/logout";
const GRAPHQL_API = "https://shopify.com/1/account/customer/api/2026-10/graphql";
const jwt = (claims: Record<string, unknown>) =>
  `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const setCookies = (res: Response) => res.headers.getSetCookie();

describe("sanitizeReturnTo (open-redirect protection)", () => {
  it("allows same-site paths", () => {
    expect(sanitizeReturnTo("/account?tab=orders")).toBe("/account?tab=orders");
    expect(sanitizeReturnTo("/cart")).toBe("/cart");
  });
  it.each([
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "javascript:alert(1)",
    "evil.example",
    "/ok\nSet-Cookie: x=1",
    "",
    null,
    undefined,
  ])("rejects %j", (value) => {
    expect(sanitizeReturnTo(value as string | null | undefined)).toBe("/account");
  });
});

describe("validateIdToken", () => {
  const now = 1_700_000_000_000;
  const good = { iss: ISSUER, aud: "client-1", exp: now / 1000 + 600, nonce: "n1" };
  const expected = { issuer: ISSUER, audience: "client-1", nonce: "n1" };

  it("accepts a token with matching iss/aud/nonce that has not expired", () => {
    expect(validateIdToken(jwt(good), expected, now)).toBe(true);
    expect(validateIdToken(jwt({ ...good, aud: ["x", "client-1"] }), expected, now)).toBe(true);
  });
  it("rejects wrong issuer, audience, nonce, expired or malformed tokens", () => {
    expect(validateIdToken(jwt({ ...good, iss: "https://evil" }), expected, now)).toBe(false);
    expect(validateIdToken(jwt({ ...good, aud: "other" }), expected, now)).toBe(false);
    expect(validateIdToken(jwt({ ...good, nonce: "replayed" }), expected, now)).toBe(false);
    expect(validateIdToken(jwt({ ...good, exp: now / 1000 - 1 }), expected, now)).toBe(false);
    expect(validateIdToken("garbage", expected, now)).toBe(false);
    expect(validateIdToken(jwt({ ...good, nonce: undefined }), expected, now)).toBe(false);
  });
});

describe("normalizeCustomer", () => {
  it("maps Customer Account API order connections (fulfillments.nodes, statusPageUrl)", () => {
    const customer = normalizeCustomer({
      id: "gid://shopify/Customer/1",
      firstName: "A",
      lastName: "B",
      emailAddress: { emailAddress: "a@b.co" },
      defaultAddress: { id: "addr1", address1: "1 Road", territoryCode: "IN", zoneCode: "GJ" },
      addresses: {
        nodes: [
          { id: "addr1", address1: "1 Road" },
          { id: "addr2", address1: "2 Road" },
        ],
      },
      orders: {
        nodes: [
          {
            id: "o1",
            name: "#1001",
            number: 1001,
            processedAt: "2026-11-01T00:00:00Z",
            cancelledAt: null,
            financialStatus: "PAID",
            statusPageUrl: "https://shop.example/status/1",
            totalPrice: { amount: "2500.0", currencyCode: "INR" },
            lineItems: {
              nodes: [
                {
                  title: "Ring",
                  quantity: 1,
                  totalPrice: { amount: "2500.0", currencyCode: "INR" },
                  image: null,
                },
              ],
            },
            fulfillments: {
              nodes: [
                {
                  status: "SUCCESS",
                  trackingInformation: [{ number: "T1", url: "https://t/1", company: "BlueDart" }],
                },
              ],
            },
          },
          {
            id: "o2",
            name: "#1002",
            number: 1002,
            cancelledAt: "2026-11-02",
            financialStatus: "PENDING",
            totalPrice: { amount: "1", currencyCode: "INR" },
            lineItems: { nodes: [] },
            fulfillments: { nodes: [] },
          },
        ],
      },
    });
    expect(customer.email).toBe("a@b.co");
    expect(customer.addresses.map((a: { isDefault: boolean }) => a.isDefault)).toEqual([
      true,
      false,
    ]);
    const [o1, o2] = customer.orders;
    expect(o1.statusUrl).toBe("https://shop.example/status/1");
    expect(o1.fulfillmentStatus).toBe("SUCCESS");
    expect(o1.successfulFulfillments[0].trackingInfo[0]).toEqual({
      number: "T1",
      url: "https://t/1",
    });
    expect(o2.financialStatus).toBe("CANCELLED");
    expect(o2.fulfillmentStatus).toBe("UNFULFILLED");
  });
});

type UpstreamHandler = (init: RequestInit | undefined) => Response | Promise<Response>;

/** Mocked Shopify upstreams; tests swap in token/profile behaviour. Never hits the network. */
const upstream: {
  discoveryDown: boolean;
  token: UpstreamHandler | undefined;
  graphql: UpstreamHandler | undefined;
} = { discoveryDown: false, token: undefined, graphql: undefined };

function installShopifyFetchMock() {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith("/.well-known/openid-configuration")) {
      if (upstream.discoveryDown) return new Response("unavailable", { status: 503 });
      return jsonResponse({
        issuer: ISSUER,
        authorization_endpoint: "https://shopify.com/authentication/1/oauth/authorize",
        token_endpoint: TOKEN_ENDPOINT,
        end_session_endpoint: END_SESSION_ENDPOINT,
      });
    }
    if (url.endsWith("/.well-known/customer-account-api")) {
      if (upstream.discoveryDown) return new Response("unavailable", { status: 503 });
      return jsonResponse({ graphql_api: GRAPHQL_API });
    }
    if (url === TOKEN_ENDPOINT && upstream.token) return upstream.token(init);
    if (url === GRAPHQL_API && upstream.graphql) return upstream.graphql(init);
    throw new Error(`unexpected fetch ${url}`);
  });
}

const PROFILE = {
  data: {
    customer: {
      id: "gid://shopify/Customer/1",
      firstName: "Asha",
      lastName: "Patel",
      emailAddress: { emailAddress: "asha@example.com" },
      addresses: { nodes: [] },
      orders: { nodes: [] },
    },
  },
};

/**
 * Runs the real login → callback round trip against the mocked token endpoint and returns the
 * sealed session cookie, so later tests exercise genuine seal/unseal + refresh code paths.
 */
async function signIn(
  opts: { expiresIn?: number; refreshToken?: string; accessToken?: string; returnTo?: string } = {},
) {
  const login = await handleAuthLogin(
    new Request(
      `https://shop.test/api/auth/login?returnTo=${encodeURIComponent(opts.returnTo ?? "/account")}`,
    ),
  );
  const authorize = new URL(login.headers.get("Location")!);
  const state = authorize.searchParams.get("state")!;
  const nonce = authorize.searchParams.get("nonce")!;
  const stateCookie = login.headers.get("Set-Cookie")!.split(";")[0]!;

  const tokenRequests: URLSearchParams[] = [];
  upstream.token = (init) => {
    tokenRequests.push(new URLSearchParams(String(init?.body)));
    return jsonResponse({
      access_token: opts.accessToken ?? "at-1",
      refresh_token: opts.refreshToken ?? "rt-1",
      id_token: jwt({
        iss: ISSUER,
        aud: "client-1",
        exp: Math.floor(Date.now() / 1000) + 600,
        nonce,
      }),
      expires_in: opts.expiresIn ?? 7200,
    });
  };

  const callback = await handleAuthCallback(
    new Request(`https://shop.test/api/auth/callback?code=code-1&state=${state}`, {
      headers: { cookie: stateCookie },
    }),
  );
  const cookies = setCookies(callback);
  const sessionCookie = cookies.find((c) => c.startsWith("gc_customer_session="))!.split(";")[0]!;
  upstream.token = undefined;
  return {
    callback,
    cookies,
    sessionCookie,
    tokenRequests,
    codeChallenge: authorize.searchParams.get("code_challenge")!,
  };
}

const sessionRequest = (cookie: string) =>
  new Request("https://shop.test/api/auth/session", {
    headers: { cookie, Accept: "application/json" },
  });

describe("OAuth + session endpoints", () => {
  beforeEach(() => {
    vi.stubEnv("SESSION_SECRET", "x".repeat(40));
    vi.stubEnv("SHOPIFY_CUSTOMER_ACCOUNT_CLIENT_ID", "client-1");
    vi.stubEnv("SHOPIFY_CUSTOMER_ACCOUNT_REDIRECT_URI", "");
    vi.stubEnv("SHOPIFY_CUSTOMER_ACCOUNT_LOGOUT_REDIRECT_URI", "");
    upstream.discoveryDown = false;
    upstream.token = undefined;
    upstream.graphql = undefined;
    installShopifyFetchMock();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("login redirects to Shopify with PKCE S256, state, nonce and sets an encrypted state cookie", async () => {
    const res = await handleAuthLogin(
      new Request("https://shop.test/api/auth/login?returnTo=https://evil.example"),
    );
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("Location")!);
    expect(loc.origin + loc.pathname).toBe("https://shopify.com/authentication/1/oauth/authorize");
    expect(loc.searchParams.get("code_challenge_method")).toBe("S256");
    expect(loc.searchParams.get("code_challenge")).toBeTruthy();
    expect(loc.searchParams.get("state")).toBeTruthy();
    expect(loc.searchParams.get("nonce")).toBeTruthy();
    expect(loc.searchParams.get("scope")).toContain("customer-account-api:full");
    expect(loc.searchParams.get("redirect_uri")).toBe("https://shop.test/api/auth/callback");
    const cookie = res.headers.get("Set-Cookie")!;
    expect(cookie).toMatch(/^gc_auth_state=/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    // payload is encrypted, so the verifier / state must not appear in plain text
    expect(decodeURIComponent(cookie)).not.toContain(loc.searchParams.get("state")!);
  });

  it("login redirects to /login with an error code (no raw JSON) when the client id is missing", async () => {
    vi.stubEnv("SHOPIFY_CUSTOMER_ACCOUNT_CLIENT_ID", "");
    vi.stubEnv("VITE_SHOPIFY_CUSTOMER_ACCOUNT_CLIENT_ID", "");
    const res = await handleAuthLogin(new Request("https://shop.test/api/auth/login"));
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toContain("/login?error=customer_accounts_not_configured");
  });

  it("callback rejects a missing, forged or mismatched state cookie", async () => {
    const noCookie = await handleAuthCallback(
      new Request("https://shop.test/api/auth/callback?code=c&state=s"),
    );
    expect(noCookie.headers.get("Location")).toContain("error=state_expired");

    const forged = await handleAuthCallback(
      new Request("https://shop.test/api/auth/callback?code=c&state=s", {
        headers: { cookie: "gc_auth_state=forged-value" },
      }),
    );
    expect(forged.headers.get("Location")).toContain("error=invalid_state_signature");

    // real state cookie from /login, but a different `state` in the callback URL
    const login = await handleAuthLogin(new Request("https://shop.test/api/auth/login"));
    const cookie = login.headers.get("Set-Cookie")!.split(";")[0]!;
    const mismatch = await handleAuthCallback(
      new Request("https://shop.test/api/auth/callback?code=c&state=attacker", {
        headers: { cookie },
      }),
    );
    expect(mismatch.headers.get("Location")).toContain("error=state_mismatch");
  });

  it("callback does not echo provider-supplied error text into the redirect", async () => {
    const res = await handleAuthCallback(
      new Request(
        "https://shop.test/api/auth/callback?error=server_error&error_description=%3Cscript%3E",
      ),
    );
    expect(res.headers.get("Location")).toBe("/login?error=login_failed");
  });

  it("logout requires POST from the same origin", async () => {
    const get = await handleAuthLogout(new Request("https://shop.test/api/auth/logout"));
    expect(get.status).toBe(405);
    const cross = await handleAuthLogout(
      new Request("https://shop.test/api/auth/logout", {
        method: "POST",
        headers: { Origin: "https://evil.example" },
      }),
    );
    expect(cross.status).toBe(403);
  });

  it("customer GraphQL proxy rejects cross-origin, GET and unauthenticated calls", async () => {
    expect(
      (await handleCustomerGraphQLProxy(new Request("https://shop.test/api/auth/graphql"))).status,
    ).toBe(405);
    const cross = await handleCustomerGraphQLProxy(
      new Request("https://shop.test/api/auth/graphql", {
        method: "POST",
        headers: { Origin: "https://evil.example" },
        body: "{}",
      }),
    );
    expect(cross.status).toBe(403);
    const anon = await handleCustomerGraphQLProxy(
      new Request("https://shop.test/api/auth/graphql", {
        method: "POST",
        headers: { Origin: "https://shop.test" },
        body: "{}",
      }),
    );
    expect(anon.status).toBe(401);
  });

  it("status endpoint does not leak any part of the client id", async () => {
    const body = await handleAuthStatus().text();
    expect(body).not.toContain("client-1");
    expect(body).not.toContain("clien");
  });

  it("production refuses to run without a strong SESSION_SECRET", async () => {
    vi.stubEnv("SESSION_SECRET", "short");
    vi.stubEnv("NODE_ENV", "production");
    await expect(handleAuthLogin(new Request("https://shop.test/api/auth/login"))).rejects.toThrow(
      /SESSION_SECRET/,
    );
  });

  describe("callback round trip", () => {
    it("exchanges the code with the PKCE verifier, seals the session and returns to returnTo", async () => {
      const { callback, cookies, sessionCookie, tokenRequests, codeChallenge } = await signIn({
        returnTo: "/cart",
        accessToken: "at-roundtrip",
        refreshToken: "rt-roundtrip",
      });

      expect(callback.status).toBe(302);
      expect(callback.headers.get("Location")).toBe("/cart");

      const exchange = tokenRequests[0]!;
      expect(exchange.get("grant_type")).toBe("authorization_code");
      expect(exchange.get("code")).toBe("code-1");
      expect(exchange.get("redirect_uri")).toBe("https://shop.test/api/auth/callback");
      const verifier = exchange.get("code_verifier")!;
      expect(crypto.createHash("sha256").update(verifier).digest("base64url")).toBe(codeChallenge);

      const session = cookies.find((c) => c.startsWith("gc_customer_session="))!;
      expect(session).toContain("HttpOnly");
      expect(session).toContain("Secure");
      expect(session).toContain(`Max-Age=${30 * 24 * 60 * 60}`);
      expect(decodeURIComponent(sessionCookie)).not.toContain("at-roundtrip");
      expect(cookies.some((c) => c.startsWith("gc_auth_state=;") && c.includes("Max-Age=0"))).toBe(
        true,
      );

      // The sealed cookie unseals on the next request and authorises the profile query.
      const authHeaders: string[] = [];
      upstream.graphql = (init) => {
        authHeaders.push(new Headers(init?.headers).get("Authorization") ?? "");
        return jsonResponse(PROFILE);
      };
      const res = await handleAuthSession(sessionRequest(sessionCookie));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.authenticated).toBe(true);
      expect(body.customer.email).toBe("asha@example.com");
      expect(authHeaders).toEqual(["at-roundtrip"]);
    });
  });

  describe("token refresh", () => {
    it("keeps the session and reports 503 (not signed out) when Shopify's token endpoint returns 5xx", async () => {
      const { sessionCookie } = await signIn({ expiresIn: 30, refreshToken: "rt-503" });
      upstream.token = () => new Response("busy", { status: 503 });

      const res = await handleAuthSession(sessionRequest(sessionCookie));
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({
        authenticated: true,
        customer: null,
        error: "session_refresh_unavailable",
      });
      expect(setCookies(res)).toEqual([]);
    });

    it("keeps the session and reports 503 when the refresh call throws (timeout / network)", async () => {
      const { sessionCookie } = await signIn({ expiresIn: 30, refreshToken: "rt-throw" });
      upstream.token = () => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      };

      const res = await handleAuthSession(sessionRequest(sessionCookie));
      expect(res.status).toBe(503);
      expect((await res.json()).authenticated).toBe(true);
      expect(setCookies(res)).toEqual([]);
    });

    it("clears the session when Shopify rejects the refresh token (4xx)", async () => {
      const { sessionCookie } = await signIn({ expiresIn: 30, refreshToken: "rt-400" });
      upstream.token = () => jsonResponse({ error: "invalid_grant" }, 400);

      const res = await handleAuthSession(sessionRequest(sessionCookie));
      expect(res.status).toBe(200);
      expect((await res.json()).authenticated).toBe(false);
      expect(setCookies(res).some((c) => /^gc_customer_session=;.*Max-Age=0/.test(c))).toBe(true);
    });

    it("rotates the session once for concurrent requests and uses the new access token", async () => {
      const { sessionCookie } = await signIn({ expiresIn: 30, refreshToken: "rt-dedupe" });
      let refreshCalls = 0;
      upstream.token = async (init) => {
        refreshCalls += 1;
        expect(new URLSearchParams(String(init?.body)).get("refresh_token")).toBe("rt-dedupe");
        await new Promise((resolve) => setTimeout(resolve, 5));
        return jsonResponse({ access_token: "at-new", refresh_token: "rt-new", expires_in: 7200 });
      };
      const authHeaders: string[] = [];
      upstream.graphql = (init) => {
        authHeaders.push(new Headers(init?.headers).get("Authorization") ?? "");
        return jsonResponse(PROFILE);
      };

      const [a, b] = await Promise.all([
        handleAuthSession(sessionRequest(sessionCookie)),
        handleAuthSession(sessionRequest(sessionCookie)),
      ]);
      expect(refreshCalls).toBe(1);
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
      expect(authHeaders).toEqual(["at-new", "at-new"]);
      expect(setCookies(a)[0]).toMatch(/^gc_customer_session=.+Max-Age=2592000/);
    });

    it("customer GraphQL proxy answers 503 (retry) instead of 401 (sign in) on a transient refresh failure", async () => {
      const { sessionCookie } = await signIn({ expiresIn: 30, refreshToken: "rt-proxy" });
      upstream.token = () => new Response("busy", { status: 502 });

      const res = await handleCustomerGraphQLProxy(
        new Request("https://shop.test/api/auth/graphql", {
          method: "POST",
          headers: { Origin: "https://shop.test", cookie: sessionCookie },
          body: JSON.stringify({ query: "{ customer { id } }" }),
        }),
      );
      expect(res.status).toBe(503);
      expect(setCookies(res)).toEqual([]);
    });
  });

  describe("session profile", () => {
    it("signs out (clears the cookie) when Shopify says the access token is invalid", async () => {
      const { sessionCookie } = await signIn({ refreshToken: "rt-profile-401" });
      upstream.graphql = () => new Response("unauthorized", { status: 401 });

      const res = await handleAuthSession(sessionRequest(sessionCookie));
      expect(res.status).toBe(200);
      expect((await res.json()).authenticated).toBe(false);
      expect(setCookies(res).some((c) => /^gc_customer_session=;.*Max-Age=0/.test(c))).toBe(true);
    });

    it("reports profile_unavailable with 503 and keeps the session when the profile call fails", async () => {
      const { sessionCookie } = await signIn({ refreshToken: "rt-profile-503" });
      upstream.graphql = () => new Response("down", { status: 503 });

      const res = await handleAuthSession(sessionRequest(sessionCookie));
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({
        authenticated: true,
        customer: null,
        error: "profile_unavailable",
      });
      expect(setCookies(res)).toEqual([]);
    });

    it("is a plain signed-out 200 without a cookie", async () => {
      const res = await handleAuthSession(new Request("https://shop.test/api/auth/session"));
      expect(res.status).toBe(200);
      expect((await res.json()).authenticated).toBe(false);
    });
  });

  describe("logout", () => {
    const logoutRequest = (cookie?: string) =>
      new Request("https://shop.test/api/auth/logout", {
        method: "POST",
        headers: {
          Accept: "application/json",
          Origin: "https://shop.test",
          ...(cookie ? { cookie } : {}),
        },
      });

    it("sends a signed-in customer to Shopify's end-session endpoint with id_token_hint", async () => {
      const { sessionCookie } = await signIn({ refreshToken: "rt-logout" });
      const res = await handleAuthLogout(logoutRequest(sessionCookie));
      expect(res.status).toBe(200);
      const { logoutUrl } = await res.json();
      const url = new URL(logoutUrl);
      expect(`${url.origin}${url.pathname}`).toBe(END_SESSION_ENDPOINT);
      expect(url.searchParams.get("id_token_hint")).toBeTruthy();
      expect(url.searchParams.get("post_logout_redirect_uri")).toBe("https://shop.test/");
      const cookies = setCookies(res);
      expect(cookies.some((c) => /^gc_customer_session=;.*Max-Age=0/.test(c))).toBe(true);
      expect(cookies.some((c) => /^gc_auth_state=;.*Max-Age=0/.test(c))).toBe(true);
    });

    it("skips Shopify's end-session endpoint when there is no id_token to hint with", async () => {
      const res = await handleAuthLogout(logoutRequest("gc_customer_session=unreadable"));
      expect(res.status).toBe(200);
      expect((await res.json()).logoutUrl).toBe("https://shop.test/");
      expect(setCookies(res).some((c) => /^gc_customer_session=;.*Max-Age=0/.test(c))).toBe(true);
    });

    it("uses the configured post-logout URL and redirects non-JSON callers", async () => {
      vi.stubEnv("SHOPIFY_CUSTOMER_ACCOUNT_LOGOUT_REDIRECT_URI", "https://www.shop.test/bye");
      const res = await handleAuthLogout(
        new Request("https://shop.test/api/auth/logout", {
          method: "POST",
          headers: { Origin: "https://shop.test" },
        }),
      );
      expect(res.status).toBe(302);
      expect(res.headers.get("Location")).toBe("https://www.shop.test/bye");
    });

    it("still clears the session cookie when Shopify discovery fails (cold cache)", async () => {
      const { sessionCookie } = await signIn({ refreshToken: "rt-logout-down" });
      // A fresh module instance has an empty discovery cache, like a new serverless instance.
      vi.resetModules();
      const fresh = await import("../server/shopify-auth");
      upstream.discoveryDown = true;

      const res = await fresh.handleAuthLogout(logoutRequest(sessionCookie));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual({ success: true, logoutUrl: "https://shop.test/" });
      const cookies = setCookies(res);
      expect(cookies.some((c) => /^gc_customer_session=;.*Max-Age=0/.test(c))).toBe(true);
      expect(cookies.some((c) => /^gc_auth_state=;.*Max-Age=0/.test(c))).toBe(true);
    });
  });

  describe("canonical callback host", () => {
    beforeEach(() => {
      vi.stubEnv(
        "SHOPIFY_CUSTOMER_ACCOUNT_REDIRECT_URI",
        "https://www.shop.test/api/auth/callback",
      );
    });

    it("bounces sign-in to the callback's host before setting the host-only state cookie", async () => {
      const res = await handleAuthLogin(
        new Request("https://shop.test/api/auth/register?returnTo=%2Fcart"),
        true,
      );
      expect(res.status).toBe(302);
      const next = new URL(res.headers.get("Location")!);
      expect(next.origin).toBe("https://www.shop.test");
      expect(next.pathname).toBe("/api/auth/register");
      expect(next.searchParams.get("returnTo")).toBe("/cart");
      expect(next.searchParams.get("gc_canonical")).toBe("1");
      expect(res.headers.get("Set-Cookie")).toBeNull();
    });

    it("starts the OAuth flow normally on the callback's host", async () => {
      const res = await handleAuthLogin(
        new Request("https://www.shop.test/api/auth/login?returnTo=%2Fcart&gc_canonical=1"),
      );
      const authorize = new URL(res.headers.get("Location")!);
      expect(authorize.host).toBe("shopify.com");
      expect(authorize.searchParams.get("redirect_uri")).toBe(
        "https://www.shop.test/api/auth/callback",
      );
      expect(res.headers.get("Set-Cookie")).toMatch(/^gc_auth_state=/);
    });

    it("does not loop when an edge redirect sends the browser back to the other host", async () => {
      const res = await handleAuthLogin(
        new Request("https://shop.test/api/auth/login?gc_canonical=1"),
      );
      expect(new URL(res.headers.get("Location")!).host).toBe("shopify.com");
    });
  });

  describe("authRouteErrorResponse", () => {
    const secretError = new Error(
      "SESSION_SECRET must be set to a random string of at least 32 characters.",
    );

    it.each(["/api/auth/login", "/api/auth/register", "/api/auth/callback"])(
      "sends GET %s navigations to /login with a stable error code",
      async (path) => {
        const res = authRouteErrorResponse(new Request(`https://shop.test${path}`), secretError);
        expect(res.status).toBe(302);
        expect(res.headers.get("Location")).toBe("/login?error=login_failed");
        expect(await res.text()).not.toContain("SESSION_SECRET");
      },
    );

    it("returns a generic JSON error for fetch endpoints without the raw message", async () => {
      const res = authRouteErrorResponse(
        new Request("https://shop.test/api/auth/logout", { method: "POST" }),
        secretError,
      );
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ error: "internal_error" });
      expect(text).not.toContain("SESSION_SECRET");
    });
  });
});
