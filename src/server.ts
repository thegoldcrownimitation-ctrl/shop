import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";
import { categories } from "./data/store";
import { isShopifyConfigured } from "./lib/shopify";
import { fetchAllShopifyProducts, fetchCollections } from "./services/shopify-products";
import {
  handleAuthLogin,
  handleAuthCallback,
  handleAuthSession,
  handleAuthLogout,
  handleCustomerGraphQLProxy,
  handleAuthStatus,
  authRouteErrorResponse,
} from "./server/shopify-auth";
import {
  handleCustomerActivateAccount,
  handleCustomerResetPassword,
} from "./server/shopify-reset-password";

/** Upper bound for outbound Shopify calls, so a stalled upstream can't hold a request open. */
const UPSTREAM_TIMEOUT_MS = 10_000;

function getStoreDomain(): string {
  return (
    process.env["SHOPIFY_STOREFRONT_DOMAIN"] ||
    process.env["VITE_SHOPIFY_STORE_DOMAIN"] ||
    "thegoldcrownimitation.myshopify.com"
  )
    .replace(/^['"]|['"]$/g, "")
    .trim();
}

function getSiteOrigin(requestUrl: URL): string {
  const configured = (process.env["VITE_SITE_URL"] ?? "").trim().replace(/\/+$/, "");
  return configured || requestUrl.origin;
}

const LOVABLE_FRAME_ANCESTORS =
  "frame-ancestors 'self' https://lovable.dev https://*.lovable.dev https://*.lovable.app https://*.lovableproject.com";

/**
 * Baseline hardening headers. Referrer-Policy matters most here: password-reset and
 * checkout-return URLs can carry tokens that must not leak to third-party hosts.
 * Uses CSP `frame-ancestors` instead of `X-Frame-Options: SAMEORIGIN` so the Lovable
 * editor preview iframe can embed the storefront while still blocking arbitrary framing.
 */
function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (!headers.has("X-Frame-Options") && !headers.has("Content-Security-Policy")) {
    headers.set("Content-Security-Policy", LOVABLE_FRAME_ANCESTORS);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!isH3SwallowedErrorBody(body)) return response;

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isH3SwallowedErrorBody(body: string): boolean {
  try {
    const payload = JSON.parse(body) as { unhandled?: unknown; message?: unknown };
    return payload.unhandled === true && payload.message === "HTTPError";
  } catch {
    return false;
  }
}

function isShopifyHostedPath(pathname: string): boolean {
  return (
    pathname.startsWith("/cart/c/") ||
    pathname.startsWith("/checkouts/") ||
    pathname.includes("/checkouts/") ||
    pathname.startsWith("/account/orders/") ||
    pathname.startsWith("/orders/") ||
    pathname.startsWith("/invoices/") ||
    pathname.startsWith("/discount/")
  );
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

async function buildSitemapXml(origin: string): Promise<string> {
  const staticPaths = [
    "/",
    "/shop",
    "/about",
    "/contact",
    "/faq",
    "/policies/shipping",
    "/policies/returns",
    "/policies/privacy",
    "/policies/terms",
  ];
  const collectionPaths = new Set(categories.map((c) => `/collections/${c.slug}`));
  const productPaths = new Set<string>();

  if (isShopifyConfigured) {
    const [collectionsResult, productsResult] = await Promise.allSettled([
      fetchCollections(),
      fetchAllShopifyProducts(),
    ]);
    if (collectionsResult.status === "fulfilled") {
      for (const c of collectionsResult.value) {
        if (c.handle) collectionPaths.add(`/collections/${encodeURIComponent(c.handle)}`);
      }
    }
    if (productsResult.status === "fulfilled") {
      for (const p of productsResult.value) {
        if (p.slug) productPaths.add(`/products/${encodeURIComponent(p.slug)}`);
      }
    }
  }

  const urls = [...staticPaths, ...collectionPaths, ...productPaths];
  const entries = urls
    .map((path) => `  <url><loc>${escapeXml(`${origin}${path}`)}</loc></url>`)
    .join("\n");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    entries,
    "</urlset>",
  ].join("\n");
}

async function handleRequest(request: Request, env: unknown, ctx: unknown): Promise<Response> {
  const url = new URL(request.url);
  const storeDomain = getStoreDomain();
  const isSameAsStoreDomain = url.hostname.toLowerCase() === storeDomain.toLowerCase();

  // 0. Sitemap & Robots
  if (url.pathname === "/sitemap.xml" && request.method === "GET") {
    const xml = await buildSitemapXml(getSiteOrigin(url));
    return new Response(xml, {
      status: 200,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
      },
    });
  }

  if (url.pathname === "/robots.txt" && request.method === "GET") {
    const origin = getSiteOrigin(url);
    const body = [
      "User-agent: *",
      "Allow: /",
      "Disallow: /api/",
      "Disallow: /account",
      "Disallow: /cart",
      "Disallow: /wishlist",
      "Disallow: /login",
      "Disallow: /register",
      "Disallow: /reset-password",
      `Sitemap: ${origin}/sitemap.xml`,
    ].join("\n");
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
      },
    });
  }

  // 1. Customer Reset Password & Account Activation Backend Endpoints
  if (url.pathname === "/api/customer/reset-password") {
    return await handleCustomerResetPassword(request);
  }
  if (url.pathname === "/api/customer/activate") {
    return await handleCustomerActivateAccount(request);
  }

  // 2. Shopify Email Click-Tracking Links: /_t/*
  // Shopify Email wraps all outgoing email links in /_t/c/v3/...
  // We resolve it against the Shopify store domain and redirect to the un-tracked target path.
  if (url.pathname.startsWith("/_t/")) {
    if (!isSameAsStoreDomain) {
      try {
        const shopifyTarget = `https://${storeDomain}${url.pathname}${url.search}`;
        const shopifyRes = await fetch(shopifyTarget, {
          method: "GET",
          headers: {
            "User-Agent": request.headers.get("user-agent") || "Mozilla/5.0",
            Accept: request.headers.get("accept") || "*/*",
          },
          redirect: "manual",
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        });

        const location = shopifyRes.headers.get("location");
        if (location) {
          const locUrl = new URL(location, url.origin);
          if (locUrl.pathname.startsWith("/account/reset/")) {
            const canonicalResetUrl = `https://${storeDomain}${locUrl.pathname}${locUrl.search}`;
            const destination = new URL(
              `/reset-password?reset_url=${encodeURIComponent(canonicalResetUrl)}`,
              url.origin,
            );
            return Response.redirect(destination.toString(), 302);
          }
          if (locUrl.pathname.startsWith("/account/activate/")) {
            const canonicalActivationUrl = `https://${storeDomain}${locUrl.pathname}${locUrl.search}`;
            const destination = new URL(
              `/reset-password?activation_url=${encodeURIComponent(canonicalActivationUrl)}`,
              url.origin,
            );
            return Response.redirect(destination.toString(), 302);
          }
          // Loop guard: never bounce back into /_t/* on this origin.
          if (
            (locUrl.origin === url.origin ||
              locUrl.hostname.includes("thegoldcrownjewellery.com")) &&
            !locUrl.pathname.startsWith("/_t/")
          ) {
            const destination = new URL(`${locUrl.pathname}${locUrl.search}`, url.origin);
            return Response.redirect(destination.toString(), 302);
          }
          if (
            (locUrl.protocol === "https:" || locUrl.protocol === "http:") &&
            locUrl.toString() !== url.toString() &&
            !locUrl.pathname.startsWith("/_t/")
          ) {
            return Response.redirect(locUrl.toString(), 302);
          }
        }
      } catch (err) {
        // Includes the timeout above: fall back to the home page instead of a platform 504.
        console.error("[server] Failed to proxy Shopify email tracking URL:", err);
      }
    }
    return Response.redirect(new URL("/", url.origin).toString(), 302);
  }

  // 3. Direct Fallback: /account/reset/:id/:token & /account/activate/:id/:token
  if (url.pathname.startsWith("/account/reset/")) {
    const shopifyResetUrl = `https://${storeDomain}${url.pathname}${url.search}`;
    const destination = new URL(
      `/reset-password?reset_url=${encodeURIComponent(shopifyResetUrl)}`,
      url.origin,
    );
    return Response.redirect(destination.toString(), 302);
  }

  if (url.pathname.startsWith("/account/activate/")) {
    const shopifyActivationUrl = `https://${storeDomain}${url.pathname}${url.search}`;
    const destination = new URL(
      `/reset-password?activation_url=${encodeURIComponent(shopifyActivationUrl)}`,
      url.origin,
    );
    return Response.redirect(destination.toString(), 302);
  }

  // 4. Shopify Hosted Paths (Checkout, Orders, Invoices, Discounts):
  // If a request arrives on the headless domain, redirect to Shopify's myshopify domain
  // (with a loop guard so we never redirect to the same host).
  if (isShopifyHostedPath(url.pathname) && !isSameAsStoreDomain) {
    const shopifyUrl = `https://${storeDomain}${url.pathname}${url.search}`;
    return Response.redirect(shopifyUrl, 302);
  }

  // 5. Route Shopify Customer Account API Auth Endpoints (BFF)
  if (url.pathname.startsWith("/api/auth/")) {
    try {
      switch (url.pathname) {
        case "/api/auth/login":
          return await handleAuthLogin(request, false);
        case "/api/auth/register":
          return await handleAuthLogin(request, true);
        case "/api/auth/callback":
          return await handleAuthCallback(request);
        case "/api/auth/session":
          return await handleAuthSession(request);
        case "/api/auth/logout":
          return await handleAuthLogout(request);
        case "/api/auth/graphql":
          return await handleCustomerGraphQLProxy(request);
        case "/api/auth/status":
          return handleAuthStatus();
      }
    } catch (authError) {
      // Never echo the raw message (e.g. SESSION_SECRET misconfiguration) to the browser.
      return authRouteErrorResponse(request, authError);
    }
  }

  try {
    const handler = await getServerEntry();
    const response = await handler.fetch(request, env, ctx);
    return await normalizeCatastrophicSsrResponse(response);
  } catch (error) {
    console.error(error);
    return new Response(renderErrorPage(), {
      status: 500,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    return withSecurityHeaders(await handleRequest(request, env, ctx));
  },
};
