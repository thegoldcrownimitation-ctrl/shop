import { useEffect } from "react";
import { Link, useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { Gem } from "lucide-react";
import { Button } from "@/components/ui/button";
import { reportLovableError } from "@/lib/lovable-error-reporting";

/**
 * Route-level error boundary. Renders inside <main>, so the header, search,
 * bag and footer stay usable when a single page fails (the root boundary in
 * __root.tsx still handles failures of the shell itself).
 */
export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  useEffect(() => {
    console.error(error);
    reportLovableError(error, { boundary: "tanstack_route_error_component" });
  }, [error]);

  return (
    <div className="page-width empty-state" role="alert">
      <Gem size={40} />
      <h1 className="font-display text-4xl">This page didn't load</h1>
      <p>Something went wrong on our side. Please try again, or keep browsing.</p>
      <div className="flex flex-wrap justify-center gap-3">
        <Button
          onClick={() => {
            void router.invalidate();
            reset();
          }}
        >
          Try again
        </Button>
        <Button variant="outline" asChild>
          <Link to="/shop">Back to shop</Link>
        </Button>
      </div>
    </div>
  );
}

/** Route-level not-found (thrown via notFound() from a route). */
export function RouteNotFound() {
  return (
    <div className="page-width empty-state">
      <Gem size={40} />
      <h1 className="font-display text-4xl">Page not found</h1>
      <p>The page you're looking for doesn't exist or has moved.</p>
      <Button asChild>
        <Link to="/shop">Explore the collection</Link>
      </Button>
    </div>
  );
}
