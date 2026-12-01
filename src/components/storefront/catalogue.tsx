import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { X, Gem, Sparkles, ArrowUpDown, Search, SearchX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { categories, type Product } from "@/data/store";
import { commerce } from "@/services/commerce";
import { ProductCard } from "./product-card";
import { ProductGridSkeleton } from "./product-grid-skeleton";

// ─── URL state ────────────────────────────────────────────────────────────────
// Sort, filters, query and "Load more" depth live in the URL so Back from a product
// page restores the same grid, and filtered views can be shared.

export type CatalogueSort =
  "featured" | "relevance" | "newest" | "price-low" | "price-high" | "in-stock";

export type CataloguePriceBand = "under-500" | "500-1000" | "over-1000";

// Every key may be explicitly `undefined`: the router merges the raw URL params with what
// validateSearch returns, so an invalid value is only dropped if it is overwritten, and
// `undefined` is how a change removes a key from the URL.
export interface CatalogueSearch {
  /** Search text (only read on /search). */
  q?: string | undefined;
  /** Category slug filter (only read on /shop). */
  category?: string | undefined;
  /** Omitted = the page's default order. */
  sort?: CatalogueSort | undefined;
  /** How many pages of PAGE_SIZE are shown; omitted = 1. */
  page?: number | undefined;
  price?: CataloguePriceBand | undefined;
  inStock?: boolean | undefined;
}

const PAGE_SIZE = 12;
const MAX_PAGE = 50;
const MAX_QUERY_LENGTH = 120;
const SEARCH_DEBOUNCE_MS = 300;

const SORT_LABELS: Record<CatalogueSort, string> = {
  featured: "Featured",
  relevance: "Most Relevant",
  newest: "Newest First",
  "price-low": "Price: Low to High",
  "price-high": "Price: High to Low",
  "in-stock": "Available Pieces First",
};

type CatalogueMode = "all" | "collection" | "search";

/** First entry is the default for that page and is never written to the URL. */
const SORTS_BY_MODE: Record<CatalogueMode, CatalogueSort[]> = {
  all: ["newest", "price-low", "price-high", "in-stock"],
  // "Featured" keeps the order Shopify returns for the collection.
  collection: ["featured", "newest", "price-low", "price-high", "in-stock"],
  // "Most Relevant" keeps Shopify's search ranking.
  search: ["relevance", "newest", "price-low", "price-high", "in-stock"],
};

const PRICE_BANDS: { id: CataloguePriceBand; label: string; test: (price: number) => boolean }[] = [
  { id: "under-500", label: "Under ₹500", test: (p) => p < 500 },
  { id: "500-1000", label: "₹500 – ₹1,000", test: (p) => p >= 500 && p <= 1000 },
  { id: "over-1000", label: "Over ₹1,000", test: (p) => p > 1000 },
];

const SORT_VALUES = new Set<string>(Object.keys(SORT_LABELS));
const PRICE_VALUES = new Set<string>(PRICE_BANDS.map((b) => b.id));
const CATEGORY_VALUES = new Set<string>(categories.map((c) => c.slug));

const CATEGORY_ALIASES: Record<string, string[]> = {
  necklaces: ["necklaces", "necklace", "necklace-sets"],
  earrings: ["earrings", "earring"],
  bracelets: ["bracelets", "bracelet", "bangles-bracelets"],
  bangles: ["bangles", "bangle"],
  ring: ["ring", "rings"],
};

function matchesCategory(product: Product, slug: string): boolean {
  const candidates = CATEGORY_ALIASES[slug] ?? [slug];
  const colls = product.collections ?? [];
  return candidates.some((c) => product.category === c || colls.includes(c));
}

/**
 * `validateSearch` for /shop, /search and /collections/$slug. Never throws: unknown or
 * malformed values become `undefined` so an old or hand-edited link still opens the page.
 */
export function validateCatalogueSearch(raw: Record<string, unknown>): CatalogueSearch {
  const { q: rawQ, category: rawCategory, sort, page: rawPage, price, inStock } = raw;

  // The router JSON-parses values, so `?q=925` arrives as a number.
  const q = typeof rawQ === "string" ? rawQ : typeof rawQ === "number" ? String(rawQ) : "";
  const page = typeof rawPage === "string" ? Number(rawPage) : rawPage;
  const cat = typeof rawCategory === "string" ? rawCategory.trim().toLowerCase() : "";

  return {
    q: q.trim().slice(0, MAX_QUERY_LENGTH) || undefined,
    category: CATEGORY_VALUES.has(cat) ? cat : undefined,
    sort: typeof sort === "string" && SORT_VALUES.has(sort) ? (sort as CatalogueSort) : undefined,
    page:
      typeof page === "number" && Number.isInteger(page) && page > 1
        ? Math.min(page, MAX_PAGE)
        : undefined,
    price:
      typeof price === "string" && PRICE_VALUES.has(price)
        ? (price as CataloguePriceBand)
        : undefined,
    inStock: inStock === true || inStock === "true" ? true : undefined,
  };
}

/**
 * The next URL state: every catalogue key is present, and empty or default values are
 * `undefined` so they leave the URL (`/shop` rather than `/shop?page=1`). Routes merge it
 * over the current params, which keeps unrelated ones such as `utm_source`.
 */
function nextSearch(search: CatalogueSearch, mode: CatalogueMode): CatalogueSearch {
  const valid = validateCatalogueSearch({ ...search });
  return {
    ...valid,
    q: mode === "search" ? valid.q : undefined,
    category: mode === "all" ? valid.category : undefined,
    sort: valid.sort === SORTS_BY_MODE[mode][0] ? undefined : valid.sort,
  };
}

function titleCase(slug: string): string {
  return slug.replaceAll("-", " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function sortProducts(products: Product[], sort: CatalogueSort): Product[] {
  // Array#sort is stable, so ties keep Shopify's order.
  const list = [...products];
  switch (sort) {
    case "price-low":
      return list.sort((a, b) => a.price - b.price);
    case "price-high":
      return list.sort((a, b) => b.price - a.price);
    case "in-stock":
      return list.sort(
        (a, b) => (b.availableForSale !== false ? 1 : 0) - (a.availableForSale !== false ? 1 : 0),
      );
    case "newest":
      return list.sort((a, b) => b.date.localeCompare(a.date));
    default:
      return list; // featured / relevance: Shopify's own order
  }
}

// Shared with the header's predictive search, so "View all" reuses its results.
const searchQueryKey = (q: string) => ["commerce", "search", q] as const;
const QUERY_OPTIONS = { staleTime: 60_000, retry: false } as const;

// ─── Component ────────────────────────────────────────────────────────────────

interface CatalogueProps {
  /** Shopify collection handle (from /collections/$slug). */
  collection?: string;
  searchPage?: boolean;
  /** URL search params. Uncontrolled (local state) when omitted. */
  search?: CatalogueSearch;
  /**
   * Receives the next value of every catalogue key (`undefined` = remove it). Routes
   * merge it into the URL search params.
   */
  onSearchChange?: (next: CatalogueSearch) => void;
}

export function Catalogue({
  collection,
  searchPage = false,
  search: controlledSearch,
  onSearchChange,
}: CatalogueProps) {
  const mode: CatalogueMode = searchPage ? "search" : collection ? "collection" : "all";

  const [localSearch, setLocalSearch] = useState<CatalogueSearch>({});
  // Re-validated here too, so a stray value can never reach the filters or the slice.
  const search = validateCatalogueSearch({ ...(controlledSearch ?? localSearch) });
  const setSearch = (patch: CatalogueSearch) => {
    const next = nextSearch({ ...search, ...patch }, mode);
    if (onSearchChange) onSearchChange(next);
    else setLocalSearch(next);
  };

  const sortOptions = SORTS_BY_MODE[mode];
  const sort: CatalogueSort =
    search.sort && sortOptions.includes(search.sort) ? search.sort : sortOptions[0]!;
  const page = search.page ?? 1;
  const urlQuery = mode === "search" ? (search.q ?? "").trim() : "";

  // ── Data: one query per mode; react-query keeps results across navigation, so Back
  //    from a product page renders the grid immediately and scroll restoration works.
  const listQuery = useQuery({
    queryKey: ["commerce", "products"],
    queryFn: () => commerce.listProducts(),
    enabled: mode === "all",
    ...QUERY_OPTIONS,
  });
  const collectionQuery = useQuery({
    queryKey: ["commerce", "collection", collection ?? ""],
    queryFn: () => commerce.getCollectionProducts(collection ?? ""),
    enabled: mode === "collection",
    ...QUERY_OPTIONS,
  });
  const searchQuery = useQuery({
    queryKey: searchQueryKey(urlQuery),
    queryFn: () => commerce.searchProducts(urlQuery),
    enabled: mode === "search" && urlQuery.length > 0,
    ...QUERY_OPTIONS,
  });

  const active = mode === "all" ? listQuery : mode === "collection" ? collectionQuery : searchQuery;
  const enabled = mode !== "search" || urlQuery.length > 0;
  // A failed background refetch keeps the last good data, so only show the error
  // state when there is nothing to show.
  const hasData = active.data !== undefined;
  const loading = enabled && !hasData && active.isPending;
  const failed = enabled && !hasData && active.isError;
  const collectionData = collectionQuery.data;
  // null = Shopify has no collection with this handle (an empty collection is [] instead).
  const collectionMissing = mode === "collection" && collectionData === null;

  const products: Product[] = useMemo(() => {
    if (mode === "all") return listQuery.data ?? [];
    if (mode === "collection") return collectionData?.products ?? [];
    return urlQuery ? (searchQuery.data ?? []) : [];
  }, [mode, listQuery.data, collectionData, searchQuery.data, urlQuery]);

  const filtered = useMemo(() => {
    const band = PRICE_BANDS.find((b) => b.id === search.price);
    const activeCat = mode === "all" ? search.category : undefined;
    const kept = products.filter(
      (p) =>
        (!activeCat || matchesCategory(p, activeCat)) &&
        (!search.inStock || p.availableForSale !== false) &&
        (!band || band.test(p.price)),
    );
    return sortProducts(kept, sort);
  }, [mode, products, search.category, search.price, search.inStock, sort]);

  const visible = filtered.slice(0, page * PAGE_SIZE);
  const hasFilters = !!(mode === "all" && search.category) || !!search.price || !!search.inStock;
  const ready = enabled && hasData && !collectionMissing;

  // ── Titles: Shopify's collection title once loaded; brand data / slug before that.
  let displayTitle = "Shop All Jewellery";
  if (mode === "search") {
    displayTitle = urlQuery ? `Results for “${urlQuery}”` : "Search Jewellery";
  } else if (mode === "collection" && collection) {
    const shopifyTitle = collectionData?.title?.trim();
    displayTitle =
      shopifyTitle && shopifyTitle !== collection
        ? shopifyTitle
        : (categories.find((c) => c.slug === collection)?.name ?? titleCase(collection));
  }
  const description = mode === "collection" ? collectionData?.description?.trim() : "";

  const resetFilters = () =>
    setSearch({ category: undefined, price: undefined, inStock: undefined, page: undefined });

  // ── Search box (search page only): local draft, debounced into ?q=.
  const [draft, setDraft] = useState(urlQuery);
  const [syncedQuery, setSyncedQuery] = useState(urlQuery);
  if (syncedQuery !== urlQuery) {
    // ?q= changed from outside (header search, Back/Forward): show it in the box.
    setSyncedQuery(urlQuery);
    if (draft.trim() !== urlQuery) setDraft(urlQuery);
  }

  const commitQueryRef = useRef<(q: string) => void>(() => {});
  useEffect(() => {
    commitQueryRef.current = (q: string) => setSearch({ q: q || undefined, page: undefined });
  });

  useEffect(() => {
    if (mode !== "search") return;
    const next = draft.trim();
    if (next === urlQuery) return;
    const timer = setTimeout(() => commitQueryRef.current(next), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [mode, draft, urlQuery]);

  const searchInputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="page-width catalogue pt-4 pb-16">
      {mode === "search" && (
        <form
          role="search"
          className="search-form max-w-md mx-auto my-6 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const next = draft.trim();
            if (next !== urlQuery) commitQueryRef.current(next);
          }}
        >
          <input
            ref={searchInputRef}
            type="search"
            className="field flex-1 px-4 py-2 border rounded-md text-sm"
            aria-label="Search jewellery"
            enterKeyHint="search"
            autoComplete="off"
            placeholder="Search necklaces, earrings, bangles…"
            value={draft}
            maxLength={MAX_QUERY_LENGTH}
            onChange={(e) => setDraft(e.target.value)}
          />
          {draft && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Clear search"
              onClick={() => {
                setDraft("");
                commitQueryRef.current("");
                searchInputRef.current?.focus();
              }}
            >
              <X size={16} />
            </Button>
          )}
        </form>
      )}

      <div className="catalogue-toolbar flex flex-wrap items-center justify-between gap-4 py-4 border-b border-border mb-8">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="font-serif text-2xl sm:text-3xl font-medium tracking-tight text-foreground">
              {displayTitle}
            </h1>
            <span
              className="text-xs sm:text-sm text-muted-foreground font-medium"
              role="status"
              aria-live="polite"
            >
              {ready && products.length > 0
                ? `(${filtered.length} ${filtered.length === 1 ? "piece" : "pieces"})`
                : ""}
            </span>
            {hasFilters && (
              <Button
                variant="ghost"
                size="sm"
                onClick={resetFilters}
                className="text-xs text-primary h-7 px-2 hover:bg-primary/10"
              >
                Reset filters
              </Button>
            )}
          </div>
          {description && (
            <p className="mt-2 max-w-2xl text-sm text-muted-foreground leading-relaxed">
              {description}
            </p>
          )}
        </div>

        {enabled && !collectionMissing && (
          <div className="flex flex-wrap items-center gap-3 w-full lg:w-auto">
            <select
              className="field min-h-11 text-xs sm:text-sm py-1.5 px-3 border rounded bg-background"
              value={search.price ?? ""}
              onChange={(e) =>
                setSearch({
                  price: (e.target.value || undefined) as CataloguePriceBand | undefined,
                  page: undefined,
                })
              }
              aria-label="Filter by price"
            >
              <option value="">Any price</option>
              {PRICE_BANDS.map((band) => (
                <option key={band.id} value={band.id}>
                  {band.label}
                </option>
              ))}
            </select>

            <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-xs sm:text-sm text-foreground">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={!!search.inStock}
                onChange={(e) =>
                  setSearch({ inStock: e.target.checked || undefined, page: undefined })
                }
              />
              In stock only
            </label>

            <div className="flex items-center gap-2">
              <ArrowUpDown size={14} className="text-muted-foreground" aria-hidden="true" />
              <select
                className="field min-h-11 text-xs sm:text-sm py-1.5 px-3 border rounded bg-background"
                value={sort}
                onChange={(e) =>
                  setSearch({ sort: e.target.value as CatalogueSort, page: undefined })
                }
                aria-label="Sort products"
              >
                {sortOptions.map((option) => (
                  <option key={option} value={option}>
                    {SORT_LABELS[option]}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
      </div>

      {mode === "all" && (
        <div
          className="flex flex-wrap items-center gap-2 mb-6"
          role="group"
          aria-label="Filter by category"
        >
          <Button
            type="button"
            size="sm"
            variant={!search.category ? "default" : "outline"}
            aria-pressed={!search.category}
            className="min-h-11 sm:min-h-9 rounded-full px-4"
            onClick={() => setSearch({ category: undefined, page: undefined })}
          >
            All Jewellery
          </Button>
          {categories.map((cat) => {
            const activeCat = search.category === cat.slug;
            return (
              <Button
                key={cat.slug}
                type="button"
                size="sm"
                variant={activeCat ? "default" : "outline"}
                aria-pressed={activeCat}
                className="min-h-11 sm:min-h-9 rounded-full px-4"
                onClick={() =>
                  setSearch({ category: activeCat ? undefined : cat.slug, page: undefined })
                }
              >
                {cat.name}
              </Button>
            );
          })}
        </div>
      )}

      {/* Loading skeleton — rendered in the real .product-grid so the layout
          does not jump (CLS) when products arrive. */}
      {loading && <ProductGridSkeleton count={8} />}

      {failed && (
        <div className="empty-state text-center py-16" role="alert">
          <Gem size={42} className="mx-auto text-primary mb-3" />
          <h2 className="text-2xl font-serif mb-2">
            {mode === "search" ? "Search is unavailable right now" : "Could not load the catalogue"}
          </h2>
          <p className="text-sm text-muted-foreground max-w-md mx-auto mb-4">
            Please check your connection and try again.
          </p>
          <Button
            variant="outline"
            onClick={() => void active.refetch()}
            disabled={active.isFetching}
          >
            {active.isFetching ? "Trying again…" : "Try Again"}
          </Button>
        </div>
      )}

      {mode === "search" && !urlQuery && (
        <EmptyState icon={<Search size={40} className="mx-auto text-primary mb-3" />}>
          <h2 className="font-serif text-2xl font-normal mb-2">What are you looking for?</h2>
          <p className="text-sm text-muted-foreground mb-6 leading-relaxed">
            Search by piece, style or occasion, for example “kundan”, “jhumka” or “bangles”. Or
            browse a collection:
          </p>
          <CategoryLinks />
        </EmptyState>
      )}

      {collectionMissing && (
        <EmptyState icon={<SearchX size={40} className="mx-auto text-primary mb-3" />}>
          <h2 className="font-serif text-2xl font-normal mb-2">Collection not found</h2>
          <p className="text-sm text-muted-foreground mb-6 leading-relaxed">
            We couldn’t find this collection. It may have been renamed or retired.
          </p>
          <Button asChild className="px-6">
            <Link to="/shop">Explore All Pieces</Link>
          </Button>
        </EmptyState>
      )}

      {ready && visible.length > 0 && (
        <>
          <div className="product-grid">
            {visible.map((product) => (
              <ProductCard key={product.id} product={product} />
            ))}
          </div>

          {filtered.length > visible.length && (
            <div className="load-more text-center mt-12">
              <p className="text-xs text-muted-foreground mb-3">
                Showing {visible.length} of {filtered.length}
              </p>
              <Button
                variant="outline"
                size="lg"
                onClick={() => setSearch({ page: page + 1 })}
                className="px-8"
              >
                Load More Pieces
              </Button>
            </div>
          )}
        </>
      )}

      {/* Products exist but the price/stock filters exclude all of them. */}
      {ready && products.length > 0 && filtered.length === 0 && (
        <EmptyState icon={<Sparkles size={40} className="mx-auto text-primary mb-3" />}>
          <h2 className="font-serif text-2xl font-normal mb-2">No pieces match these filters</h2>
          <p className="text-sm text-muted-foreground mb-6 leading-relaxed">
            Try another price range, or include pieces that are currently unavailable.
          </p>
          <Button onClick={resetFilters} className="px-6">
            Reset filters
          </Button>
        </EmptyState>
      )}

      {ready && products.length === 0 && mode === "search" && (
        <EmptyState icon={<SearchX size={40} className="mx-auto text-primary mb-3" />}>
          <h2 className="font-serif text-2xl font-normal mb-2">No results for “{urlQuery}”</h2>
          <p className="text-sm text-muted-foreground mb-6 leading-relaxed">
            Check the spelling, try a shorter or more general word (such as “necklace”), or browse a
            collection:
          </p>
          <CategoryLinks />
        </EmptyState>
      )}

      {ready && products.length === 0 && mode !== "search" && (
        <EmptyState icon={<Sparkles size={40} className="mx-auto text-primary mb-3" />}>
          <h2 className="font-serif text-2xl font-normal mb-2">Curating This Collection</h2>
          <p className="text-sm text-muted-foreground mb-6 leading-relaxed">
            New handcrafted pieces for <strong>{displayTitle}</strong> are currently arriving. In
            the meantime, discover our other exquisite pieces.
          </p>
          {mode === "collection" && (
            <Button asChild className="px-6">
              <Link to="/shop">Explore All Pieces</Link>
            </Button>
          )}
        </EmptyState>
      )}
    </div>
  );
}

function EmptyState({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="empty-state text-center py-16 max-w-md mx-auto border border-dashed rounded-lg p-8 my-8">
      {icon}
      {children}
    </div>
  );
}

function CategoryLinks() {
  return (
    <nav aria-label="Browse collections" className="flex flex-wrap justify-center gap-2">
      {categories.map((category) => (
        <Button key={category.slug} asChild variant="outline" size="sm">
          <Link to="/collections/$slug" params={{ slug: category.slug }}>
            {category.name}
          </Link>
        </Button>
      ))}
    </nav>
  );
}
