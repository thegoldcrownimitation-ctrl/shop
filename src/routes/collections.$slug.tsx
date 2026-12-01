import { createFileRoute, isRedirect, redirect } from "@tanstack/react-router";
import { Catalogue, validateCatalogueSearch } from "@/components/storefront/catalogue";
import { categories, type Product } from "@/data/store";
import { commerce } from "@/services/commerce";
import { pageHead } from "@/utils/page-head";

function collectionName(slug: string): string {
  return (
    categories.find((c) => c.slug === slug)?.name ??
    slug.replaceAll("-", " ").replace(/\b\w/g, (c) => c.toUpperCase())
  );
}

type CollectionResult = { products: Product[]; title: string; description: string } | null;

export const Route = createFileRoute("/collections/$slug")({
  // Sort, filters and "Load more" depth live in the URL so Back restores the grid.
  validateSearch: validateCatalogueSearch,
  loader: async ({ params, context }): Promise<{ collection: CollectionResult | undefined }> => {
    try {
      const col = await commerce.getCollectionProducts(params.slug);
      if (col === null) {
        const target = await commerce.getUrlRedirect(`/collections/${params.slug}`);
        if (target && target.startsWith("/collections/")) {
          const nextSlug = target.replace(/^\/collections\//, "").split(/[?#]/)[0];
          if (nextSlug && nextSlug !== params.slug) {
            throw redirect({
              to: "/collections/$slug",
              params: { slug: nextSlug },
              statusCode: 301,
            });
          }
        }
      }
      context.queryClient.setQueryData(["commerce", "collection", params.slug], col);
      return { collection: col };
    } catch (err) {
      if (isRedirect(err)) throw err;
      return { collection: undefined };
    }
  },
  component: Page,
  head: ({ loaderData, params }) => {
    const col = loaderData?.collection;
    const title = col?.title?.trim()
      ? `${col.title.trim()} | The Gold Crown`
      : `${collectionName(params.slug)} | The Gold Crown`;
    const description =
      col?.description?.trim() ||
      "Explore The Gold Crown imitation jewellery collection. Necklace sets, earrings, bangles and festive jewellery from Chandkheda, Ahmedabad.";
    const image =
      col?.products[0]?.image ||
      categories.find((c) => c.slug === params.slug)?.image ||
      undefined;

    return pageHead(title, description, `/collections/${params.slug}`, {
      ...(image ? { image } : {}),
    });
  },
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
