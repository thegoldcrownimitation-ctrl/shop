import { createFileRoute } from "@tanstack/react-router";
import { Catalogue, validateCatalogueSearch } from "@/components/storefront/catalogue";
import { categories } from "@/data/store";
import { pageHead } from "@/utils/page-head";

function collectionName(slug: string): string {
  return (
    categories.find((c) => c.slug === slug)?.name ??
    slug.replaceAll("-", " ").replace(/\b\w/g, (c) => c.toUpperCase())
  );
}

export const Route = createFileRoute("/collections/$slug")({
  // Sort, filters and "Load more" depth live in the URL so Back restores the grid.
  validateSearch: validateCatalogueSearch,
  component: Page,
  head: ({ params }) =>
    pageHead(
      `${collectionName(params.slug)} | The Gold Crown`,
      "Explore The Gold Crown imitation jewellery collection. Necklace sets, earrings, bangles and festive jewellery from Chandkheda, Ahmedabad.",
      `/collections/${params.slug}`,
    ),
});

function Page() {
  const { slug } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <Catalogue
      key={slug}
      collection={slug}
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
