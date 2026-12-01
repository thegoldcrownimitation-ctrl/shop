import { createFileRoute } from "@tanstack/react-router";
import { ContentPage, contentTitles } from "@/components/storefront/content-page";
import { pageHead } from "@/utils/page-head";
export const Route = createFileRoute("/policies/shipping")({
  component: Page,
  head: () =>
    pageHead(
      `${contentTitles["shipping"]} | The Gold Crown`,
      "Shipping information for The Gold Crown: delivery areas, timelines, rates and free-delivery offers.",
      "/policies/shipping",
    ),
});
function Page() {
  return <ContentPage kind="shipping" />;
}
