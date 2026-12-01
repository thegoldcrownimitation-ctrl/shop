/**
 * Shopify Storefront API client
 *
 * Credentials come from VITE_SHOPIFY_STORE_DOMAIN and VITE_SHOPIFY_STOREFRONT_TOKEN.
 * The token MUST be the *public* Storefront access token (header
 * `X-Shopify-Storefront-Access-Token`) — it is designed to be visible to buyers.
 * Never put a private (`shpat_` / delegate) token in a VITE_ variable: VITE_ values
 * are bundled into browser JavaScript.
 *
 * Docs: https://shopify.dev/docs/api/storefront#authentication
 *       https://shopify.dev/docs/api/usage/versioning
 */

const STORE_DOMAIN = ((import.meta.env["VITE_SHOPIFY_STORE_DOMAIN"] as string | undefined) ?? "")
  .replace(/^['"]|['"]$/g, "")
  .replace(/^https?:\/\//, "")
  .replace(/\/+$/, "")
  .trim();
const STOREFRONT_TOKEN = (
  (import.meta.env["VITE_SHOPIFY_STOREFRONT_TOKEN"] as string | undefined) ?? ""
)
  .replace(/^['"]|['"]$/g, "")
  .trim();

/**
 * Pinned stable Storefront API version. Shopify keeps each stable version for
 * 12 months; requests to an expired version silently "fall forward" to the
 * oldest supported one, so bump this at least once a year.
 * 2026-10 is the latest stable release at the time of writing.
 */
export const API_VERSION = "2026-10";

export const SHOPIFY_ENDPOINT = `https://${STORE_DOMAIN}/api/${API_VERSION}/graphql.json`;
export const STORE_DOMAIN_EXPORT = STORE_DOMAIN;

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_ATTEMPTS = 3;

/** Typed error so callers can distinguish throttling / auth / user-facing problems. */
export class ShopifyApiError extends Error {
  readonly status: number | undefined;
  readonly code: string | undefined;
  readonly retryable: boolean;

  constructor(
    message: string,
    options: { status?: number; code?: string; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = "ShopifyApiError";
    this.status = options.status;
    this.code = options.code;
    this.retryable = options.retryable ?? false;
  }
}

/**
 * Error code for a write whose outcome is unknown: the request may or may not have been applied
 * by Shopify (network failure, timeout or 5xx after sending a mutation). Callers should re-read
 * the affected resource (e.g. `getCart`) instead of blindly re-sending the mutation.
 */
export const UNKNOWN_OUTCOME = "UNKNOWN_OUTCOME";

/** True when a failed write may still have been applied by Shopify (see `UNKNOWN_OUTCOME`). */
export function isUnknownOutcomeError(err: unknown): err is ShopifyApiError {
  return err instanceof ShopifyApiError && err.code === UNKNOWN_OUTCOME;
}

interface GraphQLErrorItem {
  message: string;
  path?: (string | number)[];
  extensions?: { code?: string };
}

export interface ShopifyFetchOptions {
  /**
   * Whether the request may be sent again after an ambiguous failure (network error, timeout,
   * HTTP 5xx), where Shopify may already have applied it. Defaults to `true` for queries and
   * `false` for mutations (detected from the GraphQL document). Pass `true` only for mutations
   * that set absolute state (e.g. `cartLinesUpdate` with a quantity), never for ones that add.
   * HTTP 429 and `THROTTLED` responses are always retried: Shopify did not execute those requests.
   */
  idempotent?: boolean;
  /**
   * Return `data` when every GraphQL error is a field-level `ACCESS_DENIED` below the root field
   * (e.g. `quantityAvailable` without the inventory scope) instead of failing the whole request.
   * The denied fields come back as `null`, so callers must treat them as optional.
   */
  allowPartial?: boolean;
}

/**
 * Returns the GraphQL operation type of a document ("query" for the `{ ... }` shorthand).
 * Comments, string literals and fragment definitions are ignored, so a fragment-first document
 * (`fragment CartFields on Cart { ... } mutation CartLinesAdd { ... }`) is still a mutation.
 */
export function getOperationType(document: string): "query" | "mutation" | "subscription" {
  const source = document
    .replace(/"""[\s\S]*?"""/g, '""')
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
    .replace(/#[^\n\r]*/g, "");
  let depth = 0;
  let expectDefinition = true;
  let found: "query" | "mutation" | "subscription" | undefined;
  for (const [token] of source.matchAll(/[{}()[\]]|[_A-Za-z][_0-9A-Za-z]*/g)) {
    if (token === "{" || token === "(" || token === "[") {
      if (depth === 0 && expectDefinition && token === "{") {
        found ??= "query"; // anonymous query shorthand
        expectDefinition = false;
      }
      depth++;
    } else if (token === "}" || token === ")" || token === "]") {
      depth = Math.max(0, depth - 1);
      if (depth === 0 && token === "}") expectDefinition = true;
    } else if (depth === 0 && expectDefinition) {
      expectDefinition = false;
      if (token === "mutation") return "mutation";
      if (token === "subscription") found ??= "subscription";
      else if (token === "query") found ??= "query";
    }
  }
  return found ?? "query";
}

/** A field-level ACCESS_DENIED error below the root field: the rest of `data` is still valid. */
function isNestedAccessDenied(error: GraphQLErrorItem): boolean {
  return (
    error.extensions?.code === "ACCESS_DENIED" && Array.isArray(error.path) && error.path.length > 1
  );
}

const warnedPartialErrors = new Set<string>();

function warnPartialOnce(errors: GraphQLErrorItem[]): void {
  for (const e of errors) {
    const field = e.path?.filter((p) => typeof p === "string").join(".") ?? "";
    if (warnedPartialErrors.has(field)) continue;
    warnedPartialErrors.add(field);
    console.warn(
      `[shopify] Field '${field}' was denied (${e.message}). Using partial data; ` +
        "check the Headless storefront's API scopes.",
    );
  }
}

const UNKNOWN_OUTCOME_MESSAGE =
  "The connection to Shopify was interrupted before your request was confirmed. " +
  "Please check and try again if needed.";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function backoffMs(attempt: number, retryAfterHeader: string | null): number {
  const retryAfter = retryAfterHeader ? Number(retryAfterHeader) : NaN;
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter * 1000, 4000);
  return Math.min(250 * 2 ** attempt, 2000) + Math.floor(Math.random() * 150);
}

function httpErrorMessage(status: number): string {
  switch (status) {
    case 401:
      return "Shopify rejected the Storefront access token (401). Check VITE_SHOPIFY_STOREFRONT_TOKEN.";
    case 402:
      return "The Shopify store is unavailable (402 — plan frozen or payment pending).";
    case 403:
      return "The Storefront access token lacks a required permission (403). Check the Headless channel scopes.";
    case 404:
      return "Shopify store not found (404). Check VITE_SHOPIFY_STORE_DOMAIN.";
    case 423:
      return "The Shopify store is locked (423).";
    case 429:
      return "Shopify is rate limiting requests (429). Please retry in a moment.";
    case 430:
      return "Shopify security rejected the request (430).";
    default:
      return status >= 500
        ? `Shopify is temporarily unavailable (${status}).`
        : `Shopify API error ${status}.`;
  }
}

/**
 * Raw GraphQL fetch.
 * - Retries (with backoff) on HTTP 429 and `THROTTLED` GraphQL errors, which Shopify rejects
 *   before executing anything.
 * - Retries network errors, timeouts and HTTP 5xx only for idempotent requests (queries by
 *   default). A mutation that fails that way may already have been applied, so it is not sent
 *   again; it throws a `ShopifyApiError` with code `UNKNOWN_OUTCOME` and the caller should
 *   re-read the resource (see `isUnknownOutcomeError`).
 * - Throws `ShopifyApiError` on HTTP errors and top-level GraphQL `errors` (unless
 *   `allowPartial` is set and only nested fields were access-denied).
 * - Mutation `userErrors` are returned in `data` and must be handled by callers
 *   (see `throwOnUserErrors`).
 */
export async function shopifyFetch<T>(
  query: string,
  variables?: Record<string, unknown>,
  options: ShopifyFetchOptions = {},
): Promise<T> {
  if (!STORE_DOMAIN || STORE_DOMAIN === "your-store.myshopify.com") {
    throw new ShopifyApiError(
      "Shopify store domain is not configured. Set VITE_SHOPIFY_STORE_DOMAIN to your store's .myshopify.com domain.",
    );
  }
  if (!STOREFRONT_TOKEN || STOREFRONT_TOKEN === "your-public-storefront-access-token") {
    throw new ShopifyApiError(
      "Shopify Storefront token is not configured. Set VITE_SHOPIFY_STOREFRONT_TOKEN to the public " +
        "access token from Sales channels → Headless → your storefront → Storefront API.",
    );
  }

  const idempotent = options.idempotent ?? getOperationType(query) !== "mutation";
  let lastError: ShopifyApiError | undefined;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    let res: Response;
    try {
      res = await fetch(SHOPIFY_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-Shopify-Storefront-Access-Token": STOREFRONT_TOKEN,
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      // The request may have reached Shopify before the connection dropped or timed out.
      if (!idempotent) {
        throw new ShopifyApiError(UNKNOWN_OUTCOME_MESSAGE, { code: UNKNOWN_OUTCOME });
      }
      const timedOut = (err as { name?: unknown } | null)?.name === "TimeoutError";
      lastError = new ShopifyApiError(
        timedOut ? "Shopify request timed out." : "Could not reach Shopify. Check your connection.",
        { retryable: true },
      );
      if (attempt < MAX_ATTEMPTS - 1) {
        await sleep(backoffMs(attempt, null));
        continue;
      }
      throw lastError;
    }

    if (import.meta.env.DEV) {
      const served = res.headers?.get?.("x-shopify-api-version");
      if (served && served !== API_VERSION) {
        console.warn(
          `[shopify] Requested API ${API_VERSION} but Shopify served ${served} — the pinned version is outdated.`,
        );
      }
    }

    if (!res.ok) {
      // A 5xx does not prove Shopify skipped the write; only 429 does.
      if (res.status >= 500 && !idempotent) {
        throw new ShopifyApiError(UNKNOWN_OUTCOME_MESSAGE, {
          status: res.status,
          code: UNKNOWN_OUTCOME,
        });
      }
      const retryable = res.status === 429 || res.status >= 500;
      lastError = new ShopifyApiError(httpErrorMessage(res.status), {
        status: res.status,
        retryable,
      });
      if (retryable && attempt < MAX_ATTEMPTS - 1) {
        await sleep(backoffMs(attempt, res.headers?.get?.("retry-after") ?? null));
        continue;
      }
      throw lastError;
    }

    let json: { data?: T | null; errors?: GraphQLErrorItem[] };
    try {
      json = (await res.json()) as typeof json;
    } catch {
      throw new ShopifyApiError("Shopify returned an unreadable response.", { status: res.status });
    }

    if (json.errors?.length) {
      if (
        options.allowPartial &&
        json.data !== undefined &&
        json.data !== null &&
        json.errors.every(isNestedAccessDenied)
      ) {
        warnPartialOnce(json.errors);
        return json.data;
      }
      const throttled = json.errors.some((e) => e.extensions?.code === "THROTTLED");
      const code = json.errors[0]?.extensions?.code;
      lastError = new ShopifyApiError(json.errors.map((e) => e.message).join("; "), {
        status: res.status,
        ...(code ? { code } : {}),
        retryable: throttled,
      });
      if (throttled && attempt < MAX_ATTEMPTS - 1) {
        await sleep(backoffMs(attempt, null));
        continue;
      }
      throw lastError;
    }

    if (json.data === undefined || json.data === null) {
      throw new ShopifyApiError("Shopify returned no data.", { status: res.status });
    }
    return json.data;
  }

  throw lastError ?? new ShopifyApiError("Shopify request failed.");
}

/** Throws a ShopifyApiError built from mutation `userErrors` / `customerUserErrors`. */
export function throwOnUserErrors(
  errors: { message: string; code?: string | null }[] | null | undefined,
): void {
  if (errors && errors.length > 0) {
    const code = errors[0]?.code;
    throw new ShopifyApiError(errors.map((e) => e.message).join("; "), code ? { code } : {});
  }
}

/** Check if Shopify is configured */
export const isShopifyConfigured =
  !!STORE_DOMAIN &&
  STORE_DOMAIN !== "your-store.myshopify.com" &&
  !!STOREFRONT_TOKEN &&
  STOREFRONT_TOKEN !== "your-public-storefront-access-token";
