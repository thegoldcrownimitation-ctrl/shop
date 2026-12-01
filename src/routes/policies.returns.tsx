import { createFileRoute } from "@tanstack/react-router";
import { ContentPage, contentTitles } from "@/components/storefront/content-page";
import { pageHead } from "@/utils/page-head";
export const Route = createFileRoute("/policies/returns")({
  component: Page,
  head: () =>
    pageHead(
      `${contentTitles["returns"]} | The Gold Crown`,
      "Returns and exchanges at The Gold Crown: eligibility, timelines and how to start a return.",
      "/policies/returns",
    ),
});
function Page() {
  return <ContentPage kind="returns" />;
}
