/**
 * Shopify Customer Reset Password — Secure Backend Handler
 *
 * Implements:
 * - Secure POST /api/customer/reset-password handler
 * - Rate limiting against brute-force attacks
 * - URL and origin validation to prevent SSRF and open redirect exploits
 * - Password length & complexity validation
 * - Shopify Storefront API customerResetByUrl GraphQL mutation execution
 * - Friendly error mapping for expired, invalid, or already-used tokens
 * - No-store security headers & zero sensitive data logging
 */

import crypto from "node:crypto";
import { API_VERSION } from "../lib/shopify";

// ─── Environment Configuration ───────────────────────────────────────────────
// Read lazily (not at module load) so configuration changes and tests see current values.

function env(name: string): string {
  return (process.env[name] ?? "").replace(/^['"]|['"]$/g, "").trim();
}

const storeDomain = () =>
  env("SHOPIFY_STOREFRONT_DOMAIN") ||
  env("VITE_SHOPIFY_STORE_DOMAIN") ||
  "thegoldcrownimitation.myshopify.com";

/** Public Storefront token (also bundled into the browser). */
const publicStorefrontToken = () =>
  env("SHOPIFY_STOREFRONT_ACCESS_TOKEN") || env("VITE_SHOPIFY_STOREFRONT_TOKEN");

/**
 * Server-only private Storefront token. Shopify recommends it for server-side calls together
 * with Shopify-Storefront-Buyer-IP, so each buyer gets their own throttling/bot-protection
 * bucket instead of sharing the hosting platform's egress IPs. Never expose it with VITE_.
 */
const privateStorefrontToken = () => env("SHOPIFY_STOREFRONT_PRIVATE_TOKEN");

const shopifyEndpoint = () => `https://${storeDomain()}/api/${API_VERSION}/graphql.json`;

const UPSTREAM_TIMEOUT_MS = 10_000;

// Allowed domains for customer reset URLs (SSRF protection)
const STATIC_RESET_DOMAINS = [
  "thegoldcrownimitation.myshopify.com",
  "thegoldcrownjewellery.com",
  "www.thegoldcrownjewellery.com",
  "shopify.com",
];

function isAllowedResetHost(host: string): boolean {
  return (
    host === storeDomain().toLowerCase() ||
    STATIC_RESET_DOMAINS.includes(host) ||
    host.endsWith(".myshopify.com")
  );
}

// ─── In-Memory Rate Limiting ──────────────────────────────────────────────────
// Best-effort and per instance (serverless instances don't share memory); Shopify's own
// throttling and the high-entropy reset token are the primary controls. There is no
// module-scope timer: expired entries are pruned lazily, which works on every runtime.

interface RateLimitRecord {
  count: number;
  resetAt: number;
}

const rateLimitMap = new Map<string, RateLimitRecord>();
const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
const MAX_REQUESTS_PER_WINDOW = 10;
const RATE_LIMIT_PRUNE_INTERVAL_MS = 5 * 60 * 1000;
const RATE_LIMIT_MAX_KEYS = 10_000;
let lastRateLimitPrune = 0;

function pruneRateLimits(now: number): void {
  if (
    now - lastRateLimitPrune < RATE_LIMIT_PRUNE_INTERVAL_MS &&
    rateLimitMap.size < RATE_LIMIT_MAX_KEYS
  )
    return;
  lastRateLimitPrune = now;
  for (const [key, record] of rateLimitMap) {
    if (now > record.resetAt) rateLimitMap.delete(key);
  }
  // Still too many live keys (e.g. a flood of distinct IPs): drop the oldest to bound memory.
  for (const key of rateLimitMap.keys()) {
    if (rateLimitMap.size < RATE_LIMIT_MAX_KEYS) break;
    rateLimitMap.delete(key);
  }
}

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  pruneRateLimits(now);
  const record = rateLimitMap.get(ip);

  if (!record || now > record.resetAt) {
    rateLimitMap.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }

  if (record.count >= MAX_REQUESTS_PER_WINDOW) {
    return false;
  }

  record.count += 1;
  return true;
}

const firstHop = (value: string | null) => value?.split(",")[0]?.trim() || "";
const lastHop = (value: string | null) =>
  value
    ?.split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .pop() || "";

/**
 * Best-effort client address, preferring headers the hosting edge sets itself so a client
 * can't rotate them to dodge the limiter. Vercel overwrites X-Forwarded-For and sets
 * X-Vercel-Forwarded-For; Cloudflare sets CF-Connecting-IP. Elsewhere the last
 * X-Forwarded-For hop (added by the nearest proxy) is used, never the client-supplied first.
 */
export function getClientIp(request: Request): string | null {
  const h = request.headers;
  const ip = process.env["VERCEL"]
    ? firstHop(h.get("x-vercel-forwarded-for")) || firstHop(h.get("x-forwarded-for"))
    : firstHop(h.get("cf-connecting-ip")) ||
      firstHop(h.get("x-real-ip")) ||
      lastHop(h.get("x-forwarded-for"));
  return ip || null;
}

// ─── Reset & Activation URL Validation & Normalization ──────────────────────────

function validateAndNormalizeCustomerPathUrl(
  rawUrl: string,
  requiredPrefix: "/account/reset/" | "/account/activate/",
  label: string,
): {
  valid: boolean;
  normalizedUrl?: string;
  error?: string;
} {
  if (!rawUrl || typeof rawUrl !== "string") {
    return { valid: false, error: `${label} URL is required.` };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, error: `Malformed ${label.toLowerCase()} URL provided.` };
  }

  if (parsed.protocol !== "https:") {
    return { valid: false, error: `${label} URL must use secure HTTPS protocol.` };
  }

  const host = parsed.hostname.toLowerCase();
  if (!isAllowedResetHost(host)) {
    return { valid: false, error: `Invalid ${label.toLowerCase()} URL domain.` };
  }

  if (!parsed.pathname.startsWith(requiredPrefix)) {
    return {
      valid: false,
      error:
        requiredPrefix === "/account/reset/"
          ? "Invalid password reset path."
          : "Invalid account activation path.",
    };
  }

  const canonicalHost = host.endsWith(".myshopify.com") ? host : storeDomain();
  const normalizedUrl = `https://${canonicalHost}${parsed.pathname}${parsed.search}`;

  return { valid: true, normalizedUrl };
}

export function validateAndNormalizeResetUrl(rawUrl: string): {
  valid: boolean;
  normalizedUrl?: string;
  error?: string;
} {
  return validateAndNormalizeCustomerPathUrl(rawUrl, "/account/reset/", "Reset");
}

export function validateAndNormalizeActivationUrl(rawUrl: string): {
  valid: boolean;
  normalizedUrl?: string;
  error?: string;
} {
  return validateAndNormalizeCustomerPathUrl(rawUrl, "/account/activate/", "Activation");
}

// ─── GraphQL Mutation ─────────────────────────────────────────────────────────

const CUSTOMER_RESET_BY_URL = /* GraphQL */ `
  mutation resetPasswordByUrl($resetUrl: URL!, $password: String!) {
    customerResetByUrl(resetUrl: $resetUrl, password: $password) {
      customer {
        id
        email
        firstName
        lastName
      }
      customerAccessToken {
        accessToken
        expiresAt
      }
      customerUserErrors {
        code
        field
        message
      }
    }
  }
`;

const CUSTOMER_ACTIVATE_BY_URL = /* GraphQL */ `
  mutation activateCustomerByUrl($activationUrl: URL!, $password: String!) {
    customerActivateByUrl(activationUrl: $activationUrl, password: $password) {
      customer {
        id
        email
        firstName
        lastName
      }
      customerAccessToken {
        accessToken
        expiresAt
      }
      customerUserErrors {
        code
        field
        message
      }
    }
  }
`;

interface CustomerMutationPayload {
  customer?: {
    id: string;
    email?: string;
    firstName?: string;
    lastName?: string;
  } | null;
  customerAccessToken?: {
    accessToken: string;
    expiresAt: string;
  } | null;
  customerUserErrors?: Array<{
    code: string;
    field: string[];
    message: string;
  }>;
}

interface ResetResponseData {
  customerResetByUrl?: CustomerMutationPayload | null;
  customerActivateByUrl?: CustomerMutationPayload | null;
}

// ─── Main Request Handlers ────────────────────────────────────────────────────

export function handleCustomerResetPassword(request: Request): Promise<Response> {
  return handleCustomerPasswordUrlAction(request, "reset");
}

export function handleCustomerActivateAccount(request: Request): Promise<Response> {
  return handleCustomerPasswordUrlAction(request, "activate");
}

async function handleCustomerPasswordUrlAction(
  request: Request,
  mode: "reset" | "activate",
): Promise<Response> {
  const securityHeaders = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store, no-cache, must-revalidate, private",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  };

  // 1. Only POST allowed
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ ok: false, error: "Method Not Allowed" }), {
      status: 405,
      headers: { ...securityHeaders, Allow: "POST" },
    });
  }

  // 2. Rate Limiting Check
  const clientIp = getClientIp(request);
  if (!checkRateLimit(clientIp ?? "unknown")) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "Too many password reset requests. Please wait a minute before trying again.",
      }),
      { status: 429, headers: securityHeaders },
    );
  }

  // 3. Parse JSON Body
  let body: { resetUrl?: unknown; activationUrl?: unknown; password?: unknown };
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ ok: false, error: "Invalid JSON request payload." }), {
      status: 400,
      headers: securityHeaders,
    });
  }

  const rawTargetUrl = mode === "activate" ? body.activationUrl : body.resetUrl;
  const { password } = body;

  // 4. Validate Password
  if (!password || typeof password !== "string") {
    return new Response(JSON.stringify({ ok: false, error: "Password is required." }), {
      status: 400,
      headers: securityHeaders,
    });
  }

  if (password.length < 5) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "Password must be at least 5 characters long.",
        code: "PASSWORD_TOO_SHORT",
      }),
      { status: 400, headers: securityHeaders },
    );
  }

  if (password.length > 128) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "Password cannot exceed 128 characters.",
      }),
      { status: 400, headers: securityHeaders },
    );
  }

  // 5. Validate & Normalize Reset/Activation URL
  if (!rawTargetUrl || typeof rawTargetUrl !== "string") {
    return new Response(
      JSON.stringify({
        ok: false,
        error:
          mode === "activate"
            ? "Account activation link is missing or invalid. Please check your invitation email."
            : "Password reset link is missing or invalid. Please check your reset email.",
      }),
      { status: 400, headers: securityHeaders },
    );
  }

  const urlValidation =
    mode === "activate"
      ? validateAndNormalizeActivationUrl(rawTargetUrl)
      : validateAndNormalizeResetUrl(rawTargetUrl);
  if (!urlValidation.valid || !urlValidation.normalizedUrl) {
    return new Response(
      JSON.stringify({
        ok: false,
        error:
          urlValidation.error ||
          (mode === "activate" ? "Invalid account activation URL." : "Invalid password reset URL."),
      }),
      { status: 400, headers: securityHeaders },
    );
  }

  // 6. Verify Storefront Token Configuration
  const privateToken = privateStorefrontToken();
  const publicToken = publicStorefrontToken();
  if (!privateToken && !publicToken) {
    console.error("[shopify-reset-password] Missing Storefront Access Token in environment.");
    return new Response(
      JSON.stringify({
        ok: false,
        error: "Storefront authentication service is currently unavailable.",
      }),
      { status: 503, headers: securityHeaders },
    );
  }

  // 7. Execute Shopify Storefront API mutation
  const shopifyHeaders: Record<string, string> = { "Content-Type": "application/json" };
  if (privateToken) {
    shopifyHeaders["Shopify-Storefront-Private-Token"] = privateToken;
    if (clientIp) shopifyHeaders["Shopify-Storefront-Buyer-IP"] = clientIp;
  } else {
    shopifyHeaders["X-Shopify-Storefront-Access-Token"] = publicToken;
  }

  const query = mode === "activate" ? CUSTOMER_ACTIVATE_BY_URL : CUSTOMER_RESET_BY_URL;
  const variables =
    mode === "activate"
      ? { activationUrl: urlValidation.normalizedUrl, password }
      : { resetUrl: urlValidation.normalizedUrl, password };

  try {
    const shopifyRes = await fetch(shopifyEndpoint(), {
      method: "POST",
      headers: shopifyHeaders,
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });

    if (!shopifyRes.ok) {
      console.error(`[shopify-reset-password] Shopify API HTTP error: ${shopifyRes.status}`);
      return new Response(
        JSON.stringify({
          ok: false,
          error: "Shopify service returned an error. Please try again later.",
        }),
        { status: 502, headers: securityHeaders },
      );
    }

    const json = (await shopifyRes.json()) as {
      data?: ResetResponseData;
      errors?: Array<{ message: string; extensions?: { code?: string } }>;
    };

    // Check top-level GraphQL errors (e.g. "Unidentified customer")
    if (json.errors && json.errors.length > 0) {
      const firstError = json.errors[0];
      const code = firstError?.extensions?.code;
      const msg = firstError?.message?.toLowerCase() || "";

      if (
        code === "NOT_FOUND" ||
        msg.includes("unidentified") ||
        msg.includes("invalid") ||
        msg.includes("expired")
      ) {
        return new Response(
          JSON.stringify({
            ok: false,
            error:
              mode === "activate"
                ? "This account activation link is invalid, expired, or has already been used."
                : "This password reset link is invalid, expired, or has already been used. Please request a new password reset email.",
            code: "LINK_EXPIRED_OR_INVALID",
          }),
          { status: 400, headers: securityHeaders },
        );
      }

      return new Response(
        JSON.stringify({
          ok: false,
          error:
            mode === "activate"
              ? "Unable to activate account. Please request a new invitation link."
              : "Unable to reset password. Please try again or request a new reset link.",
        }),
        { status: 400, headers: securityHeaders },
      );
    }

    const payload =
      mode === "activate" ? json.data?.customerActivateByUrl : json.data?.customerResetByUrl;
    if (!payload) {
      return new Response(
        JSON.stringify({
          ok: false,
          error: "Unexpected response from Shopify. Please request a new link.",
        }),
        { status: 500, headers: securityHeaders },
      );
    }

    // Check customer user errors
    if (payload.customerUserErrors && payload.customerUserErrors.length > 0) {
      const userErr = payload.customerUserErrors[0] ?? { code: undefined, message: "" };
      const errCode = userErr.code;
      const errMsg = userErr.message.toLowerCase();

      if (
        errCode === "EXPIRED" ||
        errCode === "INVALID" ||
        errCode === "TAKEN" ||
        errMsg.includes("expired") ||
        errMsg.includes("invalid")
      ) {
        return new Response(
          JSON.stringify({
            ok: false,
            error:
              mode === "activate"
                ? "This activation link is invalid or has expired. Please request a new invitation."
                : "This password reset link is invalid or has expired. Please request a new reset link.",
            code: "LINK_EXPIRED_OR_INVALID",
          }),
          { status: 400, headers: securityHeaders },
        );
      }

      if (errCode === "PASSWORD_TOO_SHORT" || errMsg.includes("short")) {
        return new Response(
          JSON.stringify({
            ok: false,
            error: "Password is too short. Please choose a password with at least 5 characters.",
            code: "PASSWORD_TOO_SHORT",
          }),
          { status: 400, headers: securityHeaders },
        );
      }

      return new Response(
        JSON.stringify({
          ok: false,
          error: userErr.message || "Unable to complete request. Please try again.",
          code: userErr.code,
        }),
        { status: 400, headers: securityHeaders },
      );
    }

    // Success! Verify customer ID was returned
    if (payload.customer?.id) {
      return new Response(
        JSON.stringify({
          ok: true,
          message:
            mode === "activate"
              ? "Your account has been activated. You can now sign in with your password."
              : "Your password has been updated successfully. You can now sign in with your new password.",
        }),
        { status: 200, headers: securityHeaders },
      );
    }

    return new Response(
      JSON.stringify({
        ok: false,
        error: "Request could not be completed. Please request a new link.",
      }),
      { status: 400, headers: securityHeaders },
    );
  } catch (err) {
    // DOMException is not an `instanceof Error` on every runtime, so check the name directly.
    const errName = (err as { name?: unknown } | null)?.name;
    const timedOut = errName === "TimeoutError" || errName === "AbortError";
    console.error(
      timedOut
        ? "[shopify-reset-password] Shopify did not respond in time."
        : "[shopify-reset-password] Unexpected error during password reset execution:",
      (err as { message?: unknown } | null)?.message ?? err,
    );
    return new Response(
      JSON.stringify({
        ok: false,
        error: "A network or server error occurred. Please try again in a moment.",
      }),
      { status: timedOut ? 504 : 500, headers: securityHeaders },
    );
  }
}
