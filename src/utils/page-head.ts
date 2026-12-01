import { campaign } from "@/data/store";

/**
 * Public site origin used for canonical links and absolute Open Graph URLs,
 * e.g. https://www.example.com. Set VITE_SITE_URL in the hosting environment.
 * Without it, canonical/og:url are omitted (crawlers ignore relative values).
 */
const SITE_URL = ((import.meta.env["VITE_SITE_URL"] as string | undefined) ?? "")
  .trim()
  .replace(/\/+$/, "");

export interface PageHeadOptions {
  /** Absolute (e.g. Shopify CDN) or site-relative image for og:image / twitter:image. */
  image?: string;
  /** og:type, defaults to "website" (use "product" on product pages). */
  type?: string;
  /** Keep thin/private pages (account, cart, login…) out of search results. */
  noindex?: boolean;
}

/** Resolves a path against VITE_SITE_URL; returns undefined when it cannot be made absolute. */
export function absoluteUrl(pathOrUrl: string): string | undefined {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  if (!SITE_URL) return undefined;
  return `${SITE_URL}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
}

export function pageHead(
  title: string,
  description: string,
  path: string,
  options: PageHeadOptions = {},
) {
  const url = absoluteUrl(path);
  const image = absoluteUrl(options.image ?? campaign);

  const meta: Record<string, string>[] = [
    { title },
    { name: "description", content: description },
    { property: "og:title", content: title },
    { property: "og:description", content: description },
    { property: "og:type", content: options.type ?? "website" },
    { name: "twitter:card", content: "summary_large_image" },
  ];
  if (url) meta.push({ property: "og:url", content: url });
  if (image) {
    meta.push({ property: "og:image", content: image });
    meta.push({ name: "twitter:image", content: image });
  }
  if (options.noindex) meta.push({ name: "robots", content: "noindex, follow" });

  return {
    meta,
    links: url ? [{ rel: "canonical", href: url }] : [],
  };
}
