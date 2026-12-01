import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import type { Product } from "@/data/store";

// ── Module mocks (never touch the network or a real router) ─────────────────
const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    params,
    search: _search,
    ...rest
  }: {
    children: ReactNode;
    to: string;
    params?: { slug?: string };
    search?: unknown;
    [k: string]: unknown;
  }) => (
    <a href={params?.slug ? to.replace("$slug", params.slug) : to} {...rest}>
      {children}
    </a>
  ),
  useNavigate: () => navigate,
}));

const wishlist = { toggle: vi.fn(), isWishlisted: () => false };
vi.mock("@/hooks/use-wishlist", () => ({ useWishlist: () => wishlist }));

const listProducts = vi.fn<() => Promise<Product[]>>();
const getCollectionProducts =
  vi.fn<
    (handle: string) => Promise<{ products: Product[]; title: string; description: string } | null>
  >();
const searchProducts = vi.fn<(query: string) => Promise<Product[]>>();
vi.mock("@/services/commerce", () => ({
  commerce: {
    listProducts: () => listProducts(),
    getCollectionProducts: (handle: string) => getCollectionProducts(handle),
    searchProducts: (query: string) => searchProducts(query),
  },
}));

import {
  Catalogue,
  validateCatalogueSearch,
  type CatalogueSearch,
} from "@/components/storefront/catalogue";
import { PredictiveSearchModal } from "@/components/storefront/predictive-search";
import { ProductCard } from "@/components/storefront/product-card";

// ── Fixtures ─────────────────────────────────────────────────────────────────
let seq = 0;
function product(overrides: Partial<Product> & { maxPrice?: number } = {}): Product {
  seq += 1;
  const { maxPrice, ...rest } = overrides;
  const price = rest.price ?? 500;
  return {
    id: `p${seq}`,
    slug: `piece-${seq}`,
    name: `Piece ${seq}`,
    category: "jewellery",
    collections: [],
    price,
    image: `https://cdn.example/${seq}.jpg`,
    date: "2026-01-01",
    variants: ["Default Title"],
    festive: false,
    availableForSale: true,
    detail: {
      shopifyId: `gid://shopify/Product/${seq}`,
      description: "",
      descriptionHtml: "",
      availableForSale: rest.availableForSale ?? true,
      images: [],
      variants: [],
      options: [],
      currencyCode: "INR",
      compareAtPrice: null,
      maxPrice: maxPrice ?? price,
    },
    ...rest,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderWithClient(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

/** Stands in for a route: holds the URL search state Catalogue reads and writes. */
function CatalogueRoute({
  collection,
  searchPage,
  initial = {},
  onUrlChange,
}: {
  collection?: string;
  searchPage?: boolean;
  initial?: CatalogueSearch;
  onUrlChange?: (next: CatalogueSearch) => void;
}) {
  const [search, setSearch] = useState<CatalogueSearch>(initial);
  return (
    <Catalogue
      {...(collection ? { collection } : {})}
      {...(searchPage ? { searchPage } : {})}
      search={search}
      onSearchChange={(next) => {
        onUrlChange?.(next);
        setSearch(next);
      }}
    />
  );
}

const productNames = () =>
  screen.queryAllByRole("heading", { level: 3 }).map((h) => h.textContent ?? "");

beforeEach(() => {
  seq = 0;
  navigate.mockReset();
  listProducts.mockReset();
  getCollectionProducts.mockReset();
  searchProducts.mockReset();
});

// ─── URL search validation ───────────────────────────────────────────────────
describe("validateCatalogueSearch", () => {
  it("keeps valid sort, filters, depth and query", () => {
    expect(
      validateCatalogueSearch({
        q: "  kundan  ",
        category: "Necklaces",
        sort: "price-low",
        page: "3",
        price: "under-500",
        inStock: "true",
      }),
    ).toEqual({
      q: "kundan",
      category: "necklaces",
      sort: "price-low",
      page: 3,
      price: "under-500",
      inStock: true,
    });
  });

  it("drops malformed values instead of throwing", () => {
    expect(
      validateCatalogueSearch({
        q: "   ",
        category: "unknown",
        sort: "cheapest",
        page: -2,
        price: "free",
        inStock: 1,
      }),
    ).toEqual({});
    expect(validateCatalogueSearch({ page: 1.5 })).toEqual({});
  });

  it("accepts numeric queries the router parsed as JSON and caps the depth", () => {
    expect(validateCatalogueSearch({ q: 925, page: 999, inStock: true })).toEqual({
      q: "925",
      page: 50,
      inStock: true,
    });
  });
});

// ─── Collection pages ────────────────────────────────────────────────────────
describe("Collection pages", () => {
  it("lists the Shopify collection, so Rings never shows earrings", async () => {
    const ring = product({ name: "Gold Band Ring", category: "ring" });
    const earring = product({ name: "Kundan Jhumka Earrings", category: "earrings" });
    listProducts.mockResolvedValue([ring, earring]);
    getCollectionProducts.mockResolvedValue({ products: [ring], title: "Rings", description: "" });

    renderWithClient(<CatalogueRoute collection="ring" />);

    expect(await screen.findByText("Gold Band Ring")).toBeInTheDocument();
    expect(getCollectionProducts).toHaveBeenCalledWith("ring");
    expect(listProducts).not.toHaveBeenCalled();
    expect(screen.queryByText("Kundan Jhumka Earrings")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Rings");
    expect(screen.getByRole("status")).toHaveTextContent("(1 piece)");
  });

  it("titles the page from the slug first, then the collection's own title and description", async () => {
    const pending = deferred<{ products: Product[]; title: string; description: string }>();
    getCollectionProducts.mockReturnValue(pending.promise);

    renderWithClient(<CatalogueRoute collection="festive-edit" />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Festive Edit");
    // The skeleton sits in the real grid so the layout does not jump.
    expect(screen.getByLabelText("Loading products")).toHaveClass("product-grid");

    pending.resolve({
      products: [product()],
      title: "The Festive Edit",
      description: "Statement pieces for the season.",
    });
    expect(await screen.findByText("Statement pieces for the season.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("The Festive Edit");
  });

  it("says the collection was not found when Shopify has no such handle", async () => {
    getCollectionProducts.mockResolvedValue(null);
    renderWithClient(<CatalogueRoute collection="no-such-thing" />);
    expect(await screen.findByText("Collection not found")).toBeInTheDocument();
    expect(screen.queryByText("Curating This Collection")).not.toBeInTheDocument();
  });

  it("offers a retry when the collection cannot be loaded", async () => {
    getCollectionProducts.mockRejectedValueOnce(new Error("network down"));
    renderWithClient(<CatalogueRoute collection="necklaces" />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the catalogue");

    getCollectionProducts.mockResolvedValue({
      products: [product({ name: "Temple Necklace" })],
      title: "Necklaces",
      description: "",
    });
    fireEvent.click(within(alert).getByRole("button", { name: "Try Again" }));
    expect(await screen.findByText("Temple Necklace")).toBeInTheDocument();
    expect(getCollectionProducts).toHaveBeenCalledTimes(2);
  });
});

// ─── /shop: sort, filters and depth in the URL ───────────────────────────────
describe("Shop: URL-driven sort, filters and Load More depth", () => {
  it("restores sort and Load More depth from the URL (Back from a product page)", async () => {
    const items = Array.from({ length: 30 }, (_, i) => product({ price: 1000 - i * 10 }));
    listProducts.mockResolvedValue(items);

    renderWithClient(<CatalogueRoute initial={{ sort: "price-low", page: 2 }} />);

    await screen.findByText("Piece 30");
    expect(productNames()).toHaveLength(24);
    expect(productNames()[0]).toBe("Piece 30"); // cheapest first
    expect(screen.getByRole("combobox", { name: "Sort products" })).toHaveValue("price-low");
    expect(screen.getByText("Showing 24 of 30")).toBeInTheDocument();
  });

  it("writes Load More, sort and filters to the URL and starts again at page 1 on change", async () => {
    listProducts.mockResolvedValue(Array.from({ length: 30 }, () => product()));
    const onUrlChange = vi.fn();
    renderWithClient(<CatalogueRoute onUrlChange={onUrlChange} />);

    await screen.findByText("Piece 1");
    expect(productNames()).toHaveLength(12);

    fireEvent.click(screen.getByRole("button", { name: "Load More Pieces" }));
    expect(onUrlChange).toHaveBeenLastCalledWith({ page: 2 });
    expect(productNames()).toHaveLength(24);

    fireEvent.change(screen.getByRole("combobox", { name: "Sort products" }), {
      target: { value: "price-high" },
    });
    expect(onUrlChange).toHaveBeenLastCalledWith({ sort: "price-high" });

    fireEvent.change(screen.getByRole("combobox", { name: "Filter by price" }), {
      target: { value: "under-500" },
    });
    expect(onUrlChange).toHaveBeenLastCalledWith({ sort: "price-high", price: "under-500" });

    fireEvent.click(screen.getByRole("checkbox", { name: "In stock only" }));
    expect(onUrlChange).toHaveBeenLastCalledWith({
      sort: "price-high",
      price: "under-500",
      inStock: true,
    });

    // The default order is never written to the URL.
    fireEvent.change(screen.getByRole("combobox", { name: "Sort products" }), {
      target: { value: "newest" },
    });
    expect(onUrlChange).toHaveBeenLastCalledWith({ price: "under-500", inStock: true });
  });

  it("filters by price band and availability, and Reset filters clears them", async () => {
    listProducts.mockResolvedValue([
      product({ name: "Studs", price: 300 }),
      product({ name: "Choker", price: 800, availableForSale: false }),
      product({ name: "Bridal Set", price: 1500 }),
    ]);
    renderWithClient(<CatalogueRoute initial={{ price: "500-1000" }} />);

    await screen.findByText("Choker");
    expect(productNames()).toEqual(["Choker"]);

    fireEvent.click(screen.getByRole("checkbox", { name: "In stock only" }));
    expect(productNames()).toEqual([]);
    expect(screen.getByText("No pieces match these filters")).toBeInTheDocument();
    expect(screen.queryByText("Curating This Collection")).not.toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("button", { name: "Reset filters" })[0]!);
    expect(productNames()).toHaveLength(3);
  });

  it("filters by category pill on /shop and keeps the selection in the URL", async () => {
    listProducts.mockResolvedValue([
      product({ name: "Kundan Necklace", category: "necklaces", collections: ["necklaces"] }),
      product({ name: "Pearl Jhumkas", category: "earrings", collections: ["earrings"] }),
    ]);
    const onUrlChange = vi.fn();
    renderWithClient(<CatalogueRoute onUrlChange={onUrlChange} />);

    await screen.findByText("Kundan Necklace");
    const categoryBar = screen.getByRole("group", { name: "Filter by category" });
    fireEvent.click(within(categoryBar).getByRole("button", { name: "Earrings" }));

    expect(onUrlChange).toHaveBeenLastCalledWith({ category: "earrings" });
    expect(productNames()).toEqual(["Pearl Jhumkas"]);
    expect(within(categoryBar).getByRole("button", { name: "Earrings" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("shows an error with retry (not an empty catalogue) when products fail to load", async () => {
    listProducts.mockRejectedValueOnce(new Error("Shopify 503"));
    renderWithClient(<CatalogueRoute />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the catalogue");
    expect(screen.queryByText("Curating This Collection")).not.toBeInTheDocument();
  });
});

// ─── /search ─────────────────────────────────────────────────────────────────
describe("Search page", () => {
  it("reads ?q= and uses the same search engine as the header", async () => {
    searchProducts.mockResolvedValue([
      product({ name: "Meenakari Jhumka", date: "2025-01-01" }),
      product({ name: "Meenakari Bangle", date: "2026-06-01" }),
    ]);
    renderWithClient(<CatalogueRoute searchPage initial={{ q: "meenakari" }} />);

    expect(screen.getByRole("searchbox", { name: "Search jewellery" })).toHaveValue("meenakari");
    await screen.findByText("Meenakari Jhumka");
    expect(searchProducts).toHaveBeenCalledWith("meenakari");
    expect(listProducts).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Results for “meenakari”");
    // Default order is Shopify's relevance ranking, not newest-first.
    expect(productNames()).toEqual(["Meenakari Jhumka", "Meenakari Bangle"]);
    expect(screen.getByRole("combobox", { name: "Sort products" })).toHaveValue("relevance");
  });

  it("has a real no-results state instead of 'Curating This Collection'", async () => {
    searchProducts.mockResolvedValue([]);
    renderWithClient(<CatalogueRoute searchPage initial={{ q: "zzzz" }} />);

    expect(await screen.findByText("No results for “zzzz”")).toBeInTheDocument();
    expect(screen.queryByText("Curating This Collection")).not.toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Browse collections" })).toBeInTheDocument();
  });

  it("shows an error with retry, not 'no results', when search fails", async () => {
    searchProducts.mockRejectedValueOnce(new Error("timeout"));
    renderWithClient(<CatalogueRoute searchPage initial={{ q: "kundan" }} />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Search is unavailable right now");
    expect(screen.queryByText(/No results/)).not.toBeInTheDocument();

    searchProducts.mockResolvedValue([product({ name: "Kundan Choker" })]);
    fireEvent.click(within(alert).getByRole("button", { name: "Try Again" }));
    expect(await screen.findByText("Kundan Choker")).toBeInTheDocument();
  });

  it("asks what to search for when there is no query, without a request", () => {
    renderWithClient(<CatalogueRoute searchPage />);
    expect(screen.getByText("What are you looking for?")).toBeInTheDocument();
    expect(searchProducts).not.toHaveBeenCalled();
    expect(screen.queryByRole("combobox", { name: "Sort products" })).not.toBeInTheDocument();
  });

  it("writes what the shopper types to ?q= after a pause, and the clear button is named", async () => {
    searchProducts.mockResolvedValue([product({ name: "Silver Jhumka" })]);
    const onUrlChange = vi.fn();
    renderWithClient(<CatalogueRoute searchPage onUrlChange={onUrlChange} />);

    fireEvent.change(screen.getByRole("searchbox", { name: "Search jewellery" }), {
      target: { value: "jhumka " },
    });
    await waitFor(() => expect(onUrlChange).toHaveBeenLastCalledWith({ q: "jhumka" }));
    expect(await screen.findByText("Silver Jhumka")).toBeInTheDocument();
    expect(searchProducts).toHaveBeenCalledWith("jhumka");

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(onUrlChange).toHaveBeenLastCalledWith({});
    expect(screen.getByText("What are you looking for?")).toBeInTheDocument();
  });
});

// ─── Header predictive search ────────────────────────────────────────────────
function SearchHarness({ onClose = () => {} }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open search
      </button>
      <PredictiveSearchModal
        isOpen={open}
        onClose={() => {
          onClose();
          setOpen(false);
        }}
      />
    </>
  );
}

function openSearch(onClose?: () => void) {
  renderWithClient(<SearchHarness {...(onClose ? { onClose } : {})} />);
  const trigger = screen.getByRole("button", { name: "Open search" });
  trigger.focus();
  fireEvent.click(trigger);
  return { trigger, input: screen.getByRole("combobox", { name: "Search jewellery" }) };
}

function type(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
}

describe("Header predictive search", () => {
  it("is a named modal dialog with a labelled combobox and the existing close labels", () => {
    const { input } = openSearch();
    expect(screen.getByRole("dialog", { name: "Search jewellery" })).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-autocomplete", "list");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveAttribute("enterkeyhint", "search");
    expect(input).toHaveAttribute("autocomplete", "off");
    const close = screen.getByRole("button", { name: "Close search" });
    expect(close.querySelector(".close-label-touch")).toHaveTextContent("Close");
    expect(close.querySelector(".close-label-keyboard")).toHaveTextContent("Esc");
  });

  it("Enter opens /search with the query instead of dropping it", () => {
    const onClose = vi.fn();
    const { input } = openSearch(onClose);
    type(input, "  kundan ");
    fireEvent.submit(input.closest("form")!);
    expect(onClose).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith({ to: "/search", search: { q: "kundan" } });
  });

  it("shows top matches without over-claiming a count, and 'View all results' keeps the query", async () => {
    searchProducts.mockResolvedValue(Array.from({ length: 10 }, () => product()));
    const { input } = openSearch();
    type(input, "necklace");

    await screen.findByRole("listbox");
    expect(screen.getAllByRole("option")).toHaveLength(6);
    expect(screen.queryByText(/10 results/)).not.toBeInTheDocument();
    expect(screen.getByText("Top matches for “necklace”")).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(input).toHaveAttribute("aria-controls", screen.getByRole("listbox").id);
    expect(screen.getByRole("status")).toHaveTextContent("6 top matches for necklace");

    fireEvent.click(screen.getByRole("button", { name: /View all results/ }));
    expect(navigate).toHaveBeenCalledWith({ to: "/search", search: { q: "necklace" } });
  });

  it("moves through suggestions with the arrow keys and Enter opens the highlighted piece", async () => {
    searchProducts.mockResolvedValue([product(), product(), product()]);
    const { input } = openSearch();
    type(input, "ring");
    await screen.findByRole("listbox");
    const options = screen.getAllByRole("option");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute("aria-activedescendant", options[0]!.id);
    expect(options[0]).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute("aria-activedescendant", options[2]!.id);
    fireEvent.keyDown(input, { key: "ArrowDown" }); // wraps
    expect(input).toHaveAttribute("aria-activedescendant", options[0]!.id);
    fireEvent.keyDown(input, { key: "ArrowUp" }); // wraps back
    expect(input).toHaveAttribute("aria-activedescendant", options[2]!.id);

    fireEvent.submit(input.closest("form")!);
    expect(navigate).toHaveBeenCalledWith({ to: "/products/$slug", params: { slug: "piece-3" } });
  });

  it("drops the highlight when the shopper keeps typing, so Enter searches the new text", async () => {
    searchProducts.mockResolvedValue([product(), product()]);
    const { input } = openSearch();
    type(input, "ring");
    await screen.findByRole("listbox");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute("aria-activedescendant");
    type(input, "rings gold");
    expect(input).not.toHaveAttribute("aria-activedescendant");

    fireEvent.submit(input.closest("form")!);
    expect(navigate).toHaveBeenCalledWith({ to: "/search", search: { q: "rings gold" } });
  });

  it("never lets a slow response for an older query replace newer results", async () => {
    const slow = deferred<Product[]>();
    const fast = deferred<Product[]>();
    searchProducts.mockImplementation((q) => (q === "kun" ? slow.promise : fast.promise));
    const { input } = openSearch();

    type(input, "kun");
    await waitFor(() => expect(searchProducts).toHaveBeenCalledWith("kun"));
    type(input, "kundan earrings");
    await waitFor(() => expect(searchProducts).toHaveBeenCalledWith("kundan earrings"));

    fast.resolve([product({ name: "Kundan Earrings" })]);
    expect(await screen.findByText("Kundan Earrings")).toBeInTheDocument();

    // The older request finishes last; its results must not replace the newer ones.
    await act(async () => {
      slow.resolve([product({ name: "Kundan Ring" })]);
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.queryByText("Kundan Ring")).not.toBeInTheDocument();
    expect(screen.getByText("Kundan Earrings")).toBeInTheDocument();
    expect(screen.getByText("Top matches for “kundan earrings”")).toBeInTheDocument();
  });

  it("reports a failed search with a retry rather than 'no matching pieces'", async () => {
    searchProducts.mockRejectedValueOnce(new Error("offline"));
    const { input } = openSearch();
    type(input, "bangles");

    expect(await screen.findByText("Search is unavailable right now")).toBeInTheDocument();
    expect(screen.queryByText("No matching pieces found")).not.toBeInTheDocument();

    searchProducts.mockResolvedValue([product({ name: "Glass Bangles" })]);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Glass Bangles")).toBeInTheDocument();
  });

  it("says when nothing matches", async () => {
    searchProducts.mockResolvedValue([]);
    const { input } = openSearch();
    type(input, "zzzz");
    expect(await screen.findByText("No matching pieces found")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("No results for zzzz");
  });

  it("closes on Escape and returns focus to the control that opened it", async () => {
    const { trigger, input } = openSearch();
    await waitFor(() => expect(input).toHaveFocus());

    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("keeps Tab inside the dialog", async () => {
    const { input } = openSearch();
    await waitFor(() => expect(input).toHaveFocus());
    const close = screen.getByRole("button", { name: "Close search" });
    const lastPill = screen.getByRole("button", { name: "Meenakari" });

    lastPill.focus();
    fireEvent.keyDown(lastPill, { key: "Tab" });
    expect(input).toHaveFocus();

    input.focus();
    fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
    expect(lastPill).toHaveFocus();
    expect(close).toBeInTheDocument();
  });
});

// ─── Product card price ──────────────────────────────────────────────────────
describe("ProductCard price", () => {
  it("prefixes 'From' when other variants cost more", () => {
    render(<ProductCard product={product({ price: 699, maxPrice: 999 })} />);
    expect(screen.getByText("From")).toBeInTheDocument();
  });

  it("shows a plain price when every variant costs the same", () => {
    render(<ProductCard product={product({ price: 699, maxPrice: 699 })} />);
    expect(screen.queryByText("From")).not.toBeInTheDocument();
  });
});
