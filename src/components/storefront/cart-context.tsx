/**
 * Cart Context
 *
 * Shopify mode (credentials configured): every cart operation goes to the Storefront Cart API;
 * the cart id is persisted in localStorage. Failures are shown to the customer (inline and as a
 * toast) in shopper-friendly words — the cart never substitutes demo products for a failed request.
 * Checkout hands off to the Shopify-hosted `checkoutUrl`, where Shopify handles payment (whichever
 * gateways are enabled in Shopify Admin) and creates the order. Nothing here reserves stock.
 *
 * Every cart read and write (restoring the saved bag, mutations, resyncs, the checkout hand-off)
 * runs one at a time through a single queue, so rapid clicks or a slow restore can never apply an
 * older cart over a newer one.
 *
 * Demo mode (no credentials): an in-memory sample cart with no stock, payment or order semantics.
 */

import type React from "react";
import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { isShopifyConfigured, ShopifyApiError } from "@/lib/shopify";
import { validateCartItem, type CartItem } from "@/services/commerce";
import { products as demoProducts } from "@/data/store";
import {
  ensureCart,
  createCart,
  clearPersistedCartId,
  isCartGoneError,
  resolveCheckoutUrl,
  getCart,
  getPersistedCartId,
  addCartLines,
  updateCartLines,
  removeCartLines,
  applyDiscountCode as applyDiscountCodeAPI,
  updateCartBuyerIdentity,
  getFreshCheckoutUrl,
  cartWarningsMessage,
  type CartWarning,
  type ShopifyCart,
  type ShopifyCartLine,
} from "@/services/shopify-cart";
import { useCustomer } from "./customer-context";
import { trackAddToCart } from "@/services/shopify-analytics";

// ─── Types ─────────────────────────────────────────────────────────────────────

export interface CartLineItem {
  /** Shopify line item ID (gid://shopify/CartLine/...) */
  lineId?: string;
  /** Shopify variant GID */
  merchandiseId: string;
  /** Shopify product GID */
  productId: string;
  /** Human-readable product title */
  productTitle: string;
  /** Human-readable variant label */
  variantTitle: string;
  quantity: number;
  /** Unit price Shopify charges for this line. */
  price: number;
  /** Unit "was" price, when the variant has one. */
  compareAtPrice: number | null;
  /** Shopify's own line total (`cost.totalAmount`), including line-level discounts. */
  lineTotal: number;
  /** Struck-through total for the line when it is higher than `lineTotal`, otherwise null. */
  lineCompareAtTotal: number | null;
  /** Highest quantity the shopper can choose: Shopify's stock when reported, capped at 99. */
  maxQuantity: number;
  image: string | null;
  handle: string;
  selectedOptions: { name: string; value: string }[];
  currencyCode: string;
}

/**
 * - `unknown`: server render and first client paint, before the saved bag has been looked up
 * - `restoring`: the saved bag is being loaded from Shopify
 * - `ready`: the lines reflect Shopify (or there is no saved bag)
 * - `error`: the saved bag could not be loaded; `reloadCart` tries again
 */
export type CartStatus = "unknown" | "restoring" | "ready" | "error";

export interface CartState {
  lines: CartLineItem[];
  count: number;
  /** Merchandise subtotal before cart-level discounts (Shopify `cost.subtotalAmount`). */
  subtotal: number;
  /** Cart-level discounts (codes and automatic order discounts) as a positive amount. */
  discountTotal: number;
  /** Merchandise amount after discounts: what free-shipping thresholds are measured against. */
  discountedSubtotal: number;
  total: number;
  checkoutUrl: string | null;
  discountCodes: { code: string; applicable: boolean }[];
  status: CartStatus;
  /** A cart change is in flight. Loading the saved bag is reported by `status` instead. */
  loading: boolean;
  error: string | null;
  /** Shopper-facing note about the last change, e.g. Shopify added less because of stock. */
  notice: string | null;
  isCheckingOut: boolean;
  checkoutError: string | null;

  // Drawer control
  isDrawerOpen: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;

  // Actions. Each rejects with a shopper-friendly message after reporting the failure itself.
  addItem: (merchandiseId: string, quantity?: number) => Promise<void>;
  updateItem: (lineId: string, quantity: number) => Promise<void>;
  removeItem: (lineId: string) => Promise<void>;
  applyDiscount: (code: string) => Promise<void>;
  /** Removes one discount code, or every code when called without one. */
  removeDiscount: (code?: string) => Promise<void>;
  openCheckout: () => Promise<void>;
  /** Loads the bag from Shopify again (the "Try again" action after a failed restore). */
  reloadCart: () => Promise<void>;

  // Legacy demo-mode helpers
  add: (item: CartItem) => void;
  update: (id: string, variant: string, quantity: number) => void;
  remove: (id: string, variant: string) => void;
  items: CartItem[];
}

// ─── Context ───────────────────────────────────────────────────────────────────

const globalKey = "__goldCrownCartContext";
const g = globalThis as unknown as Record<string, React.Context<CartState | null> | undefined>;
const CartContext = (g[globalKey] ??= createContext<CartState | null>(null));

const emptyCart: CartState = {
  lines: [],
  count: 0,
  subtotal: 0,
  discountTotal: 0,
  discountedSubtotal: 0,
  total: 0,
  checkoutUrl: null,
  discountCodes: [],
  status: "ready",
  loading: false,
  error: null,
  notice: null,
  isCheckingOut: false,
  checkoutError: null,
  isDrawerOpen: false,
  openDrawer: () => {},
  closeDrawer: () => {},
  addItem: async () => {},
  updateItem: async () => {},
  removeItem: async () => {},
  applyDiscount: async () => {},
  removeDiscount: async () => {},
  openCheckout: async () => {},
  reloadCart: async () => {},
  add: () => {},
  update: () => {},
  remove: () => {},
  items: [],
};

// ─── Shopper-facing copy ───────────────────────────────────────────────────────

const MESSAGES = {
  connection: "We couldn't reach the store. Please check your connection and try again.",
  unavailable: "Your bag is temporarily unavailable. Please try again shortly.",
  expired: "Your bag had expired. Please add your items again.",
  unconfirmed:
    "The connection dropped before we could confirm that change. Please check your bag before trying again.",
  restoreFailed: "We couldn't load your saved bag. Please check your connection and try again.",
  rebuilt: "Your bag had expired, so we've restored your items in a fresh bag.",
  rebuiltBeforeCheckout:
    "Your bag had expired, so we've restored your items. Please review them and continue to checkout.",
  signedOut: "You've signed out, so the bag on this device has been cleared.",
  updateFailed: "We couldn't update your bag. Please try again.",
  addFailed: "We couldn't add this to your bag. Please try again.",
  discountRejected: "Discount code is not valid or does not apply to your cart.",
  discountFailed: "We couldn't update the discount. Please try again.",
  checkoutFailed: "We couldn't open checkout. Please try again.",
} as const;

// ─── Helpers ───────────────────────────────────────────────────────────────────

type Money = { amount: string; currencyCode: string };
type CartLineInput = { merchandiseId: string; quantity: number };

const MAX_LINE_QUANTITY = 99;
/** Minimum gap between background resyncs triggered by returning to the tab. */
const RESYNC_INTERVAL_MS = 15_000;
/** `ShopifyApiError.code` for a write that may or may not have been applied (see @/lib/shopify). */
const UNKNOWN_OUTCOME = "UNKNOWN_OUTCOME";

function toAmount(money: { amount: string } | null | undefined): number | null {
  if (!money) return null;
  const value = Number.parseFloat(money.amount);
  return Number.isFinite(value) ? value : null;
}

const roundMoney = (value: number) => Math.round(value * 100) / 100;

const clampQuantity = (quantity: number) =>
  Math.max(0, Math.min(MAX_LINE_QUANTITY, Math.floor(quantity)));

function shopifyLineToCartLine(line: ShopifyCartLine): CartLineItem {
  // Per-unit costs and stock are optional selections; fall back to the variant price without them.
  const cost = line.cost as ShopifyCartLine["cost"] & {
    amountPerQuantity?: Money | null;
    compareAtAmountPerQuantity?: Money | null;
  };
  const merchandise = line.merchandise as ShopifyCartLine["merchandise"] & {
    quantityAvailable?: number | null;
  };
  const quantity = line.quantity;
  const price = toAmount(cost.amountPerQuantity) ?? toAmount(merchandise.price) ?? 0;
  const lineTotal = toAmount(cost.totalAmount) ?? roundMoney(price * quantity);
  const lineSubtotal = toAmount(cost.subtotalAmount) ?? lineTotal;
  const compareAtPrice =
    toAmount(cost.compareAtAmountPerQuantity) ?? toAmount(merchandise.compareAtPrice);
  const wasTotal = Math.max(
    lineSubtotal,
    compareAtPrice !== null ? roundMoney(compareAtPrice * quantity) : 0,
  );
  const stock = merchandise.quantityAvailable;
  return {
    lineId: line.id,
    merchandiseId: merchandise.id,
    productId: merchandise.product.id,
    productTitle: merchandise.product.title,
    variantTitle: merchandise.title,
    quantity,
    price,
    compareAtPrice,
    lineTotal,
    lineCompareAtTotal: wasTotal > lineTotal ? wasTotal : null,
    // Zero or negative stock with the line still in the bag means "continue selling" is on.
    maxQuantity:
      typeof stock === "number" && stock > 0
        ? Math.min(MAX_LINE_QUANTITY, stock)
        : MAX_LINE_QUANTITY,
    image: merchandise.image?.url ?? null,
    handle: merchandise.product.handle,
    selectedOptions: merchandise.selectedOptions,
    currencyCode: cost.totalAmount?.currencyCode ?? merchandise.price.currencyCode,
  };
}

interface CartSnapshot {
  cartId: string | null;
  lines: CartLineItem[];
  count: number;
  subtotal: number;
  discountTotal: number;
  discountedSubtotal: number;
  total: number;
  checkoutUrl: string | null;
  discountCodes: { code: string; applicable: boolean }[];
}

const EMPTY_SNAPSHOT: CartSnapshot = {
  cartId: null,
  lines: [],
  count: 0,
  subtotal: 0,
  discountTotal: 0,
  discountedSubtotal: 0,
  total: 0,
  checkoutUrl: null,
  discountCodes: [],
};

function shopifyCartToSnapshot(cart: ShopifyCart): CartSnapshot {
  const subtotal = toAmount(cart.cost.subtotalAmount) ?? 0;
  const total = toAmount(cart.cost.totalAmount) ?? subtotal;
  // Prefer Shopify's cart-level allocations when the query selects them. Otherwise a total below
  // the subtotal can only come from discounts: taxes and duties only ever add to it.
  const allocations = (
    cart as { discountAllocations?: { discountedAmount?: Money | null }[] | null }
  ).discountAllocations;
  const discountTotal = Array.isArray(allocations)
    ? roundMoney(allocations.reduce((sum, a) => sum + (toAmount(a.discountedAmount) ?? 0), 0))
    : roundMoney(Math.max(0, subtotal - total));
  return {
    cartId: cart.id,
    lines: cart.lines.nodes.map(shopifyLineToCartLine),
    count: cart.totalQuantity,
    subtotal,
    discountTotal,
    discountedSubtotal: roundMoney(Math.max(0, subtotal - discountTotal)),
    total,
    checkoutUrl: cart.checkoutUrl,
    discountCodes: cart.discountCodes,
  };
}

function toLineInputs(lines: CartLineItem[]): CartLineInput[] {
  return lines.map((l) => ({ merchandiseId: l.merchandiseId, quantity: l.quantity }));
}

/** Mutation results carry Shopify's `warnings`; plain cart reads don't. */
function readWarnings(cart: ShopifyCart | null): CartWarning[] {
  const warnings = (cart as { warnings?: CartWarning[] | null } | null)?.warnings;
  return Array.isArray(warnings) ? warnings : [];
}

/** An error whose message is already written for shoppers. */
class CartActionError extends Error {
  readonly original: unknown;

  constructor(message: string, original?: unknown) {
    super(message);
    this.name = "CartActionError";
    this.original = original;
  }
}

function isUnknownOutcome(err: unknown): boolean {
  return err instanceof ShopifyApiError && err.code === UNKNOWN_OUTCOME;
}

/**
 * Maps any cart failure to shopper-facing copy. Shopify's own userError messages (sold out,
 * quantity limits…) are written for customers and pass through. Transport, auth, plan and
 * configuration errors, which can name env variables or billing state, never reach the page.
 */
function cartErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof CartActionError) return err.message;
  if (isCartGoneError(err)) return MESSAGES.expired;
  if (isUnknownOutcome(err)) return MESSAGES.unconfirmed;
  if (err instanceof ShopifyApiError) {
    if (err.retryable || err.status === 429 || (err.status ?? 0) >= 500) return MESSAGES.connection;
    if (err.status !== undefined) return MESSAGES.unavailable;
    if (/VITE_|not configured|^Shopify\b/i.test(err.message)) return MESSAGES.unavailable;
    return err.message || fallback;
  }
  return fallback;
}

interface CartTaskOptions {
  /**
   * The lines the shopper wants, used to rebuild a cart Shopify no longer has (update / remove,
   * whose line ids die with the old cart). Without it the change is re-run on a rebuilt copy of
   * the current bag (add, discounts).
   */
  rebuild?: (lines: CartLineItem[]) => CartLineInput[];
  /** Put the failure in `error` (shown in the drawer and on the cart page). */
  showInline?: boolean;
  /** Also show the failure as a toast. */
  showToast?: boolean;
  openDrawerOnSuccess?: boolean;
  fallbackMessage?: string;
  /** Treat these Shopify warnings as a failure (e.g. an add that put nothing in the bag). */
  rejectWhen?: (warnings: CartWarning[]) => boolean;
}

// ─── Provider ─────────────────────────────────────────────────────────────────

export function CartProvider({ children }: { children: ReactNode }) {
  if (isShopifyConfigured) {
    return <ShopifyCartProvider>{children}</ShopifyCartProvider>;
  }
  return <DemoCartProvider>{children}</DemoCartProvider>;
}

// ─── Shopify Cart Provider ─────────────────────────────────────────────────────

function ShopifyCartProvider({ children }: { children: ReactNode }) {
  const { customer, token } = useCustomer();
  const customerEmail = customer?.email ?? null;
  // Only legacy Storefront tokens can be attached from the browser. Customer Account (OAuth)
  // tokens stay in the HttpOnly server session, so those shoppers get their email pre-filled only.
  const legacyToken = token && token !== "oauth_session_active" ? token : null;

  const [snapshot, setSnapshot] = useState<CartSnapshot>(EMPTY_SNAPSHOT);
  // "unknown" on the server and the first client render keeps hydration consistent and stops a
  // saved bag from flashing as "empty" before it has been looked up.
  const [status, setStatusState] = useState<CartStatus>("unknown");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isCheckingOut, setIsCheckingOut] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);

  // Refs give queued async work the latest values without stale closures.
  const snapshotRef = useRef<CartSnapshot>(EMPTY_SNAPSHOT);
  /** The cart changes are sent to. Can be set while `snapshot` is empty (restore failed). */
  const cartIdRef = useRef<string | null>(null);
  const statusRef = useRef<CartStatus>("unknown");
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const checkingOutRef = useRef(false);
  const lastSyncRef = useRef(0);
  const linkedIdentityRef = useRef<string | null>(null);
  const previousEmailRef = useRef<string | null>(customerEmail);

  const setStatus = useCallback((next: CartStatus) => {
    statusRef.current = next;
    setStatusState(next);
  }, []);

  const openDrawer = useCallback(() => setIsDrawerOpen(true), []);
  const closeDrawer = useCallback(() => setIsDrawerOpen(false), []);

  const applyCart = useCallback(
    (cart: ShopifyCart) => {
      const next = shopifyCartToSnapshot(cart);
      snapshotRef.current = next;
      cartIdRef.current = cart.id;
      lastSyncRef.current = Date.now();
      setSnapshot(next);
      // A "couldn't load your bag" message is stale once Shopify has answered.
      if (statusRef.current === "error") setError(null);
      setStatus("ready");
    },
    [setStatus],
  );

  const resetCart = useCallback(() => {
    clearPersistedCartId();
    cartIdRef.current = null;
    snapshotRef.current = EMPTY_SNAPSHOT;
    lastSyncRef.current = Date.now();
    setSnapshot(EMPTY_SNAPSHOT);
    setStatus("ready");
  }, [setStatus]);

  /** Runs cart work one task at a time, in call order. A failed task never blocks the next. */
  const enqueue = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const run = queueRef.current.then(task);
    queueRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }, []);

  /** Loads the saved bag. Only an explicit "cart does not exist" answer discards the saved id. */
  const restore = useCallback(
    () =>
      enqueue(async () => {
        const savedId = getPersistedCartId() ?? cartIdRef.current;
        if (!savedId) {
          setStatus("ready");
          return;
        }
        setStatus("restoring");
        try {
          const cart = await getCart(savedId);
          if (cart) applyCart(cart);
          else resetCart();
        } catch (err) {
          console.warn("[cart] Could not restore the saved bag:", err);
          // Keep targeting the saved bag so the next change merges into it instead of starting over.
          cartIdRef.current = savedId;
          setStatus("error");
          setError(MESSAGES.restoreFailed);
        }
      }),
    [enqueue, applyCart, resetCart, setStatus],
  );

  /** Re-reads the bag (another tab changed it, back from checkout…). Quiet on failure. */
  const refresh = useCallback(
    () =>
      enqueue(async () => {
        const id = getPersistedCartId() ?? cartIdRef.current;
        if (!id) return;
        try {
          const cart = await getCart(id);
          if (cart) applyCart(cart);
          else resetCart();
        } catch (err) {
          console.warn("[cart] Could not refresh the bag:", err);
        }
      }),
    [enqueue, applyCart, resetCart],
  );

  useEffect(() => {
    void restore();
  }, [restore]);

  /**
   * Runs a cart change through the queue. On failure it reports the problem (inline and/or toast)
   * and rejects with a shopper-friendly message. An expired cart is rebuilt from the bag on screen.
   */
  const withCart = useCallback(
    (
      run: (cartId: string) => Promise<ShopifyCart>,
      options: CartTaskOptions = {},
    ): Promise<void> => {
      const {
        rebuild,
        showInline = true,
        showToast = true,
        openDrawerOnSuccess = false,
        fallbackMessage = MESSAGES.updateFailed,
        rejectWhen,
      } = options;

      return enqueue(async () => {
        setLoading(true);
        setError(null);
        setNotice(null);
        let cartId = cartIdRef.current;

        // The cart expired or was checked out elsewhere: rebuild it from the lines on screen so the
        // shopper doesn't silently lose their bag, then carry out their change on the new cart.
        const recover = async (goneErr: unknown): Promise<ShopifyCart | null> => {
          let fresh: ShopifyCart;
          try {
            if (rebuild) {
              const desired = rebuild(snapshotRef.current.lines);
              return desired.length ? await createCart(desired) : null;
            }
            fresh = await createCart(toLineInputs(snapshotRef.current.lines));
          } catch (rebuildErr) {
            console.warn("[cart] Could not rebuild the expired bag:", rebuildErr);
            throw goneErr;
          }
          applyCart(fresh);
          return run(fresh.id);
        };

        try {
          if (!cartId) {
            const cart = await ensureCart();
            applyCart(cart);
            cartId = cart.id;
          }

          let updated: ShopifyCart | null;
          let rebuilt = false;
          try {
            updated = await run(cartId);
          } catch (err) {
            if (!isCartGoneError(err)) throw err;
            updated = await recover(err);
            rebuilt = updated !== null;
          }

          if (updated) applyCart(updated);
          else resetCart();

          const warnings = readWarnings(updated);
          const adjusted = cartWarningsMessage(warnings);
          if (adjusted && rejectWhen?.(warnings)) throw new CartActionError(adjusted);
          const message = [rebuilt ? MESSAGES.rebuilt : null, adjusted].filter(Boolean).join(" ");
          if (message) {
            setNotice(message);
            if (adjusted) toast.warning(message, { id: "cart-notice" });
            else toast.info(message, { id: "cart-notice" });
          }
          if (openDrawerOnSuccess) setIsDrawerOpen(true);
        } catch (err) {
          if (isUnknownOutcome(err) && cartId) {
            // Shopify may have applied the change: show the real bag rather than guessing.
            try {
              const current = await getCart(cartId);
              if (current) applyCart(current);
            } catch {
              // keep what is on screen
            }
          }
          if (isCartGoneError(err)) resetCart();
          const message = cartErrorMessage(err, fallbackMessage);
          if (!(err instanceof CartActionError)) console.warn("[cart] Cart change failed:", err);
          if (showInline) setError(message);
          if (showToast) toast.error(message, { id: "cart-error" });
          throw new CartActionError(message, err);
        } finally {
          setLoading(false);
        }
      });
    },
    [enqueue, applyCart, resetCart],
  );

  const addItem = useCallback(
    async (merchandiseId: string, quantity = 1) => {
      const qty = Math.max(1, clampQuantity(quantity));
      await withCart((id) => addCartLines(id, [{ merchandiseId, quantity: qty }]), {
        openDrawerOnSuccess: true,
        fallbackMessage: MESSAGES.addFailed,
        // Nothing was added: don't let the product page claim "Added to your bag".
        rejectWhen: (warnings) => warnings.some((w) => w.code === "MERCHANDISE_OUT_OF_STOCK"),
      });
      trackAddToCart({ cartId: cartIdRef.current, merchandiseId, quantity: qty });
    },
    [withCart],
  );

  const removeItem = useCallback(
    (lineId: string) =>
      withCart((id) => removeCartLines(id, [lineId]), {
        rebuild: (lines) => toLineInputs(lines.filter((l) => l.lineId !== lineId)),
      }),
    [withCart],
  );

  const updateItem = useCallback(
    async (lineId: string, quantity: number) => {
      const qty = clampQuantity(quantity);
      if (qty <= 0) return removeItem(lineId);
      await withCart((id) => updateCartLines(id, [{ id: lineId, quantity: qty }]), {
        rebuild: (lines) =>
          lines.map((l) => ({
            merchandiseId: l.merchandiseId,
            quantity: l.lineId === lineId ? qty : l.quantity,
          })),
      });
    },
    [withCart, removeItem],
  );

  const applyDiscount = useCallback(
    async (code: string) => {
      const trimmed = code.trim();
      if (!trimmed) return;
      const matches = (c: string) => c.toLowerCase() === trimmed.toLowerCase();
      await withCart(
        async (id) => {
          const previous = snapshotRef.current.discountCodes.map((d) => d.code);
          const next = previous.some(matches) ? previous : [...previous, trimmed];
          const updated = await applyDiscountCodeAPI(id, next);
          if (!updated.discountCodes.find((d) => matches(d.code))?.applicable) {
            // Don't leave a rejected code on the cart — restore the previous list, then report it.
            applyCart(await applyDiscountCodeAPI(id, previous));
            throw new CartActionError(MESSAGES.discountRejected);
          }
          return updated;
        },
        // The cart page shows this next to the code field, where the shopper is looking.
        { showInline: false, showToast: false, fallbackMessage: MESSAGES.discountFailed },
      );
    },
    [withCart, applyCart],
  );

  const removeDiscount = useCallback(
    async (code?: string) => {
      await withCart(
        (id) => {
          const remaining = code
            ? snapshotRef.current.discountCodes
                .map((d) => d.code)
                .filter((c) => c.toLowerCase() !== code.toLowerCase())
            : [];
          return applyDiscountCodeAPI(id, remaining);
        },
        { showInline: false, fallbackMessage: MESSAGES.discountFailed },
      );
    },
    [withCart],
  );

  // Hand off to Shopify-hosted checkout. Shopify owns payment, order creation and the
  // gateways configured under Settings → Payments; this app never touches payment data.
  const openCheckout = useCallback(async () => {
    if (checkingOutRef.current) return;
    if (!snapshotRef.current.count && !snapshotRef.current.lines.length) return;

    checkingOutRef.current = true;
    setIsCheckingOut(true);
    setCheckoutError(null);

    try {
      // Queued behind any pending change, so checkout always reflects the latest bag.
      const checkoutUrl = await enqueue(async (): Promise<string | null> => {
        let cartId = cartIdRef.current;
        if (!cartId) {
          const fresh = await ensureCart();
          applyCart(fresh);
          cartId = fresh.id;
        }

        // Pre-fill checkout for signed-in customers. Failure here must never block checkout.
        if (customerEmail) {
          try {
            const updated = await updateCartBuyerIdentity(cartId, {
              email: customerEmail,
              ...(legacyToken ? { customerAccessToken: legacyToken } : {}),
            });
            applyCart(updated);
          } catch (buyerErr) {
            console.warn("[cart] Could not attach buyer identity before checkout:", buyerErr);
          }
        }

        try {
          // Always use a fresh, authoritative checkout URL from Shopify.
          return await getFreshCheckoutUrl(cartId);
        } catch (err) {
          if (!isCartGoneError(err) || !snapshotRef.current.lines.length) throw err;
          // Expired, or already checked out in another tab. Rebuild the bag, but let the shopper
          // review it (prices or stock may have changed) instead of jumping straight to payment.
          try {
            applyCart(await createCart(toLineInputs(snapshotRef.current.lines)));
          } catch (rebuildErr) {
            console.warn("[cart] Could not rebuild the expired bag:", rebuildErr);
            throw err;
          }
          setNotice(MESSAGES.rebuiltBeforeCheckout);
          toast.info(MESSAGES.rebuiltBeforeCheckout, { id: "cart-notice" });
          return null;
        }
      });

      if (!checkoutUrl) {
        checkingOutRef.current = false;
        setIsCheckingOut(false);
        return;
      }
      window.location.assign(resolveCheckoutUrl(checkoutUrl, window.location.hostname));
    } catch (err) {
      if (isCartGoneError(err)) resetCart();
      const message = cartErrorMessage(err, MESSAGES.checkoutFailed);
      console.warn("[cart] Checkout hand-off failed:", err);
      setCheckoutError(message);
      toast.error(message, { id: "cart-checkout-error" });
      checkingOutRef.current = false;
      setIsCheckingOut(false);
    }
  }, [enqueue, applyCart, resetCart, customerEmail, legacyToken]);

  // Link the bag to a signed-in legacy customer as soon as both exist (after login or register,
  // and whenever a new cart is created), not only at checkout.
  const cartId = snapshot.cartId;
  useEffect(() => {
    if (!customerEmail || !legacyToken || !cartId) return;
    const key = `${cartId}|${legacyToken}`;
    if (linkedIdentityRef.current === key) return;
    linkedIdentityRef.current = key;
    void enqueue(async () => {
      if (cartIdRef.current !== cartId) return;
      try {
        applyCart(
          await updateCartBuyerIdentity(cartId, {
            email: customerEmail,
            customerAccessToken: legacyToken,
          }),
        );
      } catch (err) {
        linkedIdentityRef.current = null;
        console.warn("[cart] Could not link the bag to the signed-in customer:", err);
      }
    });
  }, [customerEmail, legacyToken, cartId, enqueue, applyCart]);

  // Shared-device privacy: on sign-out, drop the bag that carries the customer's buyer identity
  // (email / access token) so the next person can't check out with it. The next add starts a
  // fresh, anonymous cart.
  useEffect(() => {
    const previous = previousEmailRef.current;
    previousEmailRef.current = customerEmail;
    if (!previous || customerEmail) return;
    linkedIdentityRef.current = null;
    void enqueue(async () => {
      const hadItems = snapshotRef.current.lines.length > 0;
      resetCart();
      setError(null);
      setNotice(null);
      setCheckoutError(null);
      if (hadItems) toast.info(MESSAGES.signedOut, { id: "cart-signed-out" });
    });
  }, [customerEmail, enqueue, resetCart]);

  // Keep the bag in step with Shopify: back from checkout (bfcache), returning to the tab, coming
  // back online, or another tab switching to a different cart.
  useEffect(() => {
    const resync = () => void (statusRef.current === "error" ? restore() : refresh());
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      checkingOutRef.current = false;
      setIsCheckingOut(false);
      resync();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastSyncRef.current < RESYNC_INTERVAL_MS) return;
      resync();
    };
    const onStorage = () => {
      const stored = getPersistedCartId();
      if (stored === cartIdRef.current) return;
      if (stored) void refresh();
      // Another tab emptied or abandoned the shared cart (expired, signed out).
      else void enqueue(async () => resetCart());
    };
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", resync);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", resync);
      window.removeEventListener("storage", onStorage);
    };
  }, [restore, refresh, enqueue, resetCart]);

  // Demo-cart helpers exist only so the context shape is identical in both modes.
  // Live Shopify mode never fabricates cart lines.
  const noop = useCallback(() => {}, []);

  const value: CartState = {
    lines: snapshot.lines,
    count: snapshot.count,
    subtotal: snapshot.subtotal,
    discountTotal: snapshot.discountTotal,
    discountedSubtotal: snapshot.discountedSubtotal,
    total: snapshot.total,
    checkoutUrl: snapshot.checkoutUrl,
    discountCodes: snapshot.discountCodes,
    status,
    loading,
    error,
    notice,
    isCheckingOut,
    checkoutError,
    isDrawerOpen,
    openDrawer,
    closeDrawer,
    addItem,
    updateItem,
    removeItem,
    applyDiscount,
    removeDiscount,
    openCheckout,
    reloadCart: restore,
    add: noop,
    update: noop,
    remove: noop,
    items: [],
  };

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

// ─── Demo Cart Provider ────────────────────────────────────────────────────────

function DemoCartProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<CartItem[]>([]);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);

  const openDrawer = useCallback(() => setIsDrawerOpen(true), []);
  const closeDrawer = useCallback(() => setIsDrawerOpen(false), []);

  const add = (item: CartItem) => {
    if (!validateCartItem(item)) return;
    setItems((prev) => {
      const found = prev.find((p) => p.productId === item.productId && p.variant === item.variant);
      return found
        ? prev.map((p) =>
            p === found ? { ...p, quantity: Math.min(99, p.quantity + item.quantity) } : p,
          )
        : [...prev, item];
    });
    setIsDrawerOpen(true);
  };

  const remove = (id: string, variant: string) =>
    setItems((prev) => prev.filter((p) => p.productId !== id || p.variant !== variant));

  const update = (id: string, variant: string, quantity: number) => {
    if (!validateCartItem({ productId: id, variant, quantity })) return;
    setItems((prev) =>
      prev.map((p) => (p.productId === id && p.variant === variant ? { ...p, quantity } : p)),
    );
  };

  const demoLines: CartLineItem[] = items.map((item) => {
    const p = demoProducts.find((prod) => prod.id === item.productId);
    const price = p?.price ?? 0;
    return {
      lineId: `demo-${item.productId}-${item.variant}`,
      merchandiseId: item.productId,
      productId: item.productId,
      productTitle: p?.name ?? "Jewellery Piece",
      variantTitle: item.variant,
      quantity: item.quantity,
      price,
      compareAtPrice: null,
      lineTotal: roundMoney(price * item.quantity),
      lineCompareAtTotal: null,
      maxQuantity: MAX_LINE_QUANTITY,
      image: p?.image ?? null,
      handle: p?.slug ?? "",
      selectedOptions: [{ name: "Option", value: item.variant }],
      currencyCode: "INR",
    };
  });

  const subtotal = demoLines.reduce((acc, line) => acc + line.lineTotal, 0);

  const value: CartState = {
    lines: demoLines,
    count: items.reduce((n, p) => n + p.quantity, 0),
    subtotal,
    discountTotal: 0,
    discountedSubtotal: subtotal,
    total: subtotal,
    checkoutUrl: null,
    discountCodes: [],
    status: "ready",
    loading: false,
    error: null,
    notice: null,
    isCheckingOut: false,
    checkoutError: null,
    isDrawerOpen,
    openDrawer,
    closeDrawer,
    addItem: async () => {},
    updateItem: async () => {},
    removeItem: async () => {},
    applyDiscount: async () => {},
    removeDiscount: async () => {},
    openCheckout: async () => {},
    reloadCart: async () => {},
    add,
    update,
    remove,
    items,
  };

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

// ─── Hook ──────────────────────────────────────────────────────────────────────

export function useCart() {
  const context = useContext(CartContext);
  if (!context) {
    if (import.meta.env.DEV) console.warn("useCart used outside CartProvider; using empty bag.");
    return emptyCart;
  }
  return context;
}
