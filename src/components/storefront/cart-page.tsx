import { useId, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import {
  ShoppingBag,
  Minus,
  Plus,
  Trash2,
  Tag,
  Loader2,
  AlertCircle,
  Info,
  Lock,
  ArrowRight,
  ShieldCheck,
  X,
} from "lucide-react";
import { useCart, type CartLineItem } from "./cart-context";
import { products as demoProducts, money } from "@/data/store";
import { Button } from "@/components/ui/button";
import { isShopifyConfigured } from "@/lib/shopify";
import { shopifyImageUrl } from "@/lib/shopify-image";

export function CartPage() {
  if (isShopifyConfigured) {
    return <ShopifyCartPage />;
  }
  return <DemoCartPage />;
}

// ─── Shopify Cart Page ────────────────────────────────────────────────────────

/**
 * Cart actions report their own failures (inline and as a toast) before rejecting; this only
 * keeps the rejection from surfacing as an unhandled promise.
 */
function settle(action: Promise<unknown>): void {
  action.catch(() => {});
}

function Breadcrumb() {
  return (
    <nav className="breadcrumb" aria-label="Breadcrumb">
      <ol>
        <li>
          <Link to="/">Home</Link>
        </li>
        <li aria-hidden="true">/</li>
        <li aria-current="page">Your Bag</li>
      </ol>
    </nav>
  );
}

function CartMessages({
  error,
  checkoutError,
  notice,
}: {
  error: string | null;
  checkoutError: string | null;
  notice: string | null;
}) {
  const alerts: ReactNode[] = [];
  if (error) alerts.push(<Message key="error" role="alert" text={error} />);
  if (checkoutError) alerts.push(<Message key="checkout" role="alert" text={checkoutError} />);
  if (notice) alerts.push(<Message key="notice" role="status" text={notice} />);
  return alerts.length ? <>{alerts}</> : null;
}

function Message({ role, text }: { role: "alert" | "status"; text: string }) {
  const Icon = role === "alert" ? AlertCircle : Info;
  return (
    <div className="cart-error" role={role}>
      <Icon size={16} aria-hidden="true" />
      <span>{text}</span>
    </div>
  );
}

function ShopifyCartPage() {
  const {
    lines,
    count,
    subtotal,
    discountTotal,
    total,
    discountCodes,
    status,
    loading,
    isCheckingOut,
    error,
    notice,
    checkoutError,
    updateItem,
    removeItem,
    applyDiscount,
    removeDiscount,
    openCheckout,
    reloadCart,
  } = useCart();
  const discountInputId = useId();
  const [discountInput, setDiscountInput] = useState("");
  const [discountError, setDiscountError] = useState<string | null>(null);
  const [applyingDiscount, setApplyingDiscount] = useState(false);
  const [removingCode, setRemovingCode] = useState<string | null>(null);

  const currencyCode = lines[0]?.currencyCode ?? "INR";
  const hasLines = lines.length > 0;
  const busy = loading || isCheckingOut;
  const discountBusy = applyingDiscount || removingCode !== null || isCheckingOut;

  const handleApplyDiscount = async () => {
    const code = discountInput.trim().toUpperCase();
    if (!code || discountBusy) return;
    setApplyingDiscount(true);
    setDiscountError(null);
    try {
      // Rejects with a shopper-friendly message when Shopify can't apply the code.
      await applyDiscount(code);
      setDiscountInput("");
    } catch (err) {
      setDiscountError(err instanceof Error ? err.message : "Could not apply discount.");
    } finally {
      setApplyingDiscount(false);
    }
  };

  const handleRemoveDiscount = async (code: string) => {
    if (discountBusy) return;
    setRemovingCode(code);
    setDiscountError(null);
    try {
      await removeDiscount(code);
    } catch (err) {
      setDiscountError(err instanceof Error ? err.message : "Could not remove the discount.");
    } finally {
      setRemovingCode(null);
    }
  };

  const changeQuantity = (line: CartLineItem, quantity: number) => {
    if (line.lineId) settle(updateItem(line.lineId, quantity));
  };
  const remove = (line: CartLineItem) => {
    if (line.lineId) settle(removeItem(line.lineId));
  };

  // Until the saved bag has been looked up (server render, first paint, restore in flight) show a
  // loading state rather than flashing "your bag is empty" at someone with items saved.
  if (!hasLines && (status === "unknown" || status === "restoring")) {
    return (
      <div className="page-width">
        <Breadcrumb />
        <div className="empty-state" aria-busy="true">
          <Loader2 size={36} className="animate-spin" aria-hidden="true" />
          <h1>Your Shopping Bag</h1>
          <p>Loading your bag…</p>
        </div>
      </div>
    );
  }

  if (!hasLines && status === "error") {
    return (
      <div className="page-width">
        <Breadcrumb />
        <div className="empty-state">
          <ShoppingBag size={42} aria-hidden="true" />
          <h1>We couldn't load your bag</h1>
          <p role="alert">{error ?? "Please check your connection and try again."}</p>
          <Button onClick={() => settle(reloadCart())}>Try again</Button>
        </div>
      </div>
    );
  }

  if (!hasLines) {
    return (
      <div className="page-width">
        <Breadcrumb />
        <CartMessages error={error} checkoutError={checkoutError} notice={notice} />
        <div className="empty-state">
          <ShoppingBag size={42} aria-hidden="true" />
          <h1>A little sparkle is missing</h1>
          <p>Your bag is empty. Discover something that feels like you.</p>
          <Button asChild>
            <Link to="/shop">Explore the Collection</Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="page-width">
      <Breadcrumb />
      <div className="page-title">
        <p className="eyebrow text-primary">YOUR LITTLE COLLECTION</p>
        <h1>Your Shopping Bag</h1>
      </div>

      {/* Announces quantity and total changes to screen readers. */}
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {`${count} ${count === 1 ? "item" : "items"} in your bag. Total ${money(total, currencyCode)}.`}
      </p>

      <CartMessages error={error} checkoutError={null} notice={notice} />

      <div className="cart-layout">
        {/* Line items */}
        <div>
          {lines.map((line) => (
            <article className="cart-item" key={line.lineId ?? line.merchandiseId}>
              <Link
                to="/products/$slug"
                params={{ slug: line.handle }}
                tabIndex={-1}
                aria-hidden="true"
              >
                {line.image ? (
                  <img
                    src={shopifyImageUrl(line.image, 200)}
                    alt=""
                    width={100}
                    height={125}
                  />
                ) : (
                  <div className="cart-item-placeholder" />
                )}
              </Link>
              <div>
                <Link to="/products/$slug" params={{ slug: line.handle }}>
                  <h2>{line.productTitle}</h2>
                </Link>
                <p>{line.variantTitle !== "Default Title" ? line.variantTitle : ""}</p>
                <div className="quantity-control">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Decrease quantity of ${line.productTitle}`}
                    disabled={busy || line.quantity <= 1}
                    onClick={() => changeQuantity(line, line.quantity - 1)}
                  >
                    <Minus size={14} aria-hidden="true" />
                  </Button>
                  <span>
                    <span className="sr-only">Quantity </span>
                    {line.quantity}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Increase quantity of ${line.productTitle}`}
                    disabled={busy || line.quantity >= line.maxQuantity}
                    onClick={() => changeQuantity(line, line.quantity + 1)}
                  >
                    <Plus size={14} aria-hidden="true" />
                  </Button>
                </div>
              </div>
              <div className="cart-line-end">
                <div className="cart-line-price">
                  <span>{money(line.lineTotal, line.currencyCode)}</span>
                  {line.lineCompareAtTotal !== null && (
                    <span className="cart-line-compare">
                      <span className="sr-only">Was </span>
                      {money(line.lineCompareAtTotal, line.currencyCode)}
                    </span>
                  )}
                </div>
                <div className="mt-5">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove ${line.productTitle} from bag`}
                    disabled={busy}
                    onClick={() => remove(line)}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </Button>
                </div>
              </div>
            </article>
          ))}
        </div>

        {/* Summary */}
        <aside className="cart-total">
          <h2>Bag Summary</h2>
          <div className="total-row">
            <span>Subtotal</span>
            <span>{money(subtotal, currencyCode)}</span>
          </div>
          {discountTotal > 0 && (
            <div className="total-row">
              <span>Discounts</span>
              <span>−{money(discountTotal, currencyCode)}</span>
            </div>
          )}
          {total !== subtotal && (
            <div className="total-row total-row--main">
              <span>Total</span>
              <span>{money(total, currencyCode)}</span>
            </div>
          )}

          {/* Discount */}
          <div className="discount-block">
            {discountCodes.map((code) => (
              <div key={code.code} className="discount-applied">
                <Tag size={14} aria-hidden="true" />
                {code.applicable ? (
                  <span>{code.code}</span>
                ) : (
                  <span className="discount-invalid" style={{ marginBottom: 0 }}>
                    {code.code} — not applicable
                  </span>
                )}
                <button
                  type="button"
                  aria-label={`Remove discount ${code.code}`}
                  onClick={() => void handleRemoveDiscount(code.code)}
                  disabled={discountBusy}
                  className="discount-remove"
                >
                  {removingCode === code.code ? (
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <X size={14} aria-hidden="true" />
                  )}
                </button>
              </div>
            ))}
            <form
              className="discount-form"
              onSubmit={(e) => {
                e.preventDefault();
                void handleApplyDiscount();
              }}
              noValidate
            >
              <label htmlFor={discountInputId} className="sr-only">
                Discount code
              </label>
              <input
                id={discountInputId}
                type="text"
                className="field"
                placeholder="Discount code"
                autoComplete="off"
                autoCapitalize="characters"
                value={discountInput}
                aria-invalid={discountError ? true : undefined}
                aria-describedby={discountError ? `${discountInputId}-error` : undefined}
                onChange={(e) => {
                  setDiscountInput(e.target.value);
                  setDiscountError(null);
                }}
              />
              <Button
                type="submit"
                variant="outline"
                disabled={discountBusy || !discountInput.trim()}
              >
                {applyingDiscount ? (
                  <Loader2 size={14} className="animate-spin" aria-label="Applying" />
                ) : (
                  "Apply"
                )}
              </Button>
            </form>
            {discountError && (
              <p id={`${discountInputId}-error`} className="discount-error" role="alert">
                {discountError}
              </p>
            )}
          </div>

          <p className="cart-tax-note">Taxes and shipping are calculated at checkout.</p>

          {checkoutError && (
            <div
              role="alert"
              style={{
                padding: "0.75rem 1rem",
                borderRadius: 6,
                background: "color-mix(in oklab, var(--destructive) 10%, transparent)",
                border: "1px solid color-mix(in oklab, var(--destructive) 30%, transparent)",
                color: "var(--destructive)",
                fontSize: "0.85rem",
                marginBottom: "1rem",
              }}
            >
              {checkoutError}
            </div>
          )}

          <Button
            onClick={() => settle(openCheckout())}
            disabled={busy || !count}
            className="checkout-btn w-full"
          >
            {isCheckingOut ? (
              <span style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem" }}>
                <Loader2 size={16} className="animate-spin" aria-hidden="true" /> Connecting to
                Secure Checkout...
              </span>
            ) : (
              <span style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem" }}>
                <Lock size={15} aria-hidden="true" /> Proceed to Shopify Checkout{" "}
                <ArrowRight size={16} aria-hidden="true" />
              </span>
            )}
          </Button>

          <div
            className="cart-security-badge"
            style={{
              marginTop: "1.25rem",
              padding: "0.85rem",
              borderRadius: "8px",
              background: "color-mix(in oklab, var(--muted) 40%, transparent)",
              border: "1px solid color-mix(in oklab, var(--border) 50%, transparent)",
              textAlign: "center",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "0.45rem",
                fontSize: "0.82rem",
                fontWeight: 500,
              }}
            >
              <ShieldCheck size={16} className="text-primary" aria-hidden="true" />
              <span>Secure checkout powered by Shopify</span>
            </div>
            <p
              style={{
                fontSize: "0.75rem",
                color: "var(--muted-foreground)",
                marginTop: "0.35rem",
                marginBottom: 0,
              }}
            >
              Accepting UPI (Google Pay, PhonePe, Paytm), Credit/Debit Cards, NetBanking (50+ Banks)
              & Wallets.
            </p>
          </div>

          <Link className="text-link mt-4" to="/shop">
            Continue shopping
          </Link>
        </aside>
      </div>
    </div>
  );
}

// ─── Demo Cart Page ───────────────────────────────────────────────────────────

function DemoCartPage() {
  const { items, update, remove } = useCart();
  const total = items.reduce(
    (n, item) =>
      n + (demoProducts.find((p) => p.id === item.productId)?.price ?? 0) * item.quantity,
    0,
  );

  if (!items.length) {
    return (
      <div className="page-width">
        <div className="breadcrumb">
          <Link to="/">Home</Link>
          <span>/</span>
          <span>Your Bag</span>
        </div>
        <div className="empty-state">
          <ShoppingBag size={42} />
          <h2>A little sparkle is missing</h2>
          <p>Your bag is empty. Discover something that feels like you.</p>
          <Button asChild>
            <Link to="/shop">Explore the Collection</Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="page-width">
      <div className="breadcrumb">
        <Link to="/">Home</Link>
        <span>/</span>
        <span>Your Bag</span>
      </div>
      <div className="page-title">
        <p className="eyebrow text-primary">YOUR LITTLE COLLECTION</p>
        <h1>Your Shopping Bag</h1>
      </div>
      <div className="cart-layout">
        <div>
          {items.map((item) => {
            const p = demoProducts.find((p) => p.id === item.productId);
            if (!p) return null;
            return (
              <article className="cart-item" key={`${p.id}-${item.variant}`}>
                <Link to="/products/$slug" params={{ slug: p.slug }}>
                  <img src={p.image} alt={p.name} width={100} height={125} />
                </Link>
                <div>
                  <Link to="/products/$slug" params={{ slug: p.slug }}>
                    <h2>{p.name}</h2>
                  </Link>
                  <p>{item.variant}</p>
                  <div className="quantity-control">
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Decrease ${p.name} quantity`}
                      disabled={item.quantity === 1}
                      onClick={() => update(p.id, item.variant, item.quantity - 1)}
                    >
                      <Minus />
                    </Button>
                    <span>{item.quantity}</span>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Increase ${p.name} quantity`}
                      disabled={item.quantity === 99}
                      onClick={() => update(p.id, item.variant, item.quantity + 1)}
                    >
                      <Plus />
                    </Button>
                  </div>
                </div>
                <div className="cart-line-end">
                  <span>{money(p.price * item.quantity)}</span>
                  <div className="mt-5">
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove ${p.name}`}
                      onClick={() => remove(p.id, item.variant)}
                    >
                      <Trash2 size={16} />
                    </Button>
                  </div>
                </div>
              </article>
            );
          })}
          <p className="gallery-note">Demo bag — no stock is reserved.</p>
        </div>
        <aside className="cart-total">
          <h2>Bag Summary</h2>
          <div className="total-row">
            <span>Subtotal</span>
            <span>{money(total)}</span>
          </div>
          <p>Connect Shopify to enable real checkout and payment.</p>
          <Button disabled>Checkout unavailable</Button>
          <Link className="text-link mt-4" to="/shop">
            Continue exploring
          </Link>
        </aside>
      </div>
    </div>
  );
}
