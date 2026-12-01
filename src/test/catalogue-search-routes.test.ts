import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";

import { routeTree } from "@/routeTree.gen";

// Match routes only (no rendering or loaders): proves each catalogue route validates its
// URL search params, so sort/filters/depth/query survive Back and shared links.
function makeRouter() {
  return createRouter({
    routeTree,
    context: { queryClient: new QueryClient() },
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

describe("Catalogue routes keep their state in the URL", () => {
  it.each(["/shop", "/search", "/collections/ring"])("%s validates its search params", (path) => {
    const router = makeRouter();
    const match = router
      .matchRoutes(path, { sort: "price-low", page: 3, price: "nope", inStock: true, q: "kundan" })
      .at(-1);
    // "price" was invalid: validateSearch overrides it rather than letting it through.
    expect(match?.search).toEqual({ sort: "price-low", page: 3, inStock: true, q: "kundan" });
  });

  it("builds /search?q= links for the header search", () => {
    const router = makeRouter();
    const location = router.buildLocation({ to: "/search", search: { q: "kundan jhumka" } });
    expect(location.pathname).toBe("/search");
    expect(location.search).toEqual({ q: "kundan jhumka" });
    expect(location.href).toContain("q=kundan");
  });

  it("reads a hand-typed or shared /search URL, including a numeric query", () => {
    const router = makeRouter();
    for (const searchStr of ["?q=925", "?q=%22925%22"]) {
      const raw = router.options.parseSearch(searchStr);
      expect(router.matchRoutes("/search", raw).at(-1)?.search).toEqual({ q: "925" });
    }
  });

  it("drops invalid values that would otherwise leak through from the raw URL", () => {
    const router = makeRouter();
    const raw = router.options.parseSearch("?page=abc&price=free&inStock=yes&utm_source=ig");
    const search = router.matchRoutes("/shop", raw).at(-1)?.search as Record<string, unknown>;
    expect(search["page"]).toBeUndefined();
    expect(search["price"]).toBeUndefined();
    expect(search["inStock"]).toBeUndefined();
    // Unrelated params are left alone.
    expect(search["utm_source"]).toBe("ig");
  });
});
