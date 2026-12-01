import { createFileRoute } from "@tanstack/react-router";
import { Catalogue, validateCatalogueSearch } from "@/components/storefront/catalogue";
import { pageHead } from "@/utils/page-head";

export const Route = createFileRoute("/shop")({
  // Sort, filters and "Load more" depth live in the URL so Back restores the grid.
  validateSearch: validateCatalogueSearch,
  component: Page,
  head: () =>
    pageHead(
      "Shop All Jewellery | The Gold Crown",
      "Shop All Jewellery at The Gold Crown, Chandkheda, Ahmedabad. Explore our imitation jewellery demo collection.",
      "/shop",
    ),
});

function Page() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <Catalogue
      search={search}
      onSearchChange={(next) =>
        void navigate({
          search: (prev) => ({ ...prev, ...next }),
          replace: true,
          resetScroll: false,
        })
      }
    />
  );
}
