import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Search, X, Loader2, ArrowRight, Sparkles, Gem } from "lucide-react";
import { commerce } from "@/services/commerce";
import { type Product, money } from "@/data/store";
import { shopifyImageUrl } from "@/lib/shopify-image";

interface PredictiveSearchProps {
  isOpen: boolean;
  onClose: () => void;
}

const TRENDING_TAGS = [
  "Necklace Set",
  "Kundan",
  "Jhumkas",
  "Bridal",
  "Bangles",
  "Earrings",
  "Meenakari",
];

/** How many suggestions the modal shows; "View all results" opens /search?q= for the rest. */
const MAX_SUGGESTIONS = 6;
const DEBOUNCE_MS = 250;

/**
 * Header search: an accessible combobox in a modal dialog.
 * - Radix Dialog supplies the focus trap, Esc/outside-click dismissal, scroll lock and
 *   hides the page behind it from assistive tech.
 * - Results are a listbox driven by ArrowUp/ArrowDown with aria-activedescendant.
 * - Each query is cached under its own key, so a slow response for an older query can
 *   never replace the results for what the shopper typed last.
 */
export function PredictiveSearchModal({ isOpen, onClose }: PredictiveSearchProps) {
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const navigate = useNavigate();
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const listboxId = `${baseId}-listbox`;
  const optionId = (index: number) => `${baseId}-option-${index}`;

  // There is no Dialog.Trigger (the header owns the button), so remember what had focus
  // when the modal opened and hand focus back to it on close.
  useLayoutEffect(() => {
    if (!isOpen) return;
    const el = document.activeElement;
    returnFocusRef.current = el instanceof HTMLElement && el !== document.body ? el : null;
  }, [isOpen]);

  // Reset on close so the modal always opens empty.
  useEffect(() => {
    if (isOpen) return;
    setQuery("");
    setDebouncedQuery("");
    setActiveIndex(-1);
  }, [isOpen]);

  const trimmed = query.trim();

  useEffect(() => {
    if (trimmed === debouncedQuery) return;
    const timer = setTimeout(() => setDebouncedQuery(trimmed), trimmed ? DEBOUNCE_MS : 0);
    return () => clearTimeout(timer);
  }, [trimmed, debouncedQuery]);

  // Same key as the /search page, so "View all results" opens with these results cached.
  const search = useQuery({
    queryKey: ["commerce", "search", debouncedQuery],
    queryFn: () => commerce.searchProducts(debouncedQuery),
    enabled: isOpen && debouncedQuery.length > 0,
    staleTime: 60_000,
    retry: false,
  });

  // Results always belong to `debouncedQuery`, and the header names that query.
  const results: Product[] = debouncedQuery ? (search.data ?? []).slice(0, MAX_SUGGESTIONS) : [];
  const hasResults = results.length > 0;
  const settled = trimmed === debouncedQuery;
  const searching = trimmed.length > 0 && (!settled || search.isFetching);
  // Errors are shown (with a retry) rather than reported as "no matches".
  const failed =
    settled && !!debouncedQuery && search.isError && !search.isFetching && !search.data;
  const active = activeIndex >= 0 && activeIndex < results.length ? activeIndex : -1;

  // New results: nothing is highlighted until the shopper presses an arrow key.
  useEffect(() => {
    setActiveIndex(-1);
  }, [debouncedQuery, search.data]);

  useEffect(() => {
    if (active < 0) return;
    document.getElementById(`${baseId}-option-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [active, baseId]);

  const goToProduct = (product: Product) => {
    onClose();
    void navigate({ to: "/products/$slug", params: { slug: product.slug } });
  };

  const goToSearchPage = () => {
    if (!trimmed) return;
    onClose();
    void navigate({ to: "/search", search: { q: trimmed } });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const highlighted = active >= 0 ? results[active] : undefined;
    if (highlighted) goToProduct(highlighted);
    else goToSearchPage();
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!hasResults) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex(active >= results.length - 1 ? 0 : active + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex(active <= 0 ? results.length - 1 : active - 1);
    }
  };

  let status = "";
  if (trimmed) {
    if (failed) status = "Search is unavailable right now.";
    else if (hasResults)
      status = `${results.length} top ${results.length === 1 ? "match" : "matches"} for ${debouncedQuery}. Use the up and down arrow keys to browse.`;
    else if (searching) status = "Searching…";
    else status = `No results for ${debouncedQuery}.`;
  }

  return (
    <DialogPrimitive.Root
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="search-overlay">
          <DialogPrimitive.Content
            className="search-modal-container"
            aria-labelledby={titleId}
            aria-describedby={undefined}
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              inputRef.current?.focus();
            }}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              returnFocusRef.current?.focus();
            }}
          >
            <DialogPrimitive.Title id={titleId} className="sr-only">
              Search jewellery
            </DialogPrimitive.Title>

            {/* Search header / input */}
            <form role="search" onSubmit={handleSubmit} className="search-modal-header">
              <Search size={22} className="search-icon-decor" aria-hidden="true" />
              <input
                ref={inputRef}
                type="search"
                className="search-modal-input"
                role="combobox"
                aria-label="Search jewellery"
                aria-autocomplete="list"
                aria-expanded={hasResults}
                aria-controls={hasResults ? listboxId : undefined}
                aria-activedescendant={active >= 0 ? optionId(active) : undefined}
                enterKeyHint="search"
                autoComplete="off"
                placeholder="Search jewellery, necklace sets, earrings, bangles…"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  // A highlight from the previous text must not hijack Enter.
                  setActiveIndex(-1);
                }}
                onKeyDown={handleInputKeyDown}
              />
              {searching && (
                <Loader2
                  size={18}
                  className="animate-spin text-muted-foreground"
                  aria-hidden="true"
                />
              )}
              {query && !searching && (
                <button
                  type="button"
                  className="search-clear-btn"
                  onClick={() => {
                    setQuery("");
                    inputRef.current?.focus();
                  }}
                  aria-label="Clear search query"
                >
                  <X size={16} aria-hidden="true" />
                </button>
              )}
              <DialogPrimitive.Close
                type="button"
                className="search-close-btn"
                aria-label="Close search"
              >
                <span className="close-label-touch">Close</span>
                <span className="close-label-keyboard">Esc</span>
              </DialogPrimitive.Close>
            </form>

            <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
              {status}
            </p>

            {/* Modal body */}
            <div className="search-modal-body">
              {/* Trending suggestions when no query */}
              {!trimmed && (
                <div className="search-suggestions-block">
                  <div className="search-suggestions-title" id={`${baseId}-popular`}>
                    <Sparkles size={15} aria-hidden="true" />
                    <span>Popular Searches</span>
                  </div>
                  <div
                    className="search-tag-pills"
                    role="group"
                    aria-labelledby={`${baseId}-popular`}
                  >
                    {TRENDING_TAGS.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        className="search-tag-pill"
                        onClick={() => {
                          setQuery(tag);
                          inputRef.current?.focus();
                        }}
                      >
                        {tag}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Live search results */}
              {trimmed && (
                <div className="search-results-block">
                  {failed ? (
                    <div className="search-empty-state">
                      <Gem size={32} aria-hidden="true" />
                      <h3>Search is unavailable right now</h3>
                      <p>Please check your connection and try again.</p>
                      <button
                        type="button"
                        className="view-all-results-link mt-3"
                        onClick={() => void search.refetch()}
                      >
                        Try again
                      </button>
                    </div>
                  ) : hasResults ? (
                    <>
                      <div className="search-results-header">
                        <span>Top matches for “{debouncedQuery}”</span>
                        <button
                          type="button"
                          className="view-all-results-link"
                          onClick={goToSearchPage}
                        >
                          View all results <ArrowRight size={14} aria-hidden="true" />
                        </button>
                      </div>

                      <div
                        className="search-results-grid"
                        id={listboxId}
                        role="listbox"
                        aria-label={`Top matches for ${debouncedQuery}`}
                      >
                        {results.map((product, index) => {
                          const currencyCode = product.detail?.currencyCode ?? "INR";
                          const hasPriceRange = (product.detail?.maxPrice ?? 0) > product.price;
                          return (
                            <Link
                              key={product.id}
                              id={optionId(index)}
                              role="option"
                              aria-selected={index === active}
                              to="/products/$slug"
                              params={{ slug: product.slug }}
                              onClick={onClose}
                              onMouseMove={() => {
                                if (index !== active) setActiveIndex(index);
                              }}
                              className="search-result-item"
                            >
                              <img
                                src={shopifyImageUrl(product.image, 140)}
                                alt=""
                                width={70}
                                height={88}
                                className="search-result-thumb"
                              />
                              <div className="search-result-info">
                                <span className="search-result-cat">
                                  {product.category.replaceAll("-", " ")}
                                </span>
                                <h4>{product.name}</h4>
                                <span className="search-result-price">
                                  {hasPriceRange && "From "}
                                  {money(product.price, currencyCode)}
                                </span>
                              </div>
                            </Link>
                          );
                        })}
                      </div>
                    </>
                  ) : searching ? (
                    <div className="search-loading-state">
                      <Loader2 size={28} className="animate-spin" aria-hidden="true" />
                      <p>Searching collections…</p>
                    </div>
                  ) : (
                    <div className="search-empty-state">
                      <Gem size={32} aria-hidden="true" />
                      <h3>No matching pieces found</h3>
                      <p>
                        We couldn't find anything matching "{debouncedQuery}". Try checking your
                        spelling or search by category.
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
