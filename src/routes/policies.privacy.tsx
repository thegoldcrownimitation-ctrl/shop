import { createFileRoute } from "@tanstack/react-router";
import { ContentPage, contentTitles } from "@/components/storefront/content-page";
import { pageHead } from "@/utils/page-head";
export const Route = createFileRoute("/policies/privacy")({
  component: Page,
  head: () =>
    pageHead(
      `${contentTitles["privacy"]} | The Gold Crown`,
      "How The Gold Crown collects, uses and protects your personal information when you shop with us.",
      "/policies/privacy",
    ),
});
function Page() {
  return <ContentPage kind="privacy" />;
}
