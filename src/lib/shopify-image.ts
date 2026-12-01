/**
 * Helpers for Shopify CDN responsive images (`?width=...` & `srcSet`).
 * Non-Shopify URLs (local bundled assets, external placeholders) are left untouched.
 */

export function isShopifyCdnUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const { hostname, protocol } = new URL(url);
    return (
      (protocol === "https:" || protocol === "http:") &&
      (hostname === "cdn.shopify.com" || hostname.endsWith(".shopifycdn.com"))
    );
  } catch {
    return false;
  }
}

export function shopifyImageUrl(url: string, width: number): string {
  if (!isShopifyCdnUrl(url)) return url;
  const parsed = new URL(url);
  parsed.searchParams.set("width", String(width));
  return parsed.toString();
}

export function shopifySrcSet(
  url: string | null | undefined,
  widths: readonly number[] = [400, 640, 960],
): string | undefined {
  if (!isShopifyCdnUrl(url)) return undefined;
  return widths.map((w) => `${shopifyImageUrl(url, w)} ${w}w`).join(", ");
}

