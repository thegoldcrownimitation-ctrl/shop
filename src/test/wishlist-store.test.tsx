import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import { useEffect, type ReactNode } from "react";

// The stores are module-level, so each test imports fresh copies after resetting modules.
type WishlistModule = typeof import("@/hooks/use-wishlist");
type RecentModule = typeof import("@/hooks/use-recently-viewed");

async function loadWishlist(): Promise<WishlistModule> {
  return import("@/hooks/use-wishlist");
}
async function loadRecent(): Promise<RecentModule> {
  return import("@/hooks/use-recently-viewed");
}

const WISHLIST_KEY = "gc_wishlist";
const RECENT_KEY = "gc_recently_viewed";

function stored(key: string): unknown {
  const raw = localStorage.getItem(key);
  return raw === null ? null : JSON.parse(raw);
}

/** Simulates another tab writing localStorage (jsdom only fires `storage` for other windows). */
function otherTabWrites(key: string, value: string | null) {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, value);
  window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
}

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});

afterEach(() => {
  cleanup();
});

describe("useWishlist shared store", () => {
  async function setup() {
    const { useWishlist } = await loadWishlist();

    function Card({ id }: { id: string }) {
      const { toggle, isWishlisted } = useWishlist();
      return (
        <button type="button" onClick={() => toggle({ id })}>
          {isWishlisted(id) ? `saved ${id}` : `save ${id}`}
        </button>
      );
    }
    function Badge() {
      const { count } = useWishlist();
      return <span data-testid="badge">{count}</span>;
    }
    return { useWishlist, Card, Badge };
  }

  it("shares one list between components, so hearting B keeps A", async () => {
    const { Card, Badge } = await setup();
    render(
      <>
        <Badge />
        <Card id="A" />
        <Card id="B" />
      </>,
    );

    fireEvent.click(screen.getByRole("button", { name: "save A" }));
    fireEvent.click(screen.getByRole("button", { name: "save B" }));

    expect(screen.getByRole("button", { name: "saved A" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "saved B" })).toBeInTheDocument();
    expect(screen.getByTestId("badge")).toHaveTextContent("2");
    expect(stored(WISHLIST_KEY)).toEqual(["A", "B"]);

    // Un-hearting from one instance updates every other instance (the old bug resurrected A).
    fireEvent.click(screen.getByRole("button", { name: "saved A" }));
    expect(screen.getByRole("button", { name: "save A" })).toBeInTheDocument();
    expect(screen.getByTestId("badge")).toHaveTextContent("1");
    expect(stored(WISHLIST_KEY)).toEqual(["B"]);
  });

  it("reads the persisted list on mount and clears it everywhere", async () => {
    localStorage.setItem(WISHLIST_KEY, JSON.stringify(["A", "C"]));
    const { useWishlist, Badge } = await setup();
    function Clear() {
      const { clearWishlist } = useWishlist();
      return (
        <button type="button" onClick={clearWishlist}>
          clear
        </button>
      );
    }
    render(
      <>
        <Badge />
        <Clear />
      </>,
    );

    expect(screen.getByTestId("badge")).toHaveTextContent("2");
    fireEvent.click(screen.getByRole("button", { name: "clear" }));
    expect(screen.getByTestId("badge")).toHaveTextContent("0");
    expect(stored(WISHLIST_KEY)).toEqual([]);
  });

  it("removes a subset of IDs (pruning unavailable products)", async () => {
    localStorage.setItem(WISHLIST_KEY, JSON.stringify(["A", "B", "C"]));
    const { useWishlist } = await setup();
    let api: ReturnType<typeof useWishlist> | undefined;
    function Probe() {
      api = useWishlist();
      return null;
    }
    render(<Probe />);

    act(() => api!.remove(["A", "C"]));
    expect(api!.wishlistIds).toEqual(["B"]);
    expect(stored(WISHLIST_KEY)).toEqual(["B"]);
  });

  it("follows changes made in another tab", async () => {
    const { Card, Badge } = await setup();
    render(
      <>
        <Badge />
        <Card id="A" />
      </>,
    );
    expect(screen.getByTestId("badge")).toHaveTextContent("0");

    act(() => otherTabWrites(WISHLIST_KEY, JSON.stringify(["A", "Z"])));
    expect(screen.getByTestId("badge")).toHaveTextContent("2");
    expect(screen.getByRole("button", { name: "saved A" })).toBeInTheDocument();

    // localStorage.clear() in another tab arrives as key === null.
    act(() => {
      localStorage.clear();
      window.dispatchEvent(new StorageEvent("storage", { key: null }));
    });
    expect(screen.getByTestId("badge")).toHaveTextContent("0");

    // Unrelated keys are ignored.
    act(() => otherTabWrites("something_else", "1"));
    expect(screen.getByTestId("badge")).toHaveTextContent("0");
  });

  it("returns referentially stable mutators across renders and instances", async () => {
    const { useWishlist } = await setup();
    const seen: Array<ReturnType<typeof useWishlist>> = [];
    function Probe() {
      seen.push(useWishlist());
      return null;
    }
    render(
      <>
        <Probe />
        <Probe />
      </>,
    );
    act(() => seen[0]!.toggle({ id: "A" }));

    expect(seen.length).toBeGreaterThanOrEqual(4);
    for (const s of seen) {
      expect(s.toggle).toBe(seen[0]!.toggle);
      expect(s.remove).toBe(seen[0]!.remove);
      expect(s.clearWishlist).toBe(seen[0]!.clearWishlist);
    }
  });

  it.each([
    ["null", "null"],
    ["an object", '{"A":true}'],
    ["a string", '"A"'],
    ["invalid JSON", "{not json"],
  ])("treats %s in storage as an empty wishlist instead of crashing", async (_label, raw) => {
    localStorage.setItem(WISHLIST_KEY, raw);
    const { Card, Badge } = await setup();
    render(
      <>
        <Badge />
        <Card id="A" />
      </>,
    );
    expect(screen.getByTestId("badge")).toHaveTextContent("0");
    expect(screen.getByRole("button", { name: "save A" })).toBeInTheDocument();
  });

  it("drops non-string and duplicate entries from storage", async () => {
    localStorage.setItem(WISHLIST_KEY, JSON.stringify(["A", 7, null, "A", "", { id: "B" }, "C"]));
    const { useWishlist } = await setup();
    let ids: readonly string[] = [];
    function Probe() {
      ids = useWishlist().wishlistIds;
      return null;
    }
    render(<Probe />);
    expect(ids).toEqual(["A", "C"]);
  });

  it("keeps working when localStorage throws", async () => {
    const { Card, Badge } = await setup();
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    try {
      render(
        <>
          <Badge />
          <Card id="A" />
        </>,
      );
      fireEvent.click(screen.getByRole("button", { name: "save A" }));
      expect(screen.getByTestId("badge")).toHaveTextContent("1");
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  });

  it("server-renders an empty wishlist and hydrates without a mismatch", async () => {
    localStorage.setItem(WISHLIST_KEY, JSON.stringify(["A", "B"]));
    const { useWishlist } = await setup();
    function HeaderBadge() {
      const { count, hydrated } = useWishlist();
      return (
        <a href="/wishlist" aria-label={`Wishlist, ${count} items`} data-hydrated={hydrated}>
          {count > 0 && <span className="bag-count">{count}</span>}
        </a>
      );
    }

    const html = renderToString(<HeaderBadge />);
    expect(html).toContain("Wishlist, 0 items");
    expect(html).not.toContain("bag-count");
    expect(html).toContain('data-hydrated="false"');

    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);
    const onRecoverableError = vi.fn();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    let root: ReturnType<typeof hydrateRoot> | undefined;
    try {
      await act(async () => {
        root = hydrateRoot(container, <HeaderBadge />, { onRecoverableError });
      });

      expect(onRecoverableError).not.toHaveBeenCalled();
      expect(consoleError).not.toHaveBeenCalled();
      // After hydration the stored list takes over.
      const link = container.querySelector("a")!;
      expect(link).toHaveAttribute("aria-label", "Wishlist, 2 items");
      expect(link).toHaveAttribute("data-hydrated", "true");
      expect(container.querySelector(".bag-count")).toHaveTextContent("2");
    } finally {
      consoleError.mockRestore();
      act(() => root?.unmount());
      container.remove();
    }
  });
});

describe("useRecentlyViewed shared store", () => {
  it("keeps track() stable, so the product page's effect does not loop", async () => {
    const { useRecentlyViewed } = await loadRecent();
    const tracks: unknown[] = [];
    let effectRuns = 0;
    function Pdp({ id }: { id: string }) {
      const { track } = useRecentlyViewed();
      tracks.push(track);
      useEffect(() => {
        effectRuns += 1;
        track({ id });
      }, [id, track]);
      return null;
    }
    const { rerender } = render(<Pdp id="A" />);
    rerender(<Pdp id="A" />);

    expect(effectRuns).toBe(1);
    expect(new Set(tracks).size).toBe(1);
    expect(stored(RECENT_KEY)).toEqual(["A"]);
  });

  it("shares the list, moves re-viewed products to the front and caps it at 8", async () => {
    const { useRecentlyViewed } = await loadRecent();
    let a: ReturnType<typeof useRecentlyViewed> | undefined;
    let b: ReturnType<typeof useRecentlyViewed> | undefined;
    function ProbeA() {
      a = useRecentlyViewed();
      return null;
    }
    function ProbeB() {
      b = useRecentlyViewed();
      return null;
    }
    render(
      <>
        <ProbeA />
        <ProbeB />
      </>,
    );

    act(() => {
      for (const id of ["1", "2", "3", "4", "5", "6", "7", "8", "9"]) a!.track({ id });
    });
    expect(b!.recentIds).toEqual(["9", "8", "7", "6", "5", "4", "3", "2"]);

    act(() => b!.track({ id: "5" }));
    expect(a!.recentIds).toEqual(["5", "9", "8", "7", "6", "4", "3", "2"]);
    expect(stored(RECENT_KEY)).toEqual(["5", "9", "8", "7", "6", "4", "3", "2"]);
  });

  it("does not re-render when the newest product is tracked again", async () => {
    localStorage.setItem(RECENT_KEY, JSON.stringify(["A", "B"]));
    const { useRecentlyViewed } = await loadRecent();
    let renders = 0;
    let api: ReturnType<typeof useRecentlyViewed> | undefined;
    function Probe() {
      renders += 1;
      api = useRecentlyViewed();
      return null;
    }
    render(<Probe />);
    const before = renders;
    act(() => api!.track({ id: "A" }));
    expect(renders).toBe(before);
  });

  it("ignores corrupt storage and follows other tabs", async () => {
    localStorage.setItem(RECENT_KEY, '{"oops":1}');
    const { useRecentlyViewed } = await loadRecent();
    let ids: readonly string[] = ["sentinel"];
    function Probe() {
      ids = useRecentlyViewed().recentIds;
      return null;
    }
    render(<Probe />);
    expect(ids).toEqual([]);

    act(() => otherTabWrites(RECENT_KEY, JSON.stringify(["X", "Y"])));
    expect(ids).toEqual(["X", "Y"]);
  });

  it("server-renders an empty list", async () => {
    localStorage.setItem(RECENT_KEY, JSON.stringify(["A"]));
    const { useRecentlyViewed } = await loadRecent();
    function Probe(): ReactNode {
      return <span>{useRecentlyViewed().recentIds.length}</span>;
    }
    expect(renderToString(<Probe />)).toBe("<span>0</span>");
  });
});
