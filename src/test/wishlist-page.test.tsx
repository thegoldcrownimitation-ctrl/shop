import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import type { Product } from "@/data/store";

// ── Module mocks ─────────────────────────────────────────────────────────────
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({ options }),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

vi.mock("@/components/storefront/product-card", () => ({
  ProductCard: ({ product }: { product: Product }) => <article>{product.name}</article>,
}));

const getProductsByIds = vi.fn<(ids: string[]) => Promise<Product[]>>();
const listProducts = vi.fn<() => Promise<Product[]>>();
vi.mock("@/services/commerce", () => ({
  commerce: {
    getProductsByIds: (ids: string[]) => getProductsByIds(ids),
    listProducts: () => listProducts(),
  },
}));

const WISHLIST_KEY = "gc_wishlist";

function product(id: string, name: string): Product {
  return { id, name, slug: id } as Product;
}

async function renderPage() {
  const { Route } = await import("@/routes/wishlist");
  const Page = (Route as unknown as { options: { component: ComponentType } }).options.component;
  return render(<Page />);
}

beforeEach(() => {
  vi.resetModules(); // fresh wishlist store per test
  localStorage.clear();
  getProductsByIds.mockReset();
  listProducts.mockReset();
});

describe("Wishlist page", () => {
  it("shows the empty state when nothing is saved, without fetching", async () => {
    await renderPage();
    expect(screen.getByRole("heading", { name: "Your wishlist is empty" })).toBeInTheDocument();
    expect(getProductsByIds).not.toHaveBeenCalled();
    expect(listProducts).not.toHaveBeenCalled();
  });

  it("shows a loading skeleton, not 'empty', while saved pieces load", async () => {
    localStorage.setItem(WISHLIST_KEY, JSON.stringify(["1"]));
    let resolve: (p: Product[]) => void = () => {};
    getProductsByIds.mockReturnValue(new Promise((r) => (resolve = r)));

    await renderPage();
    expect(screen.getByLabelText("Loading your wishlist")).toBeInTheDocument();
    expect(screen.queryByText("Your wishlist is empty")).not.toBeInTheDocument();

    await act(async () => resolve([product("1", "Pearl Drop Earrings")]));
    expect(screen.getByText("Pearl Drop Earrings")).toBeInTheDocument();
    expect(screen.getByText("1 saved piece")).toBeInTheDocument();
    expect(listProducts).not.toHaveBeenCalled();
  });

  it("shows an error with Retry when the catalogue request fails", async () => {
    localStorage.setItem(WISHLIST_KEY, JSON.stringify(["1"]));
    getProductsByIds.mockRejectedValueOnce(new Error("Storefront API timeout"));
    getProductsByIds.mockResolvedValueOnce([product("1", "Kundan Choker")]);

    await renderPage();
    expect(
      await screen.findByRole("heading", { name: "We couldn't load your saved pieces" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Your wishlist is empty")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Kundan Choker")).toBeInTheDocument();
    expect(getProductsByIds).toHaveBeenCalledTimes(2);
  });

  it("lists saved IDs that no longer resolve and prunes them on request", async () => {
    localStorage.setItem(WISHLIST_KEY, JSON.stringify(["1", "gone-a", "gone-b"]));
    getProductsByIds.mockResolvedValue([product("1", "Temple Jhumkas"), product("2", "Other")]);

    await renderPage();
    expect(await screen.findByText("Temple Jhumkas")).toBeInTheDocument();
    expect(screen.queryByText("Other")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("2 saved pieces are no longer available.");

    fireEvent.click(screen.getByRole("button", { name: "Remove them" }));
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
    expect(JSON.parse(localStorage.getItem(WISHLIST_KEY)!)).toEqual(["1"]);
    expect(screen.getByText("Temple Jhumkas")).toBeInTheDocument();
    // Resolving from the loaded products: no refetch after the wishlist changes.
    expect(getProductsByIds).toHaveBeenCalledTimes(1);
  });

  it("clears the wishlist and falls back to the empty state", async () => {
    localStorage.setItem(WISHLIST_KEY, JSON.stringify(["1"]));
    getProductsByIds.mockResolvedValue([product("1", "Polki Ring")]);

    await renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Clear wishlist" }));
    expect(screen.getByRole("heading", { name: "Your wishlist is empty" })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(WISHLIST_KEY)!)).toEqual([]);
  });
});
