import { createFileRoute, Link } from "@tanstack/react-router";
import { Heart, Gem } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useWishlist } from "@/hooks/use-wishlist";
import { useEffect, useMemo, useState } from "react";
import { commerce } from "@/services/commerce";
import { type Product } from "@/data/store";
import { ProductCard } from "@/components/storefront/product-card";
import { pageHead } from "@/utils/page-head";

export const Route = createFileRoute("/wishlist")({
  component: WishlistPage,
  head: () =>
    pageHead(
      "My Wishlist | The Gold Crown",
      "View your saved jewellery pieces at The Gold Crown.",
      "/wishlist",
    ),
});

function WishlistPage() {
  const { wishlistIds, remove, clearWishlist, count, hydrated } = useWishlist();
  const [catalogue, setCatalogue] = useState<Product[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const hasSaved = count > 0;

  // Load the catalogue once (per retry) and resolve saved IDs from it below, so un-hearting a
  // card on this page does not refetch or flash a loader.
  useEffect(() => {
    if (!hasSaved) return;
    let cancelled = false;
    commerce
      .listProducts()
      .then((all) => {
        if (!cancelled) setCatalogue(all);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [hasSaved, attempt]);

  // Saved order; IDs that no longer resolve (unpublished or deleted products) are kept apart
  // so the visitor can see and prune them instead of being told the wishlist is empty.
  const { products, missingIds } = useMemo(() => {
    const found: Product[] = [];
    const missing: string[] = [];
    if (catalogue) {
      const byId = new Map(catalogue.map((p) => [p.id, p]));
      for (const id of wishlistIds) {
        const p = byId.get(id);
        if (p) found.push(p);
        else missing.push(id);
      }
    }
    return { products: found, missingIds: missing };
  }, [catalogue, wishlistIds]);

  const retry = () => {
    setFailed(false);
    setAttempt((n) => n + 1);
  };

  // The saved list lives in this browser only, so the server (and the hydration render) cannot
  // know it: show the skeleton until it is read, never a premature "empty".
  const loading = !hydrated || (hasSaved && !catalogue && !failed);

  return (
    <div className="page-width">
      <div className="breadcrumb">
        <Link to="/">Home</Link>
        <span>/</span>
        <span>My Wishlist</span>
      </div>
      <div className="page-title">
        <p className="eyebrow text-primary">YOUR SAVED PIECES</p>
        <h1>My Wishlist</h1>
        <p>The pieces that caught your eye. Add them to your bag when you're ready.</p>
      </div>

      {loading ? (
        <div className="product-grid" aria-busy="true" aria-label="Loading your wishlist">
          {Array.from({ length: Math.min(Math.max(count, 4), 8) }, (_, i) => (
            <div key={i} className="animate-pulse flex flex-col gap-3" aria-hidden="true">
              <div className="w-full aspect-[4/5] bg-secondary" />
              <div className="w-1/3 h-2.5 bg-secondary" />
              <div className="w-3/4 h-5 bg-secondary" />
              <div className="w-1/4 h-3.5 bg-secondary" />
            </div>
          ))}
        </div>
      ) : !hasSaved ? (
        <div className="empty-state">
          <Heart size={42} />
          <h2>Your wishlist is empty</h2>
          <p>Browse our collection and tap the heart icon to save your favourite pieces.</p>
          <Button asChild>
            <Link to="/shop">Explore the Collection</Link>
          </Button>
        </div>
      ) : failed ? (
        <div className="empty-state" role="alert">
          <Heart size={42} />
          <h2>We couldn't load your saved pieces</h2>
          <p>Your wishlist is safe on this device. Please check your connection and try again.</p>
          <Button variant="outline" onClick={retry}>
            Try again
          </Button>
        </div>
      ) : (
        <>
          {missingIds.length > 0 && (
            <div
              role="status"
              className="mb-5 flex flex-wrap items-center justify-between gap-3 border-l-2 border-primary bg-secondary/40 px-4 py-3 text-sm"
            >
              <p>
                {missingIds.length === 1
                  ? "1 saved piece is no longer available."
                  : `${missingIds.length} saved pieces are no longer available.`}
              </p>
              <Button variant="ghost" size="sm" onClick={() => remove(missingIds)}>
                Remove {missingIds.length === 1 ? "it" : "them"}
              </Button>
            </div>
          )}
          {products.length > 0 && (
            <>
              <div className="wishlist-toolbar">
                <p className="results-count">
                  {products.length} {products.length === 1 ? "saved piece" : "saved pieces"}
                </p>
                <Button variant="ghost" size="sm" onClick={clearWishlist}>
                  Clear wishlist
                </Button>
              </div>
              <div className="product-grid">
                {products.map((p) => (
                  <ProductCard key={p.id} product={p} />
                ))}
              </div>
            </>
          )}
        </>
      )}

      <section className="section">
        <div className="section-heading">
          <div>
            <p className="eyebrow">DISCOVER MORE</p>
            <h2>Continue Exploring</h2>
          </div>
          <Link className="text-link" to="/shop">
            Shop all <Gem size={14} />
          </Link>
        </div>
      </section>
    </div>
  );
}
