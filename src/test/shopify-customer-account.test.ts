import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from "vitest";
import {
  getDiscoveryConfig,
  createSetCookieHeader,
  handleAuthStatus,
  handleAuthLogout,
} from "../server/shopify-auth";
import {
  fetchCurrentSession,
  customerAccountGraphQL,
  createAccountAddress,
  updateAccountAddress,
  SessionExpiredError,
  toTerritoryCode,
  toZoneCode,
} from "../services/shopify-customer-account";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * Every test in this file runs against a mocked fetch: unit tests must never call the real
 * Shopify store (offline/sandboxed CI, Shopify incidents). Live checks live in
 * shopify-live.test.ts.
 */
let fetchMock: MockInstance<typeof fetch>;
let respond: (url: string, init?: RequestInit) => Response | Promise<Response>;

beforeEach(() => {
  respond = (url) => {
    throw new Error(`unexpected fetch ${url}`);
  };
  fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => respond(String(input), init));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Shopify Customer Account API & Auth Tests (server)", () => {
  it("resolves OpenID and Customer Account discovery endpoints from the store domain", async () => {
    vi.stubEnv("SHOPIFY_STOREFRONT_DOMAIN", "unit-test-store.myshopify.com");
    respond = (url) => {
      if (url === "https://unit-test-store.myshopify.com/.well-known/openid-configuration") {
        return jsonResponse({
          issuer: "https://shopify.com/authentication/9",
          authorization_endpoint: "https://shopify.com/authentication/9/oauth/authorize",
          token_endpoint: "https://shopify.com/authentication/9/oauth/token",
          end_session_endpoint: "https://shopify.com/authentication/9/logout",
        });
      }
      if (url === "https://unit-test-store.myshopify.com/.well-known/customer-account-api") {
        return jsonResponse({ graphql_api: "https://shopify.com/9/account/customer/api/graphql" });
      }
      throw new Error(`unexpected fetch ${url}`);
    };

    const config = await getDiscoveryConfig();
    expect(config.openid.authorization_endpoint).toContain("oauth/authorize");
    expect(config.openid.token_endpoint).toContain("oauth/token");
    expect(config.openid.end_session_endpoint).toContain("logout");
    expect(config.customerAccount.graphql_api).toContain("graphql");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) {
      expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("creates secure HttpOnly SameSite cookie headers", () => {
    const header = createSetCookieHeader("test_session", "secret_value", {
      maxAge: 3600,
      httpOnly: true,
      sameSite: "Lax",
    });
    expect(header).toContain("test_session=secret_value");
    expect(header).toContain("HttpOnly");
    expect(header).toContain("Secure");
    expect(header).toContain("SameSite=Lax");
    expect(header).toContain("Max-Age=3600");
  });

  it("returns auth status without throwing", () => {
    const res = handleAuthStatus();
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/json");
  });

  it("handles logout without a session: clears cookies and returns to the store (no Shopify call)", async () => {
    const req = new Request("https://thegoldcrownjewellery.com/api/auth/logout", {
      method: "POST",
      headers: { Accept: "application/json", Origin: "https://thegoldcrownjewellery.com" },
    });
    const res = await handleAuthLogout(req);
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("Set-Cookie");
    expect(setCookie).toContain("gc_customer_session=");
    expect(setCookie).toContain("Max-Age=0");
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.logoutUrl).toBe("https://thegoldcrownjewellery.com/");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("fetchCurrentSession", () => {
  it("keeps 'signed in' when the server reports a temporary profile failure (503)", async () => {
    respond = () =>
      jsonResponse(
        {
          authenticated: true,
          customer: null,
          error: "profile_unavailable",
          configured: true,
          storeDomain: "s.myshopify.com",
        },
        503,
      );
    await expect(fetchCurrentSession()).resolves.toEqual({
      authenticated: true,
      customer: null,
      configured: true,
      storeDomain: "s.myshopify.com",
      error: "profile_unavailable",
    });
  });

  it("keeps 'signed in' on a 502 token-refresh failure and does not flip configured off", async () => {
    respond = () =>
      jsonResponse(
        {
          authenticated: true,
          customer: null,
          configured: true,
          error: "session_refresh_unavailable",
        },
        502,
      );
    const session = await fetchCurrentSession();
    expect(session.authenticated).toBe(true);
    expect(session.customer).toBeNull();
    expect(session.configured).toBe(true);
    expect(session.error).toBe("session_refresh_unavailable");
  });

  it("passes a normal signed-out response through", async () => {
    respond = () => jsonResponse({ authenticated: false, customer: null, configured: true });
    await expect(fetchCurrentSession()).resolves.toEqual({
      authenticated: false,
      customer: null,
      configured: true,
    });
  });

  it("reports signed out with an error code on network failure or an unreadable body", async () => {
    respond = () => {
      throw new TypeError("Failed to fetch");
    };
    await expect(fetchCurrentSession()).resolves.toMatchObject({
      authenticated: false,
      configured: false,
      error: "network_error",
    });

    respond = () => new Response("<html>gateway</html>", { status: 500 });
    await expect(fetchCurrentSession()).resolves.toMatchObject({
      authenticated: false,
      error: "session_unavailable",
    });
  });
});

describe("customerAccountGraphQL", () => {
  it("throws SessionExpiredError on 401 instead of a raw status/body message", async () => {
    respond = () => jsonResponse({ errors: [{ message: "Unauthorized. Please log in." }] }, 401);
    const err = await customerAccountGraphQL("{ customer { id } }").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SessionExpiredError);
    expect((err as Error).message).not.toContain("401");
    expect((err as Error).message).not.toContain("{");
  });

  it.each([502, 503, 500])("maps HTTP %i to a friendly retry message", async (status) => {
    respond = () => jsonResponse({ errors: [{ message: "Shopify is unreachable" }] }, status);
    const err = (await customerAccountGraphQL("{ customer { id } }").catch(
      (e: unknown) => e,
    )) as Error;
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(SessionExpiredError);
    expect(err.message).toMatch(/try again/i);
    expect(err.message).not.toContain(String(status));
    expect(err.message).not.toContain("{");
  });

  it("hides developer-facing GraphQL errors from the customer", async () => {
    respond = () =>
      jsonResponse({
        errors: [
          { message: "Variable $address of type CustomerAddressInput! was provided invalid value" },
        ],
      });
    await expect(customerAccountGraphQL("mutation { x }")).rejects.toThrow(
      "We couldn't update your account. Please try again.",
    );
  });

  it("throws a clear error (not a TypeError in the caller) when data is null", async () => {
    respond = () => jsonResponse({ data: null });
    await expect(customerAccountGraphQL("{ customer { id } }")).rejects.toThrow(
      "We couldn't update your account. Please try again.",
    );
  });

  it("reports a connection problem when the request itself fails", async () => {
    respond = () => {
      throw new TypeError("Failed to fetch");
    };
    await expect(customerAccountGraphQL("{ customer { id } }")).rejects.toThrow(/connection/i);
  });

  it("returns data on success", async () => {
    respond = () => jsonResponse({ data: { customer: { id: "c1" } } });
    await expect(customerAccountGraphQL("{ customer { id } }")).resolves.toEqual({
      customer: { id: "c1" },
    });
  });
});

describe("Customer Account address codes", () => {
  it("maps country names to ISO codes", () => {
    expect(toTerritoryCode("India")).toBe("IN");
    expect(toTerritoryCode("india ")).toBe("IN");
    expect(toTerritoryCode("in")).toBe("IN");
    expect(toTerritoryCode("")).toBe("IN");
    expect(toTerritoryCode(undefined)).toBe("IN");
    expect(toTerritoryCode("United Arab Emirates")).toBe("AE");
    expect(toTerritoryCode("Atlantis")).toBe("Atlantis");
  });

  it("maps Indian state names (and aliases) to Shopify zone codes", () => {
    expect(toZoneCode("Gujarat", "IN")).toBe("GJ");
    expect(toZoneCode("Tamil Nadu", "IN")).toBe("TN");
    expect(toZoneCode("Jammu & Kashmir", "IN")).toBe("JK");
    expect(toZoneCode("Orissa", "IN")).toBe("OR");
    expect(toZoneCode("gj", "IN")).toBe("GJ");
    expect(toZoneCode("", "IN")).toBeUndefined();
    expect(toZoneCode(null, "IN")).toBeUndefined();
    expect(toZoneCode("ca", "US")).toBe("CA");
  });

  it("createAccountAddress sends territoryCode/zoneCode codes for a form that collected names", async () => {
    const bodies: { variables: { address: Record<string, unknown>; defaultAddress?: boolean } }[] =
      [];
    respond = (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return jsonResponse({
        data: { customerAddressCreate: { customerAddress: { id: "a1" }, userErrors: [] } },
      });
    };

    await createAccountAddress(
      {
        firstName: "Asha",
        lastName: "Patel",
        address1: "12 CG Road",
        city: "Ahmedabad",
        province: "Gujarat",
        country: "India",
        zip: "380009",
        phone: "+919800000000",
      },
      true,
    );

    expect(bodies[0]!.variables.address).toMatchObject({
      territoryCode: "IN",
      zoneCode: "GJ",
      city: "Ahmedabad",
      phoneNumber: "+919800000000",
    });
    expect(bodies[0]!.variables.defaultAddress).toBe(true);
  });

  it("updateAccountAddress keeps codes that are already codes", async () => {
    const bodies: { variables: { address: Record<string, unknown> } }[] = [];
    respond = (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return jsonResponse({
        data: { customerAddressUpdate: { customerAddress: { id: "a1" }, userErrors: [] } },
      });
    };

    await updateAccountAddress("a1", {
      address1: "1 Marine Drive",
      city: "Mumbai",
      province: "MH",
      country: "IN",
      zip: "400002",
    });

    expect(bodies[0]!.variables.address).toMatchObject({ territoryCode: "IN", zoneCode: "MH" });
  });
});
