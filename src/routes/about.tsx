import { createFileRoute } from "@tanstack/react-router";
import { ContentPage, contentTitles } from "@/components/storefront/content-page";
import { pageHead } from "@/utils/page-head";
export const Route = createFileRoute("/about")({
  component: Page,
  head: () =>
    pageHead(
      `${contentTitles["about"]} | The Gold Crown`,
      "The story behind The Gold Crown — curated imitation jewellery from Chandkheda, Ahmedabad, for everyday elegance and festive moments.",
      "/about",
    ),
});
function Page() {
  return <ContentPage kind="about" />;
}
