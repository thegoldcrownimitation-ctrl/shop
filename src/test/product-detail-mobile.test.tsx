import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import type { Product, ProductVariant } from "@/data/store";

// ── Module mocks (stable references: the component's effects depend on them) ──
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, ...rest }: { children: ReactNode; to: string; [k: string]: unknown }) => {
    const { params: _params, ...anchorProps } = rest;
    return (
      <a href={to} {...(anchorProps as Record<string, string>)}>
        {children}
      </a>
    );
  },
}));
vi.mock("@/lib/shopify", () => ({ isShopifyConfigured: true }));

const addItem = vi.fn().mockResolvedValue(undefined);
const cart = { addItem, loading: false };
vi.mock("@/components/storefront/cart-context", () => ({ useCart: () => cart }));

const wishlist = { toggle: vi.fn(), isWishlisted: () => false };
vi.mock("@/hooks/use-wishlist", () => ({ useWishlist: () => wishlist }));

const recent = { recentIds: [] as string[], track: vi.fn() };
vi.mock("@/hooks/use-recently-viewed", () => ({ useRecentlyViewed: () => recent }));

const getProduct = vi.fn();
const peekProduct = vi.fn((_slug: string): Product | null => null);
const getProductRecommendations = vi.fn((_id: string) => Promise.resolve([] as Product[]));
vi.mock("@/services/commerce", () => ({
  commerce: {
    getProduct: (slug: string) => getProduct(slug),
    peekProduct: (slug: string) => peekProduct(slug),
    getProductRecommendations: (id: string) => getProductRecommendations(id),
    listProducts: () => Promise.resolve([]),
  },
}));

import { ProductDetail } from "@/components/storefront/product-detail";

// ── Fixtures ─────────────────────────────────────────────────────────────────
function variant(overrides: Partial<ProductVariant>): ProductVariant {
  return {
    id: "gid://shopify/ProductVariant/1",
    title: "Default Title",
    availableForSale: true,
    quantityAvailable: null,
    selectedOptions: [{ name: "Title", value: "Default Title" }],
    price: 499,
    compareAtPrice: null,
    image: null,
    ...overrides,
  };
}

function product(opts: {
  images?: string[];
  variants?: ProductVariant[];
  options?: { name: string; values: string[] }[];
  description?: string;
  descriptionHtml?: string;
  compareAtPrice?: number | null;
}): Product {
  const images = opts.images ?? ["https://cdn.example/a.jpg"];
  const variants = opts.variants ?? [variant({})];
  return {
    id: "p1",
    shopifyId: "gid://shopify/Product/1",
    slug: "gold-ring",
    name: "Gold Ring",
    category: "ring",
    price: 499,
    image: images[0]!,
    date: "2026-01-01",
    variants: variants.map((v) => v.title),
    festive: false,
    availableForSale: true,
    detail: {
      shopifyId: "gid://shopify/Product/1",
      description: opts.description ?? "",
      descriptionHtml: opts.descriptionHtml ?? "",
      availableForSale: true,
      images,
      variants,
      options: opts.options ?? [{ name: "Title", values: ["Default Title"] }],
      currencyCode: "INR",
      compareAtPrice: opts.compareAtPrice ?? null,
      maxPrice: 499,
    },
  };
}

async function renderPdp(p: Product) {
  getProduct.mockResolvedValue(p);
  render(<ProductDetail slug={p.slug} />);
  await screen.findByRole("heading", { level: 1, name: p.name });
}

beforeEach(() => {
  getProduct.mockReset();
  peekProduct.mockReset().mockReturnValue(null);
  getProductRecommendations.mockReset().mockResolvedValue([]);
  addItem.mockClear();
});

/** Bangle sizes in two finishes; `soldOut` lists variant ids that cannot be bought. */
function bangle(soldOut: string[] = [], combos = ["Gold/2.4", "Gold/2.6", "Silver/2.4"]) {
  const variants = combos.map((combo, i) => {
    const [finish, size] = combo.split("/") as [string, string];
    return variant({
      id: `v-${combo}`,
      title: combo.replace("/", " / "),
      price: 1000 + i,
      availableForSale: !soldOut.includes(combo),
      selectedOptions: [
        { name: "Finish", value: finish },
        { name: "Size", value: size },
      ],
    });
  });
  return product({
    options: [
      { name: "Finish", values: [...new Set(combos.map((c) => c.split("/")[0]!))] },
      { name: "Size", values: [...new Set(combos.map((c) => c.split("/")[1]!))] },
    ],
    variants,
  });
}

describe("ProductDetail — variants, inventory and touch gallery", () => {
  it("does not render a picker for Shopify's placeholder 'Default Title' option", async () => {
    await renderPdp(product({}));
    expect(screen.queryByRole("button", { name: /Default Title/ })).not.toBeInTheDocument();
  });

  it("renders real options as selectable pills", async () => {
    await renderPdp(
      product({
        options: [{ name: "Size", values: ["S", "M"] }],
        variants: [
          variant({ id: "v-s", title: "S", selectedOptions: [{ name: "Size", value: "S" }] }),
          variant({ id: "v-m", title: "M", selectedOptions: [{ name: "Size", value: "M" }] }),
        ],
      }),
    );
    expect(screen.getByRole("button", { name: "Size: S" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Size: M" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("caps the quantity stepper at the variant's tracked inventory", async () => {
    await renderPdp(product({ variants: [variant({ quantityAvailable: 2 })] }));
    const increase = screen.getByRole("button", { name: "Increase quantity" });
    fireEvent.click(increase);
    expect(increase).toBeDisabled();
    fireEvent.click(increase);
    expect(screen.getByRole("button", { name: "Decrease quantity" })).toBeEnabled();
  });

  it("does not cap quantity when inventory is untracked or oversell is allowed", async () => {
    await renderPdp(product({ variants: [variant({ quantityAvailable: 0 })] }));
    const increase = screen.getByRole("button", { name: "Increase quantity" });
    for (let i = 0; i < 5; i++) fireEvent.click(increase);
    expect(increase).toBeEnabled();
  });

  it("changes photo on a horizontal swipe but not on a vertical drag", async () => {
    await renderPdp(product({ images: ["a.jpg", "b.jpg", "c.jpg"] }));
    const gallery = document.querySelector(".detail-image") as HTMLElement;
    expect(screen.getByText("1 / 3")).toBeInTheDocument();

    fireEvent.touchStart(gallery, { touches: [{ clientX: 300, clientY: 200 }] });
    fireEvent.touchEnd(gallery, { changedTouches: [{ clientX: 120, clientY: 210 }] });
    expect(screen.getByText("2 / 3")).toBeInTheDocument();

    fireEvent.touchStart(gallery, { touches: [{ clientX: 120, clientY: 200 }] });
    fireEvent.touchEnd(gallery, { changedTouches: [{ clientX: 300, clientY: 205 }] });
    expect(screen.getByText("1 / 3")).toBeInTheDocument();

    // Mostly-vertical drag = page scroll, photo must not change.
    fireEvent.touchStart(gallery, { touches: [{ clientX: 200, clientY: 100 }] });
    fireEvent.touchEnd(gallery, { changedTouches: [{ clientX: 150, clientY: 400 }] });
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
  });

  it("shows the selected variant's own photo", async () => {
    await renderPdp(
      product({
        images: ["gold.jpg", "silver.jpg"],
        options: [{ name: "Finish", values: ["Gold", "Silver"] }],
        variants: [
          variant({
            id: "v-g",
            title: "Gold",
            image: "gold.jpg",
            selectedOptions: [{ name: "Finish", value: "Gold" }],
          }),
          variant({
            id: "v-s",
            title: "Silver",
            image: "silver.jpg",
            selectedOptions: [{ name: "Finish", value: "Silver" }],
          }),
        ],
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Finish: Silver" }));
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
  });

  it("renders a sticky add-to-bag bar that is inert until revealed", async () => {
    await renderPdp(product({}));
    const bar = document.querySelector(".pdp-sticky-bar");
    expect(bar).not.toBeNull();
    expect(bar).not.toHaveClass("is-visible");
    expect(bar).toHaveAttribute("inert");
    expect(document.body).toHaveClass("has-pdp-bar");
  });
});

describe("ProductDetail — variant preselection and pricing", () => {
  it("preselects the first variant that is in stock instead of a sold-out first variant", async () => {
    await renderPdp(bangle(["Gold/2.4"]));
    expect(screen.getByRole("button", { name: "Size: 2.6" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.queryByText("Currently out of stock")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Add to Bag/ })[0]).toBeEnabled();
  });

  it("falls back to the first variant when every variant is sold out", async () => {
    await renderPdp(bangle(["Gold/2.4", "Gold/2.6", "Silver/2.4"]));
    expect(screen.getByRole("button", { name: /Size: 2\.4/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByText("Currently out of stock")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Out of Stock/ })[0]).toBeDisabled();
  });

  it("takes the sale price only from the selected variant", async () => {
    await renderPdp(
      product({
        compareAtPrice: 2000, // product-level min compare-at, owned by variant A
        options: [{ name: "Style", values: ["A", "B"] }],
        variants: [
          variant({
            id: "v-a",
            title: "A",
            price: 1500,
            compareAtPrice: 2000,
            selectedOptions: [{ name: "Style", value: "A" }],
          }),
          variant({
            id: "v-b",
            title: "B",
            price: 1800,
            compareAtPrice: null,
            selectedOptions: [{ name: "Style", value: "B" }],
          }),
        ],
      }),
    );
    expect(screen.getByText("SALE")).toBeInTheDocument();
    expect(document.querySelector(".detail-compare-price")).toHaveTextContent("2,000");

    fireEvent.click(screen.getByRole("button", { name: "Style: B" }));
    expect(screen.queryByText("SALE")).not.toBeInTheDocument();
    expect(document.querySelector(".detail-compare-price")).toBeNull();
  });

  it("keeps a value that only exists in another combination selectable", async () => {
    await renderPdp(bangle());
    fireEvent.click(screen.getByRole("button", { name: "Size: 2.6" }));
    expect(screen.getByRole("button", { name: "Size: 2.6" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Silver/2.6 doesn't exist, but Silver/2.4 is in stock: not struck out, and selectable.
    const silver = screen.getByRole("button", { name: "Finish: Silver" });
    expect(silver).not.toHaveClass("unavailable");
    fireEvent.click(silver);
    expect(screen.getByRole("button", { name: "Finish: Silver" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Size: 2.4" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getAllByRole("button", { name: /Add to Bag/ })[0]).toBeEnabled();
  });

  it("never swaps a chosen size for another one to find stock", async () => {
    await renderPdp(bangle(["Silver/2.6"], ["Gold/2.4", "Gold/2.6", "Silver/2.4", "Silver/2.6"]));
    fireEvent.click(screen.getByRole("button", { name: "Size: 2.6" }));
    fireEvent.click(screen.getByRole("button", { name: "Finish: Silver" }));
    expect(screen.getByRole("button", { name: "Size: 2.6 (unavailable)" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByText("Currently out of stock")).toBeInTheDocument();
  });

  it("names each option group after its label", async () => {
    await renderPdp(bangle());
    expect(screen.getByRole("group", { name: /Finish/ })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: /Size/ })).toBeInTheDocument();
  });

  it("shows a low-stock cue when tracked inventory is low", async () => {
    await renderPdp(product({ variants: [variant({ quantityAvailable: 2 })] }));
    expect(screen.getByText("Only 2 left")).toBeInTheDocument();
  });

  it("does not show a low-stock cue for untracked or plentiful stock", async () => {
    await renderPdp(product({ variants: [variant({ quantityAvailable: 40 })] }));
    expect(screen.queryByText(/left$/)).not.toBeInTheDocument();
  });
});

describe("ProductDetail — loading, errors and retry", () => {
  it("shows a retry state (not 'not found') when the store can't be reached", async () => {
    const p = product({});
    getProduct.mockRejectedValueOnce(new Error("Shopify API error: 503")).mockResolvedValue(p);
    render(<ProductDetail slug={p.slug} />);

    expect(
      await screen.findByRole("heading", { name: "We couldn't load this piece" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Piece not found")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { level: 1, name: p.name })).toBeInTheDocument();
    expect(getProduct).toHaveBeenCalledTimes(2);
  });

  it("shows 'Piece not found' without a retry when the product doesn't exist", async () => {
    getProduct.mockResolvedValue(null);
    render(<ProductDetail slug="missing" />);
    expect(await screen.findByRole("heading", { name: "Piece not found" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("keeps the product on screen when recommendations fail", async () => {
    getProductRecommendations.mockRejectedValue(new Error("offline"));
    await renderPdp(product({}));
    await waitFor(() => expect(getProductRecommendations).toHaveBeenCalled());
    expect(screen.getByRole("heading", { level: 1, name: "Gold Ring" })).toBeInTheDocument();
    expect(screen.queryByText("We couldn't load this piece")).not.toBeInTheDocument();
  });

  it("renders a product the session already loaded without a spinner", () => {
    const p = product({});
    peekProduct.mockReturnValue(p);
    getProduct.mockResolvedValue(p);
    render(<ProductDetail slug={p.slug} />);
    expect(screen.getByRole("heading", { level: 1, name: p.name })).toBeInTheDocument();
    expect(screen.queryByText("Loading product…")).not.toBeInTheDocument();
  });

  it("refuses to add a product without Shopify variant data instead of faking success", async () => {
    const { detail: _detail, ...p } = product({});
    await renderPdp(p);
    fireEvent.click(screen.getAllByRole("button", { name: /Add to Bag/ })[0]!);
    expect(addItem).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/can't be added/);
    expect(screen.queryByText(/Added to your bag/)).not.toBeInTheDocument();
  });
});

describe("ProductDetail — zoom dialog", () => {
  it("moves focus in, locks scroll, closes on Escape and returns focus", async () => {
    await renderPdp(product({}));
    const trigger = screen.getByRole("button", { name: "Zoom image" });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole("dialog", { name: "Zoomed product image" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const close = screen.getByRole("button", { name: "Close zoom" });
    expect(close).toHaveAttribute("type", "button");
    expect(close).toHaveFocus();
    expect(document.body.style.overflow).toBe("hidden");

    fireEvent.keyDown(document, { key: "Tab" });
    expect(close).toHaveFocus();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe("");
    expect(trigger).toHaveFocus();
  });

  it("returns focus to the zoom button when opened by tapping the photo", async () => {
    await renderPdp(product({}));
    fireEvent.click(document.querySelector(".detail-image img")!);
    fireEvent.click(screen.getByRole("button", { name: "Close zoom" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Zoom image" })).toHaveFocus();
  });
});

describe("ProductDetail — description", () => {
  it("renders the merchant's formatted description without unsafe markup", async () => {
    await renderPdp(
      product({
        description: "Material: Brass Plating: 1-gram gold",
        descriptionHtml:
          "<h1>Details</h1><ul><li>Material: <strong>Brass</strong></li><li>Plating: 1-gram gold</li></ul>" +
          '<p style="color:red" onclick="alert(1)">Care <a href="javascript:alert(1)">tips</a> and ' +
          '<a href="https://example.com/size-guide">size guide</a></p>' +
          '<script>window.__pwned = true</script><img src="x" onerror="alert(1)">' +
          '<img src="https://cdn.shopify.com/chart.png" alt="Size chart">',
      }),
    );
    const box = document.querySelector(".product-description")!;
    expect(box.querySelectorAll("li")).toHaveLength(2);
    expect(box.querySelector("strong")).toHaveTextContent("Brass");
    expect(box.querySelector("h1")).toBeNull();
    expect(box.querySelector("h2")).toHaveTextContent("Details");
    expect(box.querySelector("script")).toBeNull();
    expect(box.innerHTML).not.toMatch(/onclick|onerror|javascript:|style=/i);
    expect(box).toHaveTextContent("Care tips and size guide");
    const link = box.querySelector("a")!;
    expect(link).toHaveAttribute("href", "https://example.com/size-guide");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    const images = box.querySelectorAll("img");
    expect(images).toHaveLength(1);
    expect(images[0]).toHaveAttribute("alt", "Size chart");
    expect((window as unknown as { __pwned?: boolean }).__pwned).toBeUndefined();
  });

  it("falls back to the plain-text description when there is no usable HTML", async () => {
    await renderPdp(
      product({ description: "Handcrafted kundan set.", descriptionHtml: "<script></script>" }),
    );
    const box = document.querySelector(".product-description")!;
    expect(box.querySelector("p")).toHaveTextContent("Handcrafted kundan set.");
  });
});
