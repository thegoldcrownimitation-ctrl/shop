import { useState, useRef, useEffect } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import {
  Crown,
  Search,
  ShoppingBag,
  Menu,
  X,
  Instagram,
  ArrowUpRight,
  Heart,
  User,
  Package,
  MapPin,
  LogOut,
  ChevronDown,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCart } from "./cart-context";
import { useWishlist } from "@/hooks/use-wishlist";
import { useCustomer } from "./customer-context";
import { PredictiveSearchModal } from "./predictive-search";
import { brand, categories } from "@/data/store";
import { isShopifyConfigured } from "@/lib/shopify";
// 162×180 (2× display size, ~19 KB) copy of the brand logo; the 921×1024 original
// (src/assets/logo.png, Lovable-managed) is ~335 KB and was downloaded on every page.
import logo from "@/assets/logo-header.png";

// Single source of truth for the category taxonomy: src/data/store.ts `categories`
// (also used by the footer). TanStack Link marks the current page with
// data-status="active" + aria-current="page", styled in styles.css.
const Nav = () => (
  <>
    <Link to="/" activeOptions={{ exact: true }}>
      Home
    </Link>
    <Link to="/shop">Shop All</Link>
    {categories.map((c) => (
      <Link key={c.slug} to="/collections/$slug" params={{ slug: c.slug }}>
        {c.name}
      </Link>
    ))}
    <Link to="/about">About Us</Link>
  </>
);

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Header() {
  const [open, setOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const dropdownTriggerRef = useRef<HTMLButtonElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { count, openDrawer } = useCart();
  const { count: wishlistCount } = useWishlist();
  const { customer, logout } = useCustomer();

  const [scrolled, setScrolled] = useState(false);

  // Close dropdown on outside click
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // Compact sticky header after scrolling. The gap between the two thresholds
  // (hysteresis) is larger than the height change, so shrinking the header can
  // never push scrollY back across the threshold and cause flicker.
  useEffect(() => {
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const y = window.scrollY;
        setScrolled((prev) => (prev ? y > 40 : y > 140));
      });
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  // Close menus whenever the route changes (covers links, back/forward, redirects).
  useEffect(() => {
    setOpen(false);
    setDropdownOpen(false);
  }, [pathname]);

  // Mobile navigation drawer: modal behaviour — lock page scroll, trap Tab focus
  // inside the drawer, close on Escape, and return focus to the menu button.
  useEffect(() => {
    if (!open) return;
    const menuButton = menuButtonRef.current;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        return;
      }
      if (e.key !== "Tab" || !drawerRef.current) return;
      const items = drawerRef.current.querySelectorAll<HTMLElement>(FOCUSABLE);
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
      menuButton?.focus();
    };
  }, [open]);

  // Account dropdown: Escape closes it and returns focus to its trigger.
  useEffect(() => {
    if (!dropdownOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDropdownOpen(false);
        dropdownTriggerRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dropdownOpen]);

  return (
    <>
      <div className="announcement">{brand.announcement}</div>
      <header className={`site-header${scrolled ? " is-scrolled" : ""}`}>
        <div className="header-main page-width">
          <div className="header-note">
            <Crown size={15} />
            <span>Curated imitation jewellery</span>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="mobile-menu"
            aria-label="Open navigation"
            aria-expanded={open}
            aria-controls="mobile-nav"
            ref={menuButtonRef}
            onClick={() => setOpen(true)}
          >
            <Menu />
          </Button>
          <Link to="/" className="brand-logo" aria-label="The Gold Crown Home">
            <img
              src={logo}
              alt="The Gold Crown — Imitation Jewellery"
              className="brand-logo-img"
              width={162}
              height={180}
              fetchPriority="high"
            />
          </Link>
          <div className="header-actions">
            {/* Predictive live search trigger */}
            <Button
              variant="ghost"
              size="icon"
              aria-label="Search jewellery"
              onClick={() => setSearchOpen(true)}
            >
              <Search size={20} />
            </Button>

            {/* Wishlist */}
            <Button
              variant="ghost"
              size="icon"
              asChild
              className="header-wishlist"
              style={{ position: "relative" }}
            >
              <Link to="/wishlist" aria-label={`Wishlist, ${wishlistCount} items`}>
                <Heart size={20} />
                {wishlistCount > 0 && <span className="bag-count">{wishlistCount}</span>}
              </Link>
            </Button>

            {/* Customer Account / Dropdown */}
            {customer ? (
              <div
                ref={dropdownRef}
                className="header-account"
                style={{ position: "relative" }}
                onBlur={(e) => {
                  // Close when keyboard focus leaves the trigger + menu.
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setDropdownOpen(false);
                  }
                }}
              >
                <Button
                  variant="ghost"
                  size="sm"
                  ref={dropdownTriggerRef}
                  aria-expanded={dropdownOpen}
                  aria-controls="account-menu"
                  onClick={() => setDropdownOpen((prev) => !prev)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
                    padding: "6px 10px",
                    fontWeight: 500,
                  }}
                  aria-label={`Customer account: ${customer.firstName || customer.displayName}`}
                >
                  <User size={18} />
                  <span className="hidden md:inline text-xs">
                    {customer.firstName || customer.displayName || "Account"}
                  </span>
                  <ChevronDown size={14} />
                </Button>

                {dropdownOpen && (
                  <div className="customer-dropdown-menu" id="account-menu">
                    <div style={{ padding: "10px 16px", borderBottom: "1px solid var(--border)" }}>
                      <div
                        style={{
                          fontSize: "11px",
                          color: "var(--muted-foreground)",
                          textTransform: "uppercase",
                          letterSpacing: "0.5px",
                        }}
                      >
                        Signed in as
                      </div>
                      <div
                        style={{
                          fontSize: "13px",
                          fontWeight: 600,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          color: "var(--foreground)",
                          marginTop: "2px",
                        }}
                      >
                        {customer.email || customer.displayName}
                      </div>
                    </div>

                    <Link to="/account" search={{ tab: undefined }} onClick={() => setDropdownOpen(false)}>
                      <User size={15} /> My Account
                    </Link>

                    <Link
                      to="/account"
                      search={{ tab: "orders" }}
                      onClick={() => setDropdownOpen(false)}
                    >
                      <Package size={15} /> My Orders
                    </Link>

                    <Link
                      to="/account"
                      search={{ tab: "addresses" }}
                      onClick={() => setDropdownOpen(false)}
                    >
                      <MapPin size={15} /> My Addresses
                    </Link>

                    <div
                      style={{
                        borderTop: "1px solid var(--border)",
                        marginTop: "4px",
                        paddingTop: "4px",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setDropdownOpen(false);
                          logout();
                        }}
                        style={{ color: "var(--primary)" }}
                      >
                        <LogOut size={15} /> Logout
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <Button
                variant="ghost"
                size="icon"
                asChild
                className="header-account"
                style={{ position: "relative" }}
              >
                <Link to="/login" aria-label="Customer Account, Sign in">
                  <User size={20} />
                </Link>
              </Button>
            )}

            {/* Shopping Bag / Cart Drawer */}
            <Button
              variant="ghost"
              size="icon"
              style={{ position: "relative" }}
              aria-label={`Shopping bag, ${count} items`}
              onClick={openDrawer}
            >
              <ShoppingBag size={20} />
              {count > 0 && <span className="bag-count">{count}</span>}
            </Button>
          </div>
        </div>
        <nav className="desktop-nav" aria-label="Main navigation">
          <Nav />
        </nav>
      </header>

      {/* Predictive Search Modal */}
      <PredictiveSearchModal isOpen={searchOpen} onClose={() => setSearchOpen(false)} />

      {/* Mobile Drawer */}
      {open && (
        <div className="drawer-backdrop" onClick={() => setOpen(false)}>
          <aside
            id="mobile-nav"
            ref={drawerRef}
            className="nav-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Navigation"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="drawer-heading">
              <img
                src={logo}
                alt="The Gold Crown"
                width={41}
                height={46}
                style={{ height: "46px", width: "auto", objectFit: "contain" }}
              />
              <Button
                autoFocus
                variant="ghost"
                size="icon"
                aria-label="Close navigation"
                onClick={() => setOpen(false)}
              >
                <X />
              </Button>
            </div>
            <nav onClick={() => setOpen(false)}>
              <Nav />
              <div className="mobile-drawer-account-section">
                {customer ? (
                  <>
                    <div
                      style={{
                        padding: "8px 0",
                        borderBottom: "1px solid var(--border)",
                        marginBottom: "8px",
                      }}
                    >
                      <span style={{ fontSize: "11px", color: "var(--muted-foreground)" }}>
                        Signed in as:
                      </span>
                      <div style={{ fontWeight: 600, fontSize: "14px" }}>
                        {customer.firstName || customer.displayName || customer.email}
                      </div>
                    </div>
                    <Link to="/account" search={{ tab: undefined }}>
                      <User size={16} />
                      <span>My Account Overview</span>
                    </Link>
                    <Link
                      to="/account"
                      search={{ tab: "orders" }}
                      style={{ display: "flex", alignItems: "center", gap: "8px" }}
                    >
                      <Package size={16} />
                      <span>My Orders ({customer.orders?.length || 0})</span>
                    </Link>
                    <Link
                      to="/account"
                      search={{ tab: "addresses" }}
                      style={{ display: "flex", alignItems: "center", gap: "8px" }}
                    >
                      <MapPin size={16} />
                      <span>My Addresses ({customer.addresses?.length || 0})</span>
                    </Link>
                    <button
                      type="button"
                      onClick={logout}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "8px",
                        background: "none",
                        border: "none",
                        color: "var(--destructive)",
                        padding: "8px 0",
                        cursor: "pointer",
                        fontSize: "14px",
                      }}
                    >
                      <LogOut size={16} />
                      <span>Logout</span>
                    </button>
                  </>
                ) : (
                  <>
                    <Link to="/login">
                      <User size={16} />
                      <span>Sign In</span>
                    </Link>
                    <Link to="/register">
                      <Crown size={16} />
                      <span>Create Account</span>
                    </Link>
                  </>
                )}
                <Link to="/wishlist" style={{ marginTop: "8px" }}>
                  <Heart size={16} />
                  <span>My Wishlist ({wishlistCount})</span>
                </Link>
              </div>
            </nav>
            <p className="eyebrow mt-8">Where every look deserves a crown.</p>
          </aside>
        </div>
      )}
    </>
  );
}

export function Footer() {
  return (
    <footer className="site-footer">
      <div className="page-width footer-grid">
        <div>
          <img
            src={logo}
            alt="The Gold Crown"
            width={65}
            height={72}
            loading="lazy"
            style={{ height: "72px", width: "auto", marginBottom: "1rem", objectFit: "contain" }}
          />
          <p>Where Every Look Deserves a Crown.</p>
          <a href={brand.instagram} target="_blank" rel="noreferrer" className="social-link">
            <Instagram size={18} /> Follow our story <ArrowUpRight size={16} />
          </a>
        </div>
        <div>
          <h3>Explore</h3>
          <Link to="/shop">Shop All Jewellery</Link>
          {categories.map((c) => (
            <Link key={c.slug} to="/collections/$slug" params={{ slug: c.slug }}>
              {c.name}
            </Link>
          ))}
          <Link to="/wishlist">My Wishlist</Link>
        </div>
        <div>
          <h3>Customer Care</h3>
          <Link to="/account">My Account &amp; Orders</Link>
          <Link to="/contact">Contact Us</Link>
          <Link to="/faq">Frequently Asked Questions</Link>
          <Link to="/policies/shipping">Shipping Policy</Link>
          <Link to="/policies/returns">Returns &amp; Exchanges</Link>
          <Link to="/policies/privacy">Privacy Policy</Link>
          <Link to="/policies/terms">Terms of Service</Link>
        </div>
        <div>
          <h3>Visit The Gold Crown</h3>
          <p>{brand.address}</p>
          <Link to="/about">
            Our Story <ArrowUpRight size={14} />
          </Link>
        </div>
      </div>
      <div className="footer-bottom page-width">
        <span>© {new Date().getFullYear()} The Gold Crown. All rights reserved.</span>
        <span>
          {isShopifyConfigured
            ? "Secure checkout powered by Shopify"
            : "Demo storefront — Shopify integration pending"}
        </span>
      </div>
    </footer>
  );
}
