# Storefront roadmap

Status as of 2026-12-01: about **45 / 100**. Finding ids (for example `pdp-discovery-3`) refer to the verified audit of 166 findings.

## Done
- [x] Full code and Shopify API audit: 6 areas plus a completeness pass, with every finding independently verified.
- [x] **Responsive pass (phone, tablet, desktop).**
  - CSS: base element rules moved into `@layer base`; breakpoint scale documented; readable text sizes; 44px touch targets; 16px inputs so iOS doesn't zoom.
  - Touch: hover-only controls now visible; balanced phone header; sticky header that compacts with no layout shift.
  - Pages: tablet 3-column grid; full-screen search on phones; swipeable category rail and product gallery; sticky add-to-bag bar on phones; safe-area and `dvh` handling.
- [x] Visual bugs:
  - Primary link-buttons were unreadable (dark text on maroon).
  - Free-shipping meter was invisible.
  - 57 invalid `hsl(var())` colours.
  - Missing colour tokens.
  - Two broken category images; live collection images now preferred.
  - Prices lost their paise, and the formatter could throw on older Safari.
- [x] Accessibility: focus ring now ≥ 3:1 contrast; mobile menu has focus trap, Escape and scroll lock; account dropdown handles keyboard; semantic breadcrumb; active nav link.
- [x] SEO and infrastructure:
  - `pageHead` options: canonical link, absolute og:url/og:image (needs `VITE_SITE_URL`), noindex.
  - Route-level error and not-found pages.
  - Header logo cut from 335 KB to 19 KB.
  - `.env*` ignored in git.
  - ESLint no longer hangs on `.vercel`.
- [x] Phase A fixes:
  - Wishlist store is shared and reviewed (no more lost hearts or stale header count).
  - Shopify client no longer retries cart/customer mutations after a network failure (no duplicate cart lines).
  - Cart warnings surfaced.
  - Per-variant sale price.
  - PDP preselects the first in-stock variant and shows a real error state instead of "not found".
  - Server auth hardening.
  - Tests no longer need a real `.env`.
- [x] Contact page: Instagram DM channel instead of an empty "Email us" block.
- [x] Tests: 274 passing (was 82).

## Remaining

### Finish Phase A (bug fixes)
- [ ] Review the already-applied fixes for **catalogue/search** and **cart**. Their agents were stopped mid-task. The code typechecks and tests pass, but it has not been independently reviewed.
  - Catalogue/search items: Rings page listing earrings (`catalog-api-3`), search query lost (`pdp-discovery-15`), URL state, real collection queries (`catalog-api-4`), search combobox a11y.
  - Cart items: toasts and errors for failed cart actions, mutation queue, empty-bag flash, logout clearing buyer identity, line prices from Shopify, drawer focus management.
- [ ] Review the **api**, **pdp** and **server** fix groups (implemented, not yet reviewed).
- [ ] Items the agents skipped: `catalog-api-2` (part 1), `catalog-api-12`, `cart-checkout-16` tests, rest of `pdp-discovery-9` and `pdp-discovery-20`, PDP route metadata.

### Email + password login (owner decision: keep it; no "Continue with Shopify")
- [ ] Profile and default-address edits are silently dropped (`auth-security-6`).
- [ ] Account page flashes the sign-in form while loading (`auth-security-9`).
- [ ] Customers logged out on a transient error (`critic-5`); customer token never renewed (`critic-6`).
- [ ] Legacy account-activation email links return 404 (`auth-security-12`).
- [ ] Account modals need proper dialog semantics, without `alert()` or `confirm()` (`auth-security-17`).
- [ ] My Orders / My Addresses links cause a full page reload; use `?tab` (`shell-layout-a11y-22`).
- [ ] The account page wrongly says "Shopify Customer Account OAuth (PKCE)".
- [ ] Add `noindex` to login, register, reset-password, account, wishlist, cart and search.

### Newsletter (owner decision needed)
- [ ] It still shows "You're in!" without subscribing anyone. Either create a Shopify Dev Dashboard app with `write_customers` for a real signup, or replace it with "coming soon" or an Instagram button.

### Other verified issues
- [ ] Shopify links on the headless domain return 404, and the redirect has no loop guard (`critic-1`).
- [ ] A compare-at price of 0 renders a literal "0" (`critic-4`).
- [ ] No `@inContext` country/language (`critic-7`).
- [ ] Shopify URL redirects for renamed products are ignored (`critic-8`).
- [ ] Cart discount field a11y (`critic-10`).
- [ ] No tests for the `server.ts` router (`critic-11`).
- [ ] X-Frame-Options may block the Lovable preview (`critic-12`).

### Phase B: navigation and layout
- [ ] Shop filter bar (categories, in stock, price) that wraps on phones and keeps its state in the URL.
- [ ] Catalogue uses the shared `ProductGridSkeleton`.

### Phase C: PDP and cart
- [ ] Server-render PDP and collection pages via route loaders, with Product JSON-LD and og:image (`pdp-discovery-12`, `catalog-api-10`).

### Phase D: polish, speed and tests
- [ ] Shopify CDN image sizes and srcset (`catalog-api-7`, `pdp-discovery-21`).
- [ ] Stop downloading the whole catalogue on every view (`catalog-api-6`).
- [ ] Shopify analytics (`critic-2`).
- [ ] Delete dead CSS and unused UI components and dependencies.
- [ ] Load policies from Shopify.
- [ ] Sitemap.
- [ ] Fix pre-existing prettier formatting in files not touched yet.

### Final verification
- [ ] Responsive harness on every route at 360, 390, 768, 1024 and 1440 widths; full typecheck, tests and lint; review of the whole diff.
