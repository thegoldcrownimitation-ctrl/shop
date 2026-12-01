import { createFileRoute } from "@tanstack/react-router";
import { Catalogue, validateCatalogueSearch } from "@/components/storefront/catalogue";
import { pageHead } from "@/utils/page-head";

export const Route = createFileRoute("/search")({
  // ?q= carries the query from the header search; sort/filters/depth survive Back.
  validateSearch: validateCatalogueSearch,
  component: Page,
  head: ({ match }) =>
    pageHead(
      match.search.q
        ? `“${match.search.q}” — Search Jewellery | The Gold Crown`
        : "Search Jewellery | The Gold Crown",
      "Search Jewellery at The Gold Crown, Chandkheda, Ahmedabad. Explore our imitation jewellery demo collection.",
      "/search",
      { noindex: true },
    ),
});

function Page() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <Catalogue
      searchPage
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
