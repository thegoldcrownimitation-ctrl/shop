import { createFileRoute, isRedirect, redirect } from "@tanstack/react-router";
import { ProductDetail } from "@/components/storefront/product-detail";
import type { Product } from "@/data/store";
import { commerce } from "@/services/commerce";
import { absoluteUrl, pageHead } from "@/utils/page-head";

function slugFallbackTitle(slug: string): string {
  return slug
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function buildProductJsonLd(product: Product, path: string): string {
  const currencyCode = product.detail?.currencyCode ?? "INR";
  const url = absoluteUrl(path);
  const images = (product.detail?.images?.length ? product.detail.images : [product.image]).filter(
    Boolean,
  );
  const jsonLd: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    image: images,
    description:
      product.detail?.description?.trim() ||
      `${product.name} from The Gold Crown imitation jewellery collection.`,
    brand: {
      "@type": "Brand",
      name: "The Gold Crown",
    },
    offers: {
      "@type": "Offer",
      priceCurrency: currencyCode,
      price: product.price,
      availability:
        product.availableForSale !== false
          ? "https://schema.org/InStock"
          : "https://schema.org/OutOfStock",
      ...(url ? { url } : {}),
    },
  };
  return JSON.stringify(jsonLd).replace(/</g, "\\u003c");
}

export const Route = createFileRoute("/products/$slug")({
  loader: async ({ params }): Promise<{ product: Product | null | undefined }> => {
    try {
      const product = await commerce.getProduct(params.slug);
      if (product === null) {
        const target = await commerce.getUrlRedirect(`/products/${params.slug}`);
        if (target && target.startsWith("/products/")) {
          const nextSlug = target.replace(/^\/products\//, "").split(/[?#]/)[0];
          if (nextSlug && nextSlug !== params.slug) {
            throw redirect({
              to: "/products/$slug",
              params: { slug: nextSlug },
              statusCode: 301,
            });
          }
        }
      }
      return { product };
    } catch (err) {
      if (isRedirect(err)) throw err;
      return { product: undefined };
    }
  },
  component: Page,
  head: ({ loaderData, params }) => {
    const product = loaderData?.product;
    const path = `/products/${params.slug}`;
    const title =
      product?.detail?.seo?.title?.trim() ||
      (product ? `${product.name} | The Gold Crown` : `${slugFallbackTitle(params.slug)} | The Gold Crown`);
    const description =
      product?.detail?.seo?.description?.trim() ||
      product?.detail?.description?.trim().slice(0, 160) ||
      "Discover this beautiful piece from The Gold Crown imitation jewellery collection, Chandkheda, Ahmedabad.";

    const head = pageHead(title, description, path, {
      ...(product?.image ? { image: product.image } : {}),
      type: "product",
    });

    if (!product) return head;
    return {
      ...head,
      scripts: [
        {
          type: "application/ld+json",
          children: buildProductJsonLd(product, path),
        },
      ],
    };
  },
});

function Page() {
  const { slug } = Route.useParams();
  const data = Route.useLoaderData();
  return <ProductDetail key={slug} slug={slug} initialProduct={data?.product} />;
}
