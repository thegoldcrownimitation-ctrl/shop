/**
 * Shopify Customer Account API Client Service
 *
 * Communicates with the secure Backend-For-Frontend (/api/auth/*) endpoints
 * using HttpOnly session cookies. No customer tokens or client secrets are
 * exposed to frontend JavaScript.
 */

import type { CustomerProfile, CustomerAddress, CustomerOrder } from "./shopify-customer";

export interface AuthSessionResponse {
  authenticated: boolean;
  customer: CustomerProfile | null;
  configured: boolean;
  storeDomain?: string;
  /**
   * Set when the session could not be fully loaded. With `authenticated: true` and
   * `customer: null` it means "still signed in, profile temporarily unavailable — retry",
   * not "signed out" (codes: profile_unavailable, session_refresh_unavailable).
   */
  error?: string;
}

/** Thrown when the Customer Account session is gone (HTTP 401); the customer must sign in again. */
export class SessionExpiredError extends Error {
  constructor(message = "Your session has expired. Please sign in again.") {
    super(message);
    this.name = "SessionExpiredError";
  }
}

const GENERIC_ACCOUNT_ERROR = "We couldn't update your account. Please try again.";

/** Customer-facing text for a failed /api/auth/graphql call; raw details only go to the console. */
function describeAccountHttpError(status: number): string {
  if (status === 403) return "Please refresh the page and try again.";
  if (status === 413)
    return "That request was too large. Please shorten the details and try again.";
  if (status === 429) return "Too many requests. Please wait a moment and try again.";
  if (status >= 500)
    return "We couldn't reach your account right now. Please try again in a moment.";
  return GENERIC_ACCOUNT_ERROR;
}

export interface AuthStatusResponse {
  configured: boolean;
  storeDomain: string;
}

/** Maps the stable error codes produced by /api/auth/callback to customer-friendly text. */
export function describeAuthError(code: string): string {
  switch (code) {
    case "customer_accounts_not_configured":
      return "Customer sign-in is not available right now. Please contact the store.";
    case "shopify_unreachable":
      return "We couldn't reach Shopify to sign you in. Please try again in a moment.";
    case "access_denied":
      return "Sign-in was cancelled.";
    case "state_expired":
    case "state_mismatch":
    case "invalid_state_signature":
    case "missing_code_or_state":
      return "Your sign-in session expired. Please try signing in again.";
    case "token_exchange_failed":
    case "invalid_id_token":
    case "login_failed":
      return "We couldn't complete sign-in. Please try again.";
    default:
      return "Sign-in failed. Please try again.";
  }
}

export async function fetchAuthStatus(): Promise<AuthStatusResponse> {
  try {
    const res = await fetch("/api/auth/status", {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return { configured: false, storeDomain: "" };
    return (await res.json()) as AuthStatusResponse;
  } catch {
    return { configured: false, storeDomain: "" };
  }
}

export async function fetchCurrentSession(): Promise<AuthSessionResponse> {
  let res: Response;
  try {
    res = await fetch("/api/auth/session", {
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
  } catch (err) {
    console.warn("[shopify-customer-account] Failed to fetch session:", err);
    return { authenticated: false, customer: null, configured: false, error: "network_error" };
  }

  let body: Partial<AuthSessionResponse> | null = null;
  try {
    body = (await res.json()) as Partial<AuthSessionResponse>;
  } catch {
    body = null;
  }

  if (!body || typeof body.authenticated !== "boolean") {
    return {
      authenticated: false,
      customer: null,
      configured: false,
      error: "session_unavailable",
    };
  }

  // A 502/503 from the server still says whether the customer is signed in (e.g. the profile
  // or token refresh is temporarily unavailable). Keep that instead of reporting "signed out".
  return {
    authenticated: body.authenticated,
    customer: body.customer ?? null,
    configured: typeof body.configured === "boolean" ? body.configured : res.ok,
    ...(typeof body.storeDomain === "string" ? { storeDomain: body.storeDomain } : {}),
    ...(typeof body.error === "string" ? { error: body.error } : {}),
  };
}

export function startShopifyLogin(returnTo = "/account"): void {
  window.location.href = `/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`;
}

export function startShopifyRegister(returnTo = "/account"): void {
  window.location.href = `/api/auth/register?returnTo=${encodeURIComponent(returnTo)}`;
}

export async function performShopifyLogout(): Promise<void> {
  try {
    const res = await fetch("/api/auth/logout", {
      method: "POST",
      headers: { Accept: "application/json" },
    });
    if (res.ok) {
      const data = (await res.json()) as { logoutUrl?: string };
      if (data.logoutUrl) {
        window.location.href = data.logoutUrl;
        return;
      }
    }
  } catch (err) {
    console.warn("[shopify-customer-account] Error during logout API call:", err);
  }
  // Fallback redirect home
  window.location.href = "/";
}

/** Proxy GraphQL mutation or query to Customer Account API via BFF */
export async function customerAccountGraphQL<T>(
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch("/api/auth/graphql", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ query, variables }),
    });
  } catch (err) {
    console.warn("[shopify-customer-account] Customer Account request failed:", err);
    throw new Error("We couldn't reach your account. Check your connection and try again.");
  }

  if (res.status === 401) {
    throw new SessionExpiredError();
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    console.warn(`[shopify-customer-account] Customer Account API error (${res.status}):`, detail);
    throw new Error(describeAccountHttpError(res.status));
  }

  let json: { data?: T | null; errors?: { message: string }[] };
  try {
    json = (await res.json()) as { data?: T | null; errors?: { message: string }[] };
  } catch {
    throw new Error(GENERIC_ACCOUNT_ERROR);
  }
  if (json.errors?.length) {
    // Top-level GraphQL errors are developer-facing (schema/variable problems); log them only.
    console.warn(
      "[shopify-customer-account] Customer Account API GraphQL errors:",
      json.errors.map((e) => e.message).join("; "),
    );
    throw new Error(GENERIC_ACCOUNT_ERROR);
  }
  if (json.data == null) {
    throw new Error(GENERIC_ACCOUNT_ERROR);
  }

  return json.data;
}

// ─── Address code mapping ─────────────────────────────────────────────────────
// The Customer Account API takes ISO 3166-1 alpha-2 country codes (CountryCode enum) and
// Shopify zone codes, while the account form collects names ("India", "Gujarat").

const COUNTRY_CODES: Record<string, string> = {
  india: "IN",
  bharat: "IN",
  unitedstates: "US",
  unitedstatesofamerica: "US",
  usa: "US",
  unitedkingdom: "GB",
  uk: "GB",
  greatbritain: "GB",
  unitedarabemirates: "AE",
  uae: "AE",
  canada: "CA",
  australia: "AU",
  singapore: "SG",
  nepal: "NP",
  bangladesh: "BD",
  srilanka: "LK",
};

/** Shopify zone codes for India's states and union territories. */
const INDIA_ZONE_CODES: Record<string, string> = {
  andamanandnicobarislands: "AN",
  andhrapradesh: "AP",
  arunachalpradesh: "AR",
  assam: "AS",
  bihar: "BR",
  chandigarh: "CH",
  chhattisgarh: "CG",
  dadraandnagarhaveli: "DN",
  dadraandnagarhavelianddamananddiu: "DN",
  damananddiu: "DD",
  delhi: "DL",
  newdelhi: "DL",
  nctofdelhi: "DL",
  goa: "GA",
  gujarat: "GJ",
  haryana: "HR",
  himachalpradesh: "HP",
  jammuandkashmir: "JK",
  jharkhand: "JH",
  karnataka: "KA",
  kerala: "KL",
  ladakh: "LA",
  lakshadweep: "LD",
  madhyapradesh: "MP",
  maharashtra: "MH",
  manipur: "MN",
  meghalaya: "ML",
  mizoram: "MZ",
  nagaland: "NL",
  odisha: "OR",
  orissa: "OR",
  puducherry: "PY",
  pondicherry: "PY",
  punjab: "PB",
  rajasthan: "RJ",
  sikkim: "SK",
  tamilnadu: "TN",
  telangana: "TS",
  tripura: "TR",
  uttarpradesh: "UP",
  uttarakhand: "UK",
  uttaranchal: "UK",
  westbengal: "WB",
};

const nameKey = (value: string) =>
  value
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z]/g, "");

/** "India" / "in" / "IN" → "IN". Unknown names are passed through so Shopify reports them. */
export function toTerritoryCode(country: string | null | undefined): string {
  const value = (country ?? "").trim();
  if (!value) return "IN";
  if (/^[a-z]{2}$/i.test(value)) return value.toUpperCase();
  return COUNTRY_CODES[nameKey(value)] ?? value;
}

/** "Gujarat" / "gj" / "GJ" → "GJ" for India; codes elsewhere are upper-cased, names passed through. */
export function toZoneCode(
  province: string | null | undefined,
  territoryCode: string,
): string | undefined {
  const value = (province ?? "").trim();
  if (!value) return undefined;
  if (territoryCode === "IN") {
    const byName = INDIA_ZONE_CODES[nameKey(value)];
    if (byName) return byName;
  }
  if (/^[a-z]{2,3}$/i.test(value)) return value.toUpperCase();
  return value;
}

function toCustomerAddressInput(address: Omit<CustomerAddress, "id" | "isDefault">) {
  const territoryCode = toTerritoryCode(address.country);
  const zoneCode = toZoneCode(address.province, territoryCode);
  return {
    firstName: address.firstName,
    lastName: address.lastName,
    company: address.company,
    address1: address.address1,
    address2: address.address2,
    city: address.city,
    ...(zoneCode ? { zoneCode } : {}),
    territoryCode,
    zip: address.zip,
    phoneNumber: address.phone,
  };
}

// ─── Customer Account API Mutations ───────────────────────────────────────────

export async function updateCustomerProfileInfo(params: {
  firstName?: string;
  lastName?: string;
}): Promise<void> {
  const query = /* GraphQL */ `
    mutation CustomerProfileUpdate($customer: CustomerUpdateInput!) {
      customerUpdate(input: $customer) {
        customer {
          id
          firstName
          lastName
        }
        userErrors {
          code
          field
          message
        }
      }
    }
  `;

  const data = await customerAccountGraphQL<{
    customerUpdate: {
      customer: { id: string };
      userErrors: { field: string[]; message: string }[];
    };
  }>(query, {
    customer: {
      firstName: params.firstName,
      lastName: params.lastName,
    },
  });

  if (data.customerUpdate.userErrors.length > 0) {
    throw new Error(data.customerUpdate.userErrors.map((e) => e.message).join("; "));
  }
}

export async function createAccountAddress(
  address: Omit<CustomerAddress, "id" | "isDefault">,
  isDefault = false,
): Promise<void> {
  const query = /* GraphQL */ `
    mutation CustomerAddressCreate($address: CustomerAddressInput!, $defaultAddress: Boolean) {
      customerAddressCreate(address: $address, defaultAddress: $defaultAddress) {
        customerAddress {
          id
        }
        userErrors {
          code
          field
          message
        }
      }
    }
  `;

  const data = await customerAccountGraphQL<{
    customerAddressCreate: {
      customerAddress: { id: string };
      userErrors: { field: string[]; message: string }[];
    };
  }>(query, {
    address: toCustomerAddressInput(address),
    defaultAddress: isDefault,
  });

  if (data.customerAddressCreate.userErrors.length > 0) {
    throw new Error(data.customerAddressCreate.userErrors.map((e) => e.message).join("; "));
  }
}

export async function updateAccountAddress(
  addressId: string,
  address: Omit<CustomerAddress, "id" | "isDefault">,
  isDefault?: boolean,
): Promise<void> {
  const query = /* GraphQL */ `
    mutation CustomerAddressUpdate(
      $addressId: ID!
      $address: CustomerAddressInput!
      $defaultAddress: Boolean
    ) {
      customerAddressUpdate(
        addressId: $addressId
        address: $address
        defaultAddress: $defaultAddress
      ) {
        customerAddress {
          id
        }
        userErrors {
          code
          field
          message
        }
      }
    }
  `;

  const data = await customerAccountGraphQL<{
    customerAddressUpdate: {
      customerAddress: { id: string };
      userErrors: { field: string[]; message: string }[];
    };
  }>(query, {
    addressId,
    address: toCustomerAddressInput(address),
    defaultAddress: isDefault,
  });

  if (data.customerAddressUpdate.userErrors.length > 0) {
    throw new Error(data.customerAddressUpdate.userErrors.map((e) => e.message).join("; "));
  }
}

export async function deleteAccountAddress(addressId: string): Promise<void> {
  const query = /* GraphQL */ `
    mutation CustomerAddressDelete($addressId: ID!) {
      customerAddressDelete(addressId: $addressId) {
        deletedAddressId
        userErrors {
          code
          field
          message
        }
      }
    }
  `;

  const data = await customerAccountGraphQL<{
    customerAddressDelete: {
      deletedAddressId: string;
      userErrors: { field: string[]; message: string }[];
    };
  }>(query, { addressId });

  if (data.customerAddressDelete.userErrors.length > 0) {
    throw new Error(data.customerAddressDelete.userErrors.map((e) => e.message).join("; "));
  }
}
