/**
 * Shopify Storefront — product queries & response mappers
 *
 * Fetches every product (up to 250 per page, auto-paginates) from the
 * connected Headless storefront and normalises the shape to the app's
 * own `Product` interface so the rest of the UI needs no changes.
 */

import { shopifyFetch, type ShopifyFetchOptions } from "@/lib/shopify";
import type { Product, ShopifyProductDetail, ShopifyCollection } from "@/data/store";

// ─── Short-lived cache + in-flight de-duplication ─────────────────────────────
// The catalogue, home page, search, recommendations and recently-viewed all ask for the same
// data. Sharing one request (and reusing it for a minute) avoids hammering the Storefront API.
// Failed requests are never cached.

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { at: number; value: Promise<unknown> }>();

function memo<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value as Promise<T>;
  const value = load().catch((err) => {
    cache.delete(key);
    throw err;
  });
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** Test/maintenance hook: forget cached Storefront results. */
export function clearProductCache(): void {
  cache.clear();
}

// ─── GraphQL Fragments ─────────────────────────────────────────────────────────

// Catalogue reads tolerate a token without optional scopes (e.g. inventory): the denied fields
// (quantityAvailable) come back null instead of taking the whole catalogue down.
const READ: ShopifyFetchOptions = { allowPartial: true };

/** Variants per product on listing queries (cards). The PDP query pages through all of them. */
const LISTING_VARIANTS = 50;
const DETAIL_VARIANTS_PAGE = 250;

const VARIANT_FIELDS = /* GraphQL */ `
  fragment VariantFields on ProductVariant {
    id
    title
    availableForSale
    quantityAvailable
    selectedOptions {
      name
      value
    }
    price {
      amount
      currencyCode
    }
    compareAtPrice {
      amount
      currencyCode
    }
    image {
      url
      altText
    }
  }
`;

/** Everything about a product except its variants (whose page size differs per query). */
const PRODUCT_BASE_FIELDS = /* GraphQL */ `
  fragment ProductBaseFields on Product {
    id
    title
    handle
    productType
    tags
    createdAt
    description
    descriptionHtml
    availableForSale
    priceRange {
      minVariantPrice {
        amount
        currencyCode
      }
      maxVariantPrice {
        amount
        currencyCode
      }
    }
    compareAtPriceRange {
      minVariantPrice {
        amount
        currencyCode
      }
    }
    images(first: 10) {
      nodes {
        url
        altText
        width
        height
      }
    }
    collections(first: 10) {
      nodes {
        id
        handle
        title
      }
    }
    options {
      name
      optionValues {
        name
        swatch {
          color
          image {
            previewImage {
              url
            }
          }
        }
      }
    }
    seo {
      title
      description
    }
  }
`;

const PRODUCT_CORE_FIELDS = /* GraphQL */ `
  ${PRODUCT_BASE_FIELDS}
  ${VARIANT_FIELDS}
  fragment ProductCoreFields on Product {
    ...ProductBaseFields
    variants(first: ${LISTING_VARIANTS}) {
      nodes {
        ...VariantFields
      }
    }
  }
`;

// ─── Queries ──────────────────────────────────────────────────────────────────

const PRODUCTS_QUERY = /* GraphQL */ `
  ${PRODUCT_CORE_FIELDS}
  query GetAllProducts(
    $first: Int = 250
    $cursor: String
    $country: CountryCode = IN
    $language: LanguageCode = EN
  ) @inContext(country: $country, language: $language) {
    products(first: $first, after: $cursor, sortKey: CREATED_AT, reverse: true) {
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        ...ProductCoreFields
      }
    }
  }
`;

const PRODUCTS_BY_IDS_QUERY = /* GraphQL */ `
  ${PRODUCT_CORE_FIELDS}
  query GetProductsByIds(
    $ids: [ID!]!
    $country: CountryCode = IN
    $language: LanguageCode = EN
  ) @inContext(country: $country, language: $language) {
    nodes(ids: $ids) {
      ... on Product {
        ...ProductCoreFields
      }
    }
  }
`;

const PRODUCT_BY_HANDLE_QUERY = /* GraphQL */ `
  ${PRODUCT_BASE_FIELDS}
  ${VARIANT_FIELDS}
  query GetProductByHandle(
    $handle: String!
    $country: CountryCode = IN
    $language: LanguageCode = EN
  ) @inContext(country: $country, language: $language) {
    product(handle: $handle) {
      ...ProductBaseFields
      variants(first: ${DETAIL_VARIANTS_PAGE}) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          ...VariantFields
        }
      }
    }
  }
`;

const PRODUCT_VARIANTS_QUERY = /* GraphQL */ `
  ${VARIANT_FIELDS}
  query GetProductVariants(
    $handle: String!
    $cursor: String
    $country: CountryCode = IN
    $language: LanguageCode = EN
  ) @inContext(country: $country, language: $language) {
    product(handle: $handle) {
      variants(first: ${DETAIL_VARIANTS_PAGE}, after: $cursor) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          ...VariantFields
        }
      }
    }
  }
`;

const COLLECTION_QUERY = /* GraphQL */ `
  ${PRODUCT_CORE_FIELDS}
  query GetCollection(
    $handle: String!
    $cursor: String
    $country: CountryCode = IN
    $language: LanguageCode = EN
  ) @inContext(country: $country, language: $language) {
    collection(handle: $handle) {
      id
      title
      handle
      description
      image {
        url
        altText
      }
      products(first: 250, after: $cursor, sortKey: COLLECTION_DEFAULT) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          ...ProductCoreFields
        }
      }
    }
  }
`;

const COLLECTIONS_QUERY = /* GraphQL */ `
  query GetCollections($country: CountryCode = IN, $language: LanguageCode = EN)
  @inContext(country: $country, language: $language) {
    collections(first: 50, sortKey: TITLE) {
      nodes {
        id
        title
        handle
        description
        image {
          url
          altText
        }
      }
    }
  }
`;

const PREDICTIVE_SEARCH_QUERY = /* GraphQL */ `
  ${PRODUCT_CORE_FIELDS}
  query PredictiveSearch(
    $query: String!
    $country: CountryCode = IN
    $language: LanguageCode = EN
  ) @inContext(country: $country, language: $language) {
    predictiveSearch(query: $query, types: [PRODUCT]) {
      products {
        ...ProductCoreFields
      }
    }
  }
`;

const PRODUCT_RECOMMENDATIONS_QUERY = /* GraphQL */ `
  ${PRODUCT_CORE_FIELDS}
  query ProductRecommendations(
    $productId: ID!
    $country: CountryCode = IN
    $language: LanguageCode = EN
  ) @inContext(country: $country, language: $language) {
    productRecommendations(productId: $productId) {
      ...ProductCoreFields
    }
  }
`;

const URL_REDIRECT_QUERY = /* GraphQL */ `
  query GetUrlRedirect($query: String!) {
    urlRedirects(first: 1, query: $query) {
      nodes {
        path
        target
      }
    }
  }
`;

const SHOP_POLICIES_QUERY = /* GraphQL */ `
  query GetShopPolicies($country: CountryCode = IN, $language: LanguageCode = EN)
  @inContext(country: $country, language: $language) {
    shop {
      privacyPolicy {
        title
        body
        url
      }
      refundPolicy {
        title
        body
        url
      }
      shippingPolicy {
        title
        body
        url
      }
      termsOfService {
        title
        body
        url
      }
    }
  }
`;

// ─── Raw Shopify types ─────────────────────────────────────────────────────────

export interface ShopifyVariantNode {
  id: string;
  title: string;
  availableForSale: boolean;
  /** null without the inventory scope (partial data) or when inventory isn't tracked. */
  quantityAvailable: number | null;
  selectedOptions: { name: string; value: string }[];
  price: { amount: string; currencyCode: string };
  compareAtPrice: { amount: string; currencyCode: string } | null;
  image: { url: string; altText: string | null } | null;
}

export interface ShopifyOptionValueNode {
  name: string;
  swatch?: {
    color: string | null;
    image: { previewImage: { url: string } | null } | null;
  } | null;
}

export interface ShopifyProductNode {
  id: string;
  title: string;
  handle: string;
  productType: string;
  tags: string[] | null;
  createdAt: string;
  description: string;
  descriptionHtml: string;
  availableForSale: boolean;
  priceRange: {
    minVariantPrice: { amount: string; currencyCode: string };
    maxVariantPrice: { amount: string; currencyCode: string };
  };
  compareAtPriceRange: {
    minVariantPrice: { amount: string; currencyCode: string };
  };
  images: { nodes: { url: string; altText: string | null; width?: number; height?: number }[] };
  collections?: { nodes: { id: string; handle: string; title: string }[] };
  variants: {
    pageInfo?: { hasNextPage: boolean; endCursor: string | null };
    nodes: ShopifyVariantNode[];
  };
  /** `optionValues` replaces the deprecated `values` list (kept optional for old fixtures). */
  options: { name: string; optionValues?: ShopifyOptionValueNode[]; values?: string[] }[];
  seo: { title: string | null; description: string | null };
}

interface ProductsQueryResponse {
  products: {
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    nodes: ShopifyProductNode[];
  };
}

interface ProductByHandleResponse {
  product: ShopifyProductNode | null;
}

interface ProductVariantsResponse {
  product: {
    variants: {
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
      nodes: ShopifyVariantNode[];
    };
  } | null;
}

interface CollectionQueryResponse {
  collection: {
    id: string;
    title: string;
    handle: string;
    description: string;
    image: { url: string; altText: string | null } | null;
    products: {
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
      nodes: ShopifyProductNode[];
    };
  } | null;
}

interface CollectionsQueryResponse {
  collections: {
    nodes: {
      id: string;
      title: string;
      handle: string;
      description: string;
      image: { url: string; altText: string | null } | null;
    }[];
  };
}

interface PredictiveSearchResponse {
  predictiveSearch: {
    products: ShopifyProductNode[];
  } | null;
}

interface ProductRecommendationsResponse {
  /** Shopify returns null when it has no recommendations for the product. */
  productRecommendations: ShopifyProductNode[] | null;
}

interface ProductsByIdsResponse {
  nodes: (ShopifyProductNode | null)[];
}

interface UrlRedirectResponse {
  urlRedirects?: {
    nodes: { path: string; target: string }[];
  };
}

export interface ShopPolicy {
  title: string;
  body: string;
  url: string;
}

export interface ShopPolicies {
  privacyPolicy: ShopPolicy | null;
  refundPolicy: ShopPolicy | null;
  shippingPolicy: ShopPolicy | null;
  termsOfService: ShopPolicy | null;
}

interface ShopPoliciesResponse {
  shop: ShopPolicies;
}

// ─── Mapper ────────────────────────────────────────────────────────────────────

/** Swatch data for one option value (colour hex and/or image), as set in Shopify Admin. */
export interface ProductOptionSwatch {
  value: string;
  color: string | null;
  image: string | null;
}

/**
 * The app's option shape (`{ name, values }`), plus the swatches Shopify returns for them.
 * `swatches` is extra runtime data until `ShopifyProductDetail.options` declares it.
 */
export interface MappedProductOption {
  name: string;
  values: string[];
  swatches: ProductOptionSwatch[];
}

function mapOptions(
  options: ShopifyProductNode["options"] | null | undefined,
): MappedProductOption[] {
  return (options ?? []).map((o) => {
    const optionValues: ShopifyOptionValueNode[] =
      o.optionValues ?? (o.values ?? []).map((name) => ({ name }));
    return {
      name: o.name,
      values: optionValues.map((v) => v.name),
      swatches: optionValues
        .filter((v) => v.swatch?.color || v.swatch?.image?.previewImage?.url)
        .map((v) => ({
          value: v.name,
          color: v.swatch?.color ?? null,
          image: v.swatch?.image?.previewImage?.url ?? null,
        })),
    };
  });
}

const toAmount = (money: { amount: string } | null | undefined): number =>
  money ? parseFloat(money.amount) || 0 : 0;

/**
 * The "was" price to show next to the product's from-price, taken only from a variant that is
 * actually sold at that from-price. Pairing the product-wide minimum price with the product-wide
 * minimum compare-at could mix two different variants and claim a saving that doesn't exist.
 */
function cardCompareAtPrice(
  price: number,
  variants: { price: number; compareAtPrice: number | null }[],
  productLevelCompareAt: number,
): number | null {
  if (variants.length === 0) {
    return productLevelCompareAt > price ? productLevelCompareAt : null;
  }
  let best: number | null = null;
  for (const v of variants) {
    if (Math.abs(v.price - price) > 0.005) continue;
    if (v.compareAtPrice != null && v.compareAtPrice > price) {
      best = best == null ? v.compareAtPrice : Math.max(best, v.compareAtPrice);
    }
  }
  // If the cheapest variant isn't among the loaded ones, make no sale claim.
  return best;
}

/**
 * Normalises a Shopify product node to the app's Product shape.
 */
export function mapShopifyProduct(node: ShopifyProductNode): Product {
  const collNodes = node.collections?.nodes ?? [];
  const collHandles: string[] = collNodes.map((c) => c.handle.toLowerCase());

  // Determine category from Shopify collection or productType
  const rawType = node.productType?.trim() ?? "";
  const primaryColl =
    collHandles.find((h: string) => h !== "frontpage" && h !== "products") ??
    collHandles[0] ??
    "jewellery";

  const category = rawType
    ? rawType
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/(^-|-$)/g, "")
    : primaryColl;

  const tags = (node.tags ?? []).map((t) => t.toLowerCase());
  const festive = tags.some((t) => t.includes("festive") || t.includes("bridal"));

  const price = toAmount(node.priceRange.minVariantPrice);

  const images = (node.images?.nodes ?? []).map((img) => img.url);
  const image = images[0] ?? "";

  const variantNodes = node.variants?.nodes ?? [];
  const variants = variantNodes.map((v) => ({
    id: v.id,
    title: v.title,
    availableForSale: v.availableForSale,
    quantityAvailable: v.quantityAvailable ?? null,
    selectedOptions: v.selectedOptions,
    price: toAmount(v.price),
    compareAtPrice: v.compareAtPrice ? toAmount(v.compareAtPrice) : null,
    image: v.image?.url ?? null,
  }));

  const compareAtPrice = cardCompareAtPrice(
    price,
    variants,
    toAmount(node.compareAtPriceRange?.minVariantPrice),
  );

  const variantTitles = variantNodes.length > 0 ? variantNodes.map((v) => v.title) : ["Default"];

  // Build full detail object
  const options: MappedProductOption[] = mapOptions(node.options);
  const detail: ShopifyProductDetail = {
    shopifyId: node.id,
    description: node.description,
    descriptionHtml: node.descriptionHtml,
    availableForSale: node.availableForSale,
    images,
    variants,
    options,
    currencyCode: node.priceRange.minVariantPrice.currencyCode,
    compareAtPrice,
    maxPrice: toAmount(node.priceRange.maxVariantPrice),
    seo: node.seo,
  };

  return {
    id: node.id.split("/").at(-1) ?? node.id,
    shopifyId: node.id,
    slug: node.handle,
    name: node.title,
    category,
    collections: collHandles,
    price,
    compareAtPrice,
    image,
    date: node.createdAt.split("T")[0] ?? node.createdAt,
    variants: variantTitles,
    festive,
    detail,
    availableForSale: node.availableForSale,
  };
}

// ─── Public API ────────────────────────────────────────────────────────────────

/**
 * Fetches all products from the Shopify Storefront API, paginating automatically.
 */
export function fetchAllShopifyProducts(): Promise<Product[]> {
  return memo("all-products", loadAllShopifyProducts);
}

/**
 * Fetches a bounded slice of newest products (for homepage spotlight / new arrivals)
 * without downloading the entire store catalogue.
 */
export function fetchFeaturedShopifyProducts(limit = 8): Promise<Product[]> {
  const first = Math.max(1, Math.min(50, limit));
  return memo(`featured:${first}`, async () => {
    const res = await shopifyFetch<ProductsQueryResponse>(
      PRODUCTS_QUERY,
      { first, cursor: null },
      READ,
    );
    return (res.products?.nodes ?? []).map(mapShopifyProduct);
  });
}

/**
 * Fetches specific products by Shopify GID (or numeric ID) via `nodes(ids:)`.
 */
export async function fetchProductsByIds(ids: string[]): Promise<Product[]> {
  const normalized = [...new Set(ids.filter(Boolean))].map((id) =>
    id.startsWith("gid://") ? id : `gid://shopify/Product/${id}`,
  );
  if (normalized.length === 0) return [];
  const key = `nodes:${normalized.join(",")}`;
  return memo(key, async () => {
    const res = await shopifyFetch<ProductsByIdsResponse>(
      PRODUCTS_BY_IDS_QUERY,
      { ids: normalized },
      READ,
    );
    return (res.nodes ?? [])
      .filter((n): n is ShopifyProductNode => Boolean(n && n.id && n.handle))
      .map(mapShopifyProduct);
  });
}

async function loadAllShopifyProducts(): Promise<Product[]> {
  const allProducts: Product[] = [];
  let cursor: string | null = null;
  let hasNextPage = true;

  while (hasNextPage) {
    const res: ProductsQueryResponse = await shopifyFetch<ProductsQueryResponse>(
      PRODUCTS_QUERY,
      { cursor },
      READ,
    );
    const nodes: ShopifyProductNode[] = res.products.nodes;
    const pi: ProductsQueryResponse["products"]["pageInfo"] = res.products.pageInfo;
    allProducts.push(...nodes.map(mapShopifyProduct));
    hasNextPage = pi.hasNextPage;
    cursor = pi.endCursor;
  }

  return allProducts;
}

/**
 * Fetches a single product by its handle (slug), with every variant (paged, not capped).
 */
export function fetchProductByHandle(handle: string): Promise<Product | null> {
  return memo(`product:${handle}`, async () => {
    const response = await shopifyFetch<ProductByHandleResponse>(
      PRODUCT_BY_HANDLE_QUERY,
      { handle },
      READ,
    );
    const node = response.product;
    if (!node) return null;

    const variants = [...(node.variants?.nodes ?? [])];
    let pageInfo = node.variants?.pageInfo;
    while (pageInfo?.hasNextPage && pageInfo.endCursor) {
      const more: ProductVariantsResponse = await shopifyFetch<ProductVariantsResponse>(
        PRODUCT_VARIANTS_QUERY,
        { handle, cursor: pageInfo.endCursor },
        READ,
      );
      const page = more.product?.variants;
      if (!page) break;
      variants.push(...page.nodes);
      pageInfo = page.pageInfo;
    }

    return mapShopifyProduct({ ...node, variants: { nodes: variants } });
  });
}

/**
 * Fetches all products in a specific Shopify collection by handle.
 */
export function fetchCollectionProducts(
  handle: string,
): Promise<{ products: Product[]; title: string; description: string } | null> {
  return memo(`collection:${handle}`, () => loadCollectionProducts(handle));
}

async function loadCollectionProducts(
  handle: string,
): Promise<{ products: Product[]; title: string; description: string } | null> {
  const allProducts: Product[] = [];
  let cursor: string | null = null;
  let hasNextPage = true;
  let collectionMeta: { title: string; description: string } | null = null;

  while (hasNextPage) {
    const colRes: CollectionQueryResponse = await shopifyFetch<CollectionQueryResponse>(
      COLLECTION_QUERY,
      { handle, cursor },
      READ,
    );
    if (!colRes.collection) return null;

    if (!collectionMeta) {
      collectionMeta = {
        title: colRes.collection.title,
        description: colRes.collection.description,
      };
    }

    allProducts.push(...colRes.collection.products.nodes.map(mapShopifyProduct));
    hasNextPage = colRes.collection.products.pageInfo.hasNextPage;
    cursor = colRes.collection.products.pageInfo.endCursor;
  }

  return {
    products: allProducts,
    title: collectionMeta?.title ?? handle,
    description: collectionMeta?.description ?? "",
  };
}

/**
 * Fetches all collections from Shopify.
 */
export function fetchCollections(): Promise<ShopifyCollection[]> {
  return memo("collections", async () => {
    const response = await shopifyFetch<CollectionsQueryResponse>(
      COLLECTIONS_QUERY,
      undefined,
      READ,
    );
    return (response.collections?.nodes ?? [])
      .filter((c) => c.handle !== "frontpage")
      .map((c) => ({
        id: c.id,
        title: c.title,
        handle: c.handle,
        description: c.description || "",
        image: c.image?.url ?? null,
        productsCount: 0,
      }));
  });
}

/**
 * Predictive / full-text search across products.
 */
export async function searchShopifyProducts(query: string): Promise<Product[]> {
  if (!query.trim()) return [];
  const response = await shopifyFetch<PredictiveSearchResponse>(
    PREDICTIVE_SEARCH_QUERY,
    { query },
    READ,
  );
  return (response.predictiveSearch?.products ?? []).map(mapShopifyProduct);
}

/**
 * Fetches product recommendations for a given Shopify product GID.
 */
export async function fetchProductRecommendations(productId: string): Promise<Product[]> {
  const response = await shopifyFetch<ProductRecommendationsResponse>(
    PRODUCT_RECOMMENDATIONS_QUERY,
    { productId },
    READ,
  );
  return (response.productRecommendations ?? []).map(mapShopifyProduct);
}

/**
 * Resolves a Shopify URL redirect (e.g. for renamed products or collections).
 * Best-effort: returns null when none exists or on error.
 */
export async function fetchUrlRedirect(path: string): Promise<string | null> {
  const clean = path.startsWith("/") ? path : `/${path}`;
  try {
    const response = await shopifyFetch<UrlRedirectResponse>(
      URL_REDIRECT_QUERY,
      { query: `path:${clean}` },
      READ,
    );
    const hit = response.urlRedirects?.nodes?.find((r) => r.path === clean) ?? response.urlRedirects?.nodes?.[0];
    return hit?.target ?? null;
  } catch {
    return null;
  }
}

/**
 * Fetches the store's published policies (shipping, returns/refund, privacy, terms) from Shopify.
 */
export function fetchShopPolicies(): Promise<ShopPolicies> {
  return memo("shop-policies", async () => {
    const response = await shopifyFetch<ShopPoliciesResponse>(SHOP_POLICIES_QUERY, undefined, READ);
    return response.shop;
  });
}
