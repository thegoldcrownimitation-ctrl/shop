import { createFileRoute } from "@tanstack/react-router";
import { ContentPage, contentTitles } from "@/components/storefront/content-page";
import { pageHead } from "@/utils/page-head";
export const Route = createFileRoute("/policies/terms")({
  component: Page,
  head: () =>
    pageHead(
      `${contentTitles["terms"]} | The Gold Crown`,
      "The terms and conditions for shopping with The Gold Crown imitation jewellery.",
      "/policies/terms",
    ),
});
function Page() {
  return <ContentPage kind="terms" />;
}
