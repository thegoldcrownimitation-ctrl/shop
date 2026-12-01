import { useEffect, useId, useRef } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import {
  X,
  Minus,
  Plus,
  Trash2,
  ShoppingBag,
  ArrowRight,
  ShieldCheck,
  Truck,
  Sparkles,
  Loader2,
  Lock,
  AlertCircle,
  Info,
} from "lucide-react";
import { useCart, type CartLineItem } from "./cart-context";
import { Button } from "@/components/ui/button";
import { money, shipping } from "@/data/store";
import { shopifyImageUrl } from "@/lib/shopify-image";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

const MESSAGE_STYLE = { margin: "12px 24px 0" } as const;

/**
 * Cart actions report their own failures (inline and as a toast) before rejecting; this only
 * keeps the rejection from surfacing as an unhandled promise.
 */
function settle(action: Promise<unknown>): void {
  action.catch(() => {});
}

export function CartDrawer() {
  const {
    lines,
    count,
    subtotal,
    discountTotal,
    discountedSubtotal,
    total,
    status,
    isDrawerOpen,
    closeDrawer,
    updateItem,
    removeItem,
    openCheckout,
    reloadCart,
    loading,
    error,
    notice,
    isCheckingOut,
    checkoutError,
  } = useCart();

  const titleId = useId();
  const dialogRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  // Escape closes; Tab and Shift+Tab stay inside the open dialog. Listening on the document also
  // catches focus that fell to <body> (e.g. after the focused line was removed).
  useEffect(() => {
    if (!isDrawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeDrawer();
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const active = document.activeElement;
      const outside = !dialog.contains(active);
      if (event.shiftKey && (active === first || active === dialog || outside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || outside)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isDrawerOpen, closeDrawer]);

  // Move focus into the dialog when it opens, and give it back to whatever opened it on close.
  useEffect(() => {
    if (!isDrawerOpen) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    (closeButtonRef.current ?? dialogRef.current)?.focus();
    return () => {
      if (trigger && trigger !== document.body && trigger.isConnected) trigger.focus();
    };
  }, [isDrawerOpen]);

  // Lock body scroll when drawer is open
  useEffect(() => {
    if (isDrawerOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [isDrawerOpen]);

  // Close when the page changes underneath (browser Back/Forward or any other navigation).
  const locationHref = useRouterState({ select: (state) => state.location.href });
  const lastHrefRef = useRef(locationHref);
  useEffect(() => {
    if (lastHrefRef.current === locationHref) return;
    lastHrefRef.current = locationHref;
    closeDrawer();
  }, [locationHref, closeDrawer]);

  if (!isDrawerOpen) {
    return null;
  }

  const currencyCode = lines[0]?.currencyCode || "INR";
  const hasLines = lines.length > 0;
  const isRestoring = !hasLines && (status === "unknown" || status === "restoring");
  const restoreFailed = !hasLines && status === "error";
  const busy = loading || isCheckingOut;

  // Free-delivery meter: measured on the discounted merchandise amount, hidden on an empty bag.
  const threshold = shipping.freeShippingThreshold;
  const meter =
    hasLines && threshold !== null && threshold > 0
      ? {
          progress: Math.min(100, Math.round((discountedSubtotal / threshold) * 100)),
          amountNeeded: Math.max(0, Math.round((threshold - discountedSubtotal) * 100) / 100),
        }
      : null;

  const changeQuantity = (line: CartLineItem, quantity: number) => {
    if (line.lineId) settle(updateItem(line.lineId, quantity));
  };
  const remove = (line: CartLineItem) => {
    if (line.lineId) settle(removeItem(line.lineId));
  };

  return (
    <div className="cart-drawer-overlay open" onClick={closeDrawer} role="presentation">
      <aside
        ref={dialogRef}
        className="cart-drawer open"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        {/* Drawer Header */}
        <div className="cart-drawer-header">
          <div className="cart-drawer-title">
            <ShoppingBag size={20} className="text-primary" aria-hidden="true" />
            <h2 id={titleId}>Shopping Bag</h2>
            {count > 0 && (
              <span className="cart-drawer-count">
                ({count}
                <span className="sr-only"> {count === 1 ? "item" : "items"}</span>)
              </span>
            )}
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="cart-drawer-close"
            onClick={closeDrawer}
            aria-label="Close bag"
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        {/* Announces quantity and subtotal changes to screen readers. */}
        <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {status === "ready" && hasLines
            ? `${count} ${count === 1 ? "item" : "items"} in your bag. Subtotal ${money(subtotal, currencyCode)}.`
            : ""}
        </p>

        {/* Free Shipping Meter */}
        {meter && (
          <div className="cart-drawer-shipping-meter">
            <div className="shipping-meter-text">
              {meter.amountNeeded > 0 ? (
                <>
                  <Truck size={14} className="text-primary" aria-hidden="true" />
                  <span>
                    Add <strong>{money(meter.amountNeeded, currencyCode)}</strong> more for{" "}
                    <span className="text-primary font-semibold">{shipping.freeShippingLabel}</span>
                  </span>
                </>
              ) : (
                <>
                  <Sparkles size={14} className="text-primary" aria-hidden="true" />
                  <span className="text-primary font-semibold">
                    You've unlocked {shipping.freeShippingLabel}!
                  </span>
                </>
              )}
            </div>
            <div className="shipping-meter-bar" aria-hidden="true">
              <div className="shipping-meter-fill" style={{ width: `${meter.progress}%` }} />
            </div>
          </div>
        )}

        {/* Problems and notices stay visible even when the bag ends up empty. */}
        {error && (
          <div className="cart-error" role="alert" style={MESSAGE_STYLE}>
            <AlertCircle size={16} aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}
        {checkoutError && (
          <div className="cart-error" role="alert" style={MESSAGE_STYLE}>
            <AlertCircle size={16} aria-hidden="true" />
            <span>{checkoutError}</span>
          </div>
        )}
        {notice && (
          <div className="cart-error" role="status" style={MESSAGE_STYLE}>
            <Info size={16} aria-hidden="true" />
            <span>{notice}</span>
          </div>
        )}

        {/* Drawer Items */}
        {isRestoring ? (
          <div className="cart-drawer-empty" aria-busy="true">
            <Loader2 size={32} className="animate-spin text-muted-foreground" aria-hidden="true" />
            <p>Loading your bag…</p>
          </div>
        ) : restoreFailed ? (
          <div className="cart-drawer-empty">
            <div className="empty-icon-wrapper">
              <ShoppingBag size={48} className="text-muted-foreground" aria-hidden="true" />
            </div>
            <h3>We couldn't load your bag</h3>
            <p>Your items are still saved. Check your connection and try again.</p>
            <Button className="w-full mt-4" onClick={() => settle(reloadCart())}>
              Try again
            </Button>
          </div>
        ) : !hasLines ? (
          <div className="cart-drawer-empty">
            <div className="empty-icon-wrapper">
              <ShoppingBag size={48} className="text-muted-foreground" aria-hidden="true" />
            </div>
            <h3>Your bag is currently empty</h3>
            <p>Explore our handcrafted imitation jewellery pieces designed to make you shine.</p>
            <Button className="w-full mt-4" onClick={closeDrawer} asChild>
              <Link to="/shop">Explore Jewellery Collection</Link>
            </Button>
          </div>
        ) : (
          <div className="cart-drawer-items">
            {lines.map((line) => (
              <div key={line.lineId || line.merchandiseId} className="cart-drawer-item">
                <Link
                  to="/products/$slug"
                  params={{ slug: line.handle }}
                  onClick={closeDrawer}
                  className="drawer-item-img-link"
                  tabIndex={-1}
                  aria-hidden="true"
                >
                  {line.image ? (
                    <img
                      src={shopifyImageUrl(line.image, 160)}
                      alt=""
                      width={80}
                      height={100}
                      className="drawer-item-img"
                    />
                  ) : (
                    <div className="drawer-item-placeholder" />
                  )}
                </Link>

                <div className="drawer-item-info">
                  <Link
                    to="/products/$slug"
                    params={{ slug: line.handle }}
                    onClick={closeDrawer}
                    className="drawer-item-title"
                  >
                    <h3>{line.productTitle}</h3>
                  </Link>

                  {line.variantTitle && line.variantTitle !== "Default Title" && (
                    <p className="drawer-item-variant">{line.variantTitle}</p>
                  )}

                  <div className="drawer-item-price-row">
                    <span className="drawer-item-price">
                      {money(line.lineTotal, line.currencyCode)}
                    </span>
                    {line.lineCompareAtTotal !== null && (
                      <span className="drawer-item-compare">
                        <span className="sr-only">Was </span>
                        {money(line.lineCompareAtTotal, line.currencyCode)}
                      </span>
                    )}
                  </div>

                  <div className="drawer-item-controls">
                    <div className="quantity-control quantity-control--sm">
                      <button
                        type="button"
                        className="qty-btn"
                        aria-label={`Decrease quantity of ${line.productTitle}`}
                        disabled={busy || line.quantity <= 1}
                        onClick={() => changeQuantity(line, line.quantity - 1)}
                      >
                        <Minus size={12} aria-hidden="true" />
                      </button>
                      <span className="qty-value">
                        <span className="sr-only">Quantity </span>
                        {line.quantity}
                      </span>
                      <button
                        type="button"
                        className="qty-btn"
                        aria-label={`Increase quantity of ${line.productTitle}`}
                        disabled={busy || line.quantity >= line.maxQuantity}
                        onClick={() => changeQuantity(line, line.quantity + 1)}
                      >
                        <Plus size={12} aria-hidden="true" />
                      </button>
                    </div>

                    <button
                      type="button"
                      className="drawer-item-remove"
                      aria-label={`Remove ${line.productTitle} from bag`}
                      disabled={busy}
                      onClick={() => remove(line)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Drawer Footer */}
        {hasLines && (
          <div className="cart-drawer-footer">
            <div className="drawer-subtotal-row">
              <span className="drawer-subtotal-label">Subtotal</span>
              <span
                className={discountTotal > 0 ? "drawer-subtotal-label" : "drawer-subtotal-value"}
              >
                {money(subtotal, currencyCode)}
              </span>
            </div>
            {discountTotal > 0 && (
              <>
                <div className="drawer-subtotal-row">
                  <span className="drawer-subtotal-label">Discounts</span>
                  <span className="drawer-subtotal-label">
                    −{money(discountTotal, currencyCode)}
                  </span>
                </div>
                <div className="drawer-subtotal-row">
                  <span className="drawer-subtotal-label">Total</span>
                  <span className="drawer-subtotal-value">{money(total, currencyCode)}</span>
                </div>
              </>
            )}
            <p className="drawer-tax-note">Taxes and delivery calculated at checkout.</p>

            <div className="drawer-action-buttons">
              <Button
                className="drawer-checkout-btn w-full"
                onClick={() => settle(openCheckout())}
                disabled={busy || count === 0}
              >
                {isCheckingOut ? (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem" }}>
                    <Loader2 size={16} className="animate-spin" aria-hidden="true" /> Connecting to
                    Secure Checkout...
                  </span>
                ) : (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem" }}>
                    <Lock size={15} aria-hidden="true" /> Proceed to Checkout{" "}
                    <ArrowRight size={16} aria-hidden="true" />
                  </span>
                )}
              </Button>

              <Button
                variant="outline"
                className="w-full mt-2"
                asChild
                onClick={closeDrawer}
                disabled={isCheckingOut}
              >
                <Link to="/cart">View Full Bag</Link>
              </Button>
            </div>

            <div
              className="drawer-security-note"
              style={{ textAlign: "center", marginTop: "0.85rem" }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "0.4rem",
                  fontSize: "0.78rem",
                  color: "var(--muted-foreground)",
                }}
              >
                <ShieldCheck size={14} className="text-primary" aria-hidden="true" />
                <span>Secure checkout powered by Shopify</span>
              </div>
              <div
                style={{
                  fontSize: "0.72rem",
                  color: "color-mix(in oklab, var(--muted-foreground) 80%, transparent)",
                  marginTop: "0.25rem",
                  letterSpacing: "0.02em",
                }}
              >
                UPI (GPay, PhonePe, Paytm) • Cards • NetBanking • Wallets
              </div>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
