import { useState, useEffect, useCallback, useRef, useMemo, useId } from "react";
import { Link } from "@tanstack/react-router";
import {
  Minus,
  Plus,
  ShoppingBag,
  Check,
  Gem,
  Heart,
  Loader2,
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  CloudOff,
  RotateCw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { money } from "@/data/store";
import { commerce } from "@/services/commerce";
import { isShopifyConfigured } from "@/lib/shopify";
import { useCart } from "./cart-context";
import { ProductCard } from "./product-card";
import { useWishlist } from "@/hooks/use-wishlist";
import { useRecentlyViewed } from "@/hooks/use-recently-viewed";
import type { Product, ProductVariant } from "@/data/store";

/** Show an "Only N left" cue when the selected variant's tracked stock is at or below this. */
const LOW_STOCK_THRESHOLD = 5;

// ─── Variant selection ─────────────────────────────────────────────────────────

function optionValue(variant: ProductVariant, name: string): string | undefined {
  return variant.selectedOptions.find((o) => o.name === name)?.value;
}

/** Like Shopify's selectedOrFirstAvailableVariant: the first variant on sale, else the first. */
function initialVariantIndex(product: Product): number {
  const idx = (product.detail?.variants ?? []).findIndex((v) => v.availableForSale);
  return idx >= 0 ? idx : 0;
}

/** Gallery position of a variant's own photo, else the first photo. */
function variantImageIndex(product: Product, variantIdx: number): number {
  const image = product.detail?.variants[variantIdx]?.image;
  const at = image ? (product.detail?.images ?? []).indexOf(image) : -1;
  return at >= 0 ? at : 0;
}

/**
 * What choosing `value` for option `optionNames[optionIdx]` selects, and whether the value
 * can be bought at all given the shopper's earlier choices (which drives the struck-out pill).
 *
 * The exact combination (every other choice kept) wins even when sold out, so a size the
 * shopper picked is never swapped silently. When that combination doesn't exist, the
 * value is still selectable: it falls back to a variant that keeps the earlier choices if
 * possible, preferring one in stock, then the one keeping the most later choices.
 */
function resolveOptionChoice(
  variants: ProductVariant[],
  optionNames: string[],
  optionIdx: number,
  value: string,
  current: ProductVariant | undefined,
): { index: number; available: boolean } {
  const name = optionNames[optionIdx];
  if (!name) return { index: -1, available: false };
  const sameAsCurrent = (v: ProductVariant, n: string) =>
    !current || optionValue(v, n) === optionValue(current, n);

  const withValue = variants.filter((v) => optionValue(v, name) === value);
  const earlier = optionNames.slice(0, optionIdx);
  const later = optionNames.slice(optionIdx + 1);
  const keepsEarlier = withValue.filter((v) => earlier.every((n) => sameAsCurrent(v, n)));
  const pool = keepsEarlier.length > 0 ? keepsEarlier : withValue;
  const available = pool.some((v) => v.availableForSale);

  const exact = pool.find((v) => [...earlier, ...later].every((n) => sameAsCurrent(v, n)));
  if (exact) return { index: variants.indexOf(exact), available };

  const keptLater = (v: ProductVariant) => later.filter((n) => sameAsCurrent(v, n)).length;
  let best: ProductVariant | undefined;
  for (const v of pool) {
    if (
      !best ||
      (v.availableForSale && !best.availableForSale) ||
      (v.availableForSale === best.availableForSale && keptLater(v) > keptLater(best))
    ) {
      best = v;
    }
  }
  return { index: best ? variants.indexOf(best) : -1, available };
}

// ─── Product description (merchant HTML from Shopify) ──────────────────────────

const DESCRIPTION_TAGS = new Set([
  "p",
  "br",
  "hr",
  "ul",
  "ol",
  "li",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "small",
  "sub",
  "sup",
  "span",
  "div",
  "blockquote",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "caption",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "a",
  "img",
]);

/** Removed together with their content. Any other unknown tag is unwrapped to its children. */
const DESCRIPTION_DROPPED = new Set([
  "script",
  "style",
  "template",
  "noscript",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "form",
  "input",
  "button",
  "select",
  "option",
  "textarea",
  "svg",
  "math",
  "link",
  "meta",
  "base",
  "head",
  "title",
  "audio",
  "video",
  "picture",
  "source",
  "canvas",
  "dialog",
]);

const SAFE_HREF = /^(?:https?:|mailto:|tel:|\/|#)/i;
const SAFE_IMAGE_SRC = /^(?:https?:)?\/\//i;
const NUMERIC = /^\d{1,4}$/;

/**
 * Rebuilds the merchant's description HTML from an allowlist: formatting, lists, headings,
 * tables, http(s)/mail/tel links and http(s) images survive; scripts, styles, event
 * handlers, inline styles, classes and other attributes do not. Returns "" when nothing
 * usable is left, or outside a browser (the page only renders products client-side).
 */
function sanitizeDescriptionHtml(html: string): string {
  if (!html.trim() || typeof DOMParser === "undefined") return "";
  // A DOMParser document is inert: nothing in it runs or loads while it is cleaned.
  const doc = new DOMParser().parseFromString(html, "text/html");

  const cleanElement = (source: Element, tag: string): Element | "unwrap" | "drop" => {
    if (tag === "a") {
      const href = source.getAttribute("href")?.trim() ?? "";
      if (!SAFE_HREF.test(href)) return "unwrap";
      const link = doc.createElement("a");
      link.setAttribute("href", href);
      if (/^(?:https?:)?\/\//i.test(href)) {
        link.setAttribute("target", "_blank");
        link.setAttribute("rel", "noopener noreferrer");
      }
      return link;
    }
    if (tag === "img") {
      const src = source.getAttribute("src")?.trim() ?? "";
      if (!SAFE_IMAGE_SRC.test(src)) return "drop";
      const img = doc.createElement("img");
      img.setAttribute("src", src);
      img.setAttribute("alt", source.getAttribute("alt") ?? "");
      for (const attr of ["width", "height"]) {
        const v = source.getAttribute(attr);
        if (v && NUMERIC.test(v)) img.setAttribute(attr, v);
      }
      img.setAttribute("loading", "lazy");
      img.setAttribute("decoding", "async");
      return img;
    }
    // The page title is the only h1; merchant h1s become section headings.
    const el = doc.createElement(tag === "h1" ? "h2" : tag);
    if (tag === "td" || tag === "th") {
      for (const attr of ["colspan", "rowspan"]) {
        const v = source.getAttribute(attr);
        if (v && NUMERIC.test(v)) el.setAttribute(attr, v);
      }
    }
    return el;
  };

  const copyChildren = (from: Node, to: Node) => {
    from.childNodes.forEach((node) => {
      if (node.nodeType === 3) {
        to.appendChild(doc.createTextNode(node.textContent ?? ""));
        return;
      }
      if (node.nodeType !== 1) return; // comments, processing instructions
      const source = node as Element;
      const tag = source.tagName.toLowerCase();
      if (DESCRIPTION_DROPPED.has(tag)) return;
      const clean = DESCRIPTION_TAGS.has(tag) ? cleanElement(source, tag) : "unwrap";
      if (clean === "drop") return;
      if (clean === "unwrap") {
        copyChildren(source, to);
        return;
      }
      copyChildren(source, clean);
      to.appendChild(clean);
    });
  };

  const root = doc.createElement("div");
  copyChildren(doc.body, root);
  const hasContent = (root.textContent ?? "").trim() !== "" || root.querySelector("img") !== null;
  return hasContent ? root.innerHTML : "";
}

// ─── Component ─────────────────────────────────────────────────────────────────

export function ProductDetail({ slug }: { slug: string }) {
  // undefined = loading. A product this session already loaded (catalogue, search,
  // recommendations) renders at once instead of behind a spinner.
  const [product, setProduct] = useState<Product | null | undefined>(
    () => commerce.peekProduct(slug) ?? undefined,
  );
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [recommendations, setRecommendations] = useState<Product[]>([]);
  const [selectedVariantIdx, setSelectedVariantIdx] = useState(() =>
    product ? initialVariantIndex(product) : 0,
  );
  const [quantity, setQuantity] = useState(1);
  const [added, setAdded] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [imageIdx, setImageIdx] = useState(() =>
    product ? variantImageIndex(product, initialVariantIndex(product)) : 0,
  );
  const [zoomed, setZoomed] = useState(false);
  const shownProduct = useRef(product);
  const uid = useId();

  const { addItem, loading: cartLoading } = useCart();
  const { toggle, isWishlisted } = useWishlist();
  const { recentIds, track } = useRecentlyViewed();
  const [recentProducts, setRecentProducts] = useState<Product[]>([]);

  // Phone UX: swipe the main photo, and a sticky add-to-bag bar once the main
  // button has scrolled off-screen.
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const addRowRef = useRef<HTMLDivElement>(null);
  const [showStickyBar, setShowStickyBar] = useState(false);

  // Zoom dialog: where focus goes while it is open and where it returns afterwards.
  const zoomHintRef = useRef<HTMLButtonElement>(null);
  const zoomCloseRef = useRef<HTMLButtonElement>(null);
  const zoomReturnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const el = addRowRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => {
      setShowStickyBar(!!entry && !entry.isIntersecting && entry.boundingClientRect.top < 0);
    });
    io.observe(el);
    return () => io.disconnect();
  }, [product]);

  // Reserve room at the bottom of the page (phones only, via CSS) so the sticky
  // bar never covers the footer.
  useEffect(() => {
    document.body.classList.add("has-pdp-bar");
    return () => document.body.classList.remove("has-pdp-bar");
  }, []);

  // Load product. `attempt` re-runs this after a failed request ("Try again").
  useEffect(() => {
    let cancelled = false;

    commerce
      .getProduct(slug)
      .then((p) => {
        if (cancelled) return;
        setLoadError(false);
        if (p !== shownProduct.current) {
          shownProduct.current = p;
          setProduct(p);
          setAdded(false);
          setQuantity(1);
          if (p) {
            const idx = initialVariantIndex(p);
            setSelectedVariantIdx(idx);
            setImageIdx(variantImageIndex(p, idx));
          }
        }
        if (!p) return;
        track(p);
        // Recommendations are a nice-to-have: failures stay silent.
        if (p.shopifyId) {
          commerce
            .getProductRecommendations(p.shopifyId)
            .then((recs) => {
              if (!cancelled) setRecommendations(recs);
            })
            .catch(() => {});
        }
      })
      .catch((err) => {
        if (cancelled) return;
        console.error(`[pdp] Failed to load product '${slug}':`, err);
        // Keep showing a product that is already on screen; otherwise offer a retry.
        if (!shownProduct.current) setLoadError(true);
      });

    return () => {
      cancelled = true;
    };
  }, [slug, attempt, track]);

  // Load recently viewed products (excluding the current one)
  useEffect(() => {
    if (recentIds.length === 0) return;
    commerce
      .listProducts()
      .then((all) => {
        const viewed = recentIds
          .filter((id) => product?.id !== id)
          .map((id) => all.find((p) => p.id === id))
          .filter((p): p is Product => !!p)
          .slice(0, 4);
        setRecentProducts(viewed);
      })
      .catch(() => {});
  }, [recentIds, product]);

  // Zoom dialog: Escape closes, focus moves to the close button and is kept there (it is
  // the only control), the page behind cannot scroll, and focus returns to the trigger.
  useEffect(() => {
    if (!zoomed) return;
    const returnTo = zoomReturnFocus.current;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    zoomCloseRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setZoomed(false);
      } else if (e.key === "Tab") {
        e.preventDefault();
        zoomCloseRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);

    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      returnTo?.focus();
    };
  }, [zoomed]);

  const openZoom = () => {
    // Clicking the photo itself focuses nothing, so fall back to the zoom button.
    const active = document.activeElement;
    zoomReturnFocus.current =
      active instanceof HTMLElement && active !== document.body ? active : zoomHintRef.current;
    setZoomed(true);
  };

  const descriptionHtml = useMemo(
    () => sanitizeDescriptionHtml(product?.detail?.descriptionHtml ?? ""),
    [product],
  );

  const handleAddToCart = useCallback(async () => {
    if (!product) return;
    // Only real Shopify variants can be added; there is no demo add-to-bag path.
    const selectedVariant = product.detail?.variants[selectedVariantIdx];
    if (!selectedVariant) {
      setAddError(
        product.detail
          ? "Please select a variant."
          : "This piece can't be added to your bag right now. Please try again later.",
      );
      return;
    }
    setAdding(true);
    setAddError(null);
    try {
      await addItem(selectedVariant.id, quantity);
      setAdded(true);
      setTimeout(() => setAdded(false), 4000);
    } catch (err) {
      setAddError(err instanceof Error ? err.message : "Could not add to bag. Please try again.");
    } finally {
      setAdding(false);
    }
  }, [product, selectedVariantIdx, quantity, addItem]);

  // ── Couldn't reach the store ───────────────────────────────────────────────
  if (loadError) {
    return (
      <div className="empty-state">
        <CloudOff size={40} />
        <h1 className="font-display text-4xl">We couldn't load this piece</h1>
        <p role="alert">The store didn't respond. Please check your connection and try again.</p>
        <Button
          type="button"
          onClick={() => {
            setLoadError(false);
            setAttempt((n) => n + 1);
          }}
        >
          <RotateCw size={16} />
          Try again
        </Button>
      </div>
    );
  }

  // ── Loading state ──────────────────────────────────────────────────────────
  if (product === undefined) {
    return (
      <div className="empty-state">
        <Loader2 size={36} className="animate-spin" />
        <p>Loading product…</p>
      </div>
    );
  }

  // ── Not found ──────────────────────────────────────────────────────────────
  if (!product) {
    return (
      <div className="empty-state">
        <Gem size={40} />
        <h1 className="font-display text-4xl">Piece not found</h1>
        <p>This product is not in our current collection.</p>
        <Button asChild>
          <Link to="/shop">Back to shop</Link>
        </Button>
      </div>
    );
  }

  const detail = product.detail;
  const images = detail?.images ?? [product.image];
  const currentImage = images[imageIdx] ?? product.image;
  const variants = detail?.variants ?? [];
  const selectedVariant = variants[selectedVariantIdx];
  const currencyCode = detail?.currencyCode ?? "INR";

  const price = selectedVariant?.price ?? product.price;
  // A sale is a property of the selected variant only: the product-level compare-at
  // (the lowest across variants) may belong to a different variant.
  const compareAtPrice = selectedVariant
    ? selectedVariant.compareAtPrice
    : (detail?.compareAtPrice ?? null);
  const isOnSale = compareAtPrice != null && compareAtPrice > price;
  const isAvailable = selectedVariant
    ? selectedVariant.availableForSale
    : product.availableForSale !== false;

  // Single-variant Shopify products expose a placeholder "Title: Default Title"
  // option; it is not a real choice, so don't render a picker for it.
  const options = (detail?.options ?? []).filter(
    (o) => !(o.values.length <= 1 && (o.values[0] ?? "Default Title") === "Default Title"),
  );
  const optionNames = options.map((o) => o.name);
  const wished = isWishlisted(product.id);

  // Respect tracked inventory. quantityAvailable is null when the token lacks the
  // inventory scope and <= 0 when the variant may oversell; cap at 99 otherwise.
  const quantityAvailable = selectedVariant?.quantityAvailable;
  const maxQuantity =
    quantityAvailable != null && quantityAvailable > 0 ? Math.min(99, quantityAvailable) : 99;
  const lowStock =
    isAvailable &&
    quantityAvailable != null &&
    quantityAvailable > 0 &&
    quantityAvailable <= LOW_STOCK_THRESHOLD
      ? quantityAvailable
      : null;

  const selectVariant = (idx: number) => {
    setSelectedVariantIdx(idx);
    setAdded(false);
    setAddError(null);
    const next = variants[idx];
    const nextMax =
      next?.quantityAvailable != null && next.quantityAvailable > 0
        ? Math.min(99, next.quantityAvailable)
        : 99;
    setQuantity((q) => Math.min(q, nextMax));
    const imageAt = next?.image ? images.indexOf(next.image) : -1;
    if (imageAt >= 0) setImageIdx(imageAt);
  };

  const showImage = (direction: 1 | -1) =>
    setImageIdx((i) => (i + direction + images.length) % images.length);

  const addDisabled = adding || cartLoading || (isShopifyConfigured && !isAvailable);
  const addLabel = !isAvailable && isShopifyConfigured ? "Out of Stock" : "Add to Bag";

  return (
    <div className="page-width">
      <div className="breadcrumb">
        <Link to="/">Home</Link>
        <span>/</span>
        <Link to="/shop">Shop</Link>
        <span>/</span>
        <span>{product.name}</span>
      </div>
      <div className="product-detail">
        {/* ── Gallery ──────────────────────────────────────────────────── */}
        <div>
          <div
            className="detail-image"
            onClick={openZoom}
            style={{ cursor: "zoom-in" }}
            onTouchStart={(e) => {
              const t = e.touches[0];
              touchStart.current = t ? { x: t.clientX, y: t.clientY } : null;
            }}
            onTouchEnd={(e) => {
              const start = touchStart.current;
              const t = e.changedTouches[0];
              touchStart.current = null;
              if (!start || !t || images.length < 2) return;
              const dx = t.clientX - start.x;
              const dy = t.clientY - start.y;
              // Horizontal swipe only; vertical drags keep scrolling the page.
              if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) {
                showImage(dx < 0 ? 1 : -1);
              }
            }}
          >
            <img
              src={currentImage}
              alt={product.name}
              width={1024}
              height={1280}
              key={currentImage}
            />
            {/* Opens the zoom via the gallery's click handler. */}
            <button
              type="button"
              className="zoom-hint"
              aria-label="Zoom image"
              aria-haspopup="dialog"
              ref={zoomHintRef}
            >
              <ZoomIn size={18} />
            </button>
            {images.length > 1 && (
              <>
                <button
                  type="button"
                  className="gallery-prev"
                  aria-label="Previous image"
                  onClick={(e) => {
                    e.stopPropagation();
                    showImage(-1);
                  }}
                >
                  <ChevronLeft size={20} />
                </button>
                <button
                  type="button"
                  className="gallery-next"
                  aria-label="Next image"
                  onClick={(e) => {
                    e.stopPropagation();
                    showImage(1);
                  }}
                >
                  <ChevronRight size={20} />
                </button>
                <span className="gallery-counter" aria-live="polite">
                  {imageIdx + 1} / {images.length}
                </span>
              </>
            )}
          </div>
          {/* Thumbnails */}
          {images.length > 1 && (
            <div className="thumbnail-row">
              {images.map((img, i) => (
                <button
                  type="button"
                  key={img}
                  aria-label={`View image ${i + 1}`}
                  className={i === imageIdx ? "thumb-active" : ""}
                  onClick={() => setImageIdx(i)}
                >
                  <img src={img} alt={`${product.name} view ${i + 1}`} width={65} height={80} />
                </button>
              ))}
            </div>
          )}
          {!isShopifyConfigured && (
            <p className="gallery-note">
              Illustrative image. Approved product photographs are required before launch.
            </p>
          )}
        </div>

        {/* ── Product copy ────────────────────────────────────────────── */}
        <div className="detail-copy">
          <p className="eyebrow text-primary">
            THE GOLD CROWN · {product.category.replaceAll("-", " ").toUpperCase()}
          </p>
          <h1>{product.name}</h1>

          {/* Price */}
          <div className="detail-price-block">
            <span className="detail-price">{money(price, currencyCode)}</span>
            {isOnSale && (
              <span className="detail-compare-price">{money(compareAtPrice, currencyCode)}</span>
            )}
            {isOnSale && <span className="sale-badge">SALE</span>}
          </div>

          {!isShopifyConfigured && (
            <p className="demo-note">
              Sample price — not a live offer. Connect Shopify to display real pricing.
            </p>
          )}

          {/* Availability */}
          {isShopifyConfigured && !isAvailable && (
            <p className="sold-out-note">Currently out of stock</p>
          )}
          {isShopifyConfigured && lowStock != null && (
            <p className="stock-note">Only {lowStock} left</p>
          )}

          {/* Options / Variants */}
          {isShopifyConfigured && options.length > 0 && (
            <div className="options-block">
              {options.map((opt, optIdx) => {
                // Get values that exist for this option across all variants
                const values = [
                  ...new Set(variants.map((v) => optionValue(v, opt.name) ?? "").filter(Boolean)),
                ];
                const currentVal = selectedVariant
                  ? optionValue(selectedVariant, opt.name)
                  : undefined;
                const labelId = `${uid}-option-${optIdx}`;

                return (
                  <div key={opt.name} className="option-group">
                    <p className="option-label" id={labelId}>
                      {opt.name}: <strong>{currentVal}</strong>
                    </p>
                    <div className="option-pills" role="group" aria-labelledby={labelId}>
                      {values.map((val) => {
                        const { index: variantIdx, available } = resolveOptionChoice(
                          variants,
                          optionNames,
                          optIdx,
                          val,
                          selectedVariant,
                        );
                        const isSelected = currentVal === val;

                        return (
                          <button
                            type="button"
                            key={val}
                            className={`option-pill ${isSelected ? "selected" : ""} ${!available ? "unavailable" : ""}`}
                            onClick={() => {
                              if (!isSelected && variantIdx >= 0) selectVariant(variantIdx);
                            }}
                            aria-label={`${opt.name}: ${val}${!available ? " (unavailable)" : ""}`}
                            aria-pressed={isSelected}
                          >
                            {val}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Quantity + Add to bag */}
          <div className="add-row" ref={addRowRef}>
            <div className="quantity-control">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Decrease quantity"
                disabled={quantity <= 1 || adding || cartLoading}
                onClick={() => setQuantity((n) => Math.max(1, n - 1))}
              >
                <Minus size={14} />
              </Button>
              <span aria-live="polite">{quantity}</span>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Increase quantity"
                disabled={quantity >= maxQuantity || adding || cartLoading}
                onClick={() => setQuantity((n) => Math.min(maxQuantity, n + 1))}
              >
                <Plus size={14} />
              </Button>
            </div>
            <Button onClick={handleAddToCart} disabled={addDisabled}>
              {adding || cartLoading ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                <ShoppingBag size={16} />
              )}
              {addLabel}
            </Button>
            <button
              type="button"
              className={`detail-wishlist-btn ${wished ? "wished" : ""}`}
              aria-label={wished ? "Remove from wishlist" : "Add to wishlist"}
              onClick={() => toggle(product)}
            >
              <Heart size={20} fill={wished ? "currentColor" : "none"} />
            </button>
          </div>

          {added && (
            <p className="added-message" role="status">
              <Check size={16} />
              Added to your bag.{" "}
              <Link className="underline" to="/cart">
                View bag
              </Link>
            </p>
          )}

          {addError && (
            <p className="error-message" role="alert">
              {addError}
            </p>
          )}

          {/* Description: the merchant's formatted HTML (sanitised), else plain text. */}
          {isShopifyConfigured &&
            (descriptionHtml ? (
              <div
                className="product-description"
                dangerouslySetInnerHTML={{ __html: descriptionHtml }}
              />
            ) : detail?.description ? (
              <div className="product-description">
                <p>{detail.description}</p>
              </div>
            ) : null)}

          <details>
            <summary>Jewellery care</summary>
            <p>
              Store jewellery separately in a dry place, handle gently, and avoid direct contact
              with perfume, moisture and cleaning chemicals.
            </p>
          </details>
          <details>
            <summary>Shipping &amp; returns</summary>
            <p>
              {isShopifyConfigured
                ? "Shipping rates and estimated delivery times are shown at checkout. Please review our "
                : "Shipping details are awaiting configuration. Visit our "}
              <Link className="underline" to="/policies/shipping">
                shipping policy
              </Link>
              {" and "}
              <Link className="underline" to="/policies/returns">
                returns policy
              </Link>
              .
            </p>
          </details>
        </div>
      </div>

      {/* ── Recommendations ──────────────────────────────────────────────── */}
      {recommendations.length > 0 && (
        <section className="section">
          <div className="section-heading">
            <div>
              <p className="eyebrow">ANOTHER LITTLE SPARKLE</p>
              <h2>You May Also Love</h2>
            </div>
          </div>
          <div className="product-grid">
            {recommendations.slice(0, 4).map((p) => (
              <ProductCard key={p.id} product={p} />
            ))}
          </div>
        </section>
      )}

      {/* ── Recently Viewed ──────────────────────────────────────────────── */}
      {recentProducts.length > 0 && (
        <section className="section">
          <div className="section-heading">
            <div>
              <p className="eyebrow">YOUR LITTLE HISTORY</p>
              <h2>Recently Viewed</h2>
            </div>
          </div>
          <div className="product-grid">
            {recentProducts.map((p) => (
              <ProductCard key={p.id} product={p} />
            ))}
          </div>
        </section>
      )}

      {/* ── Sticky add-to-bag bar (phones only, see .pdp-sticky-bar) ─────── */}
      <div className={`pdp-sticky-bar${showStickyBar ? " is-visible" : ""}`} inert={!showStickyBar}>
        <div className="pdp-sticky-info">
          <span className="pdp-sticky-name">{product.name}</span>
          <span className="pdp-sticky-price">{money(price, currencyCode)}</span>
        </div>
        <Button onClick={handleAddToCart} disabled={addDisabled} className="pdp-sticky-button">
          {adding || cartLoading ? (
            <Loader2 size={16} className="animate-spin" />
          ) : (
            <ShoppingBag size={16} />
          )}
          {addLabel}
        </Button>
      </div>

      {/* ── Zoom overlay ─────────────────────────────────────────────────── */}
      {zoomed && (
        <div
          className="zoom-overlay"
          onClick={() => setZoomed(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Zoomed product image"
        >
          <img src={currentImage} alt={product.name} />
          <button
            type="button"
            className="zoom-close"
            aria-label="Close zoom"
            ref={zoomCloseRef}
            onClick={() => setZoomed(false)}
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}
