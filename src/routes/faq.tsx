import { createFileRoute } from "@tanstack/react-router";
import { ContentPage, contentTitles } from "@/components/storefront/content-page";
import { pageHead } from "@/utils/page-head";
export const Route = createFileRoute("/faq")({
  component: Page,
  head: () =>
    pageHead(
      `${contentTitles["faq"]} | The Gold Crown`,
      "Answers to common questions about ordering, shipping, payments, jewellery care and returns at The Gold Crown.",
      "/faq",
    ),
});
function Page() {
  return <ContentPage kind="faq" />;
}
