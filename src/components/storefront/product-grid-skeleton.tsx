/**
 * Placeholder grid shaped like ProductCard (4:5 photo, category, title, price).
 * Rendered inside the real `.product-grid` so the responsive column count and
 * height match the loaded state — sections don't jump when products arrive.
 */
export function ProductGridSkeleton({
  count,
  label = "Loading products",
}: {
  count: number;
  label?: string;
}) {
  return (
    <div className="product-grid" role="status" aria-busy="true" aria-label={label}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="animate-pulse flex flex-col gap-3" aria-hidden="true">
          <div className="w-full aspect-[4/5] bg-secondary" />
          <div className="w-1/3 h-2.5 bg-secondary" />
          <div className="w-3/4 h-5 bg-secondary" />
          <div className="w-1/4 h-3.5 bg-secondary" />
        </div>
      ))}
    </div>
  );
}
