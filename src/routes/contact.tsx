import { createFileRoute } from "@tanstack/react-router";
import { ContentPage, contentTitles } from "@/components/storefront/content-page";
import { pageHead } from "@/utils/page-head";
export const Route = createFileRoute("/contact")({
  component: Page,
  head: () =>
    pageHead(
      `${contentTitles["contact"]} | The Gold Crown`,
      "Get in touch with The Gold Crown: message us on Instagram or visit our store in Chandkheda, Ahmedabad.",
      "/contact",
    ),
});
function Page() {
  return <ContentPage kind="contact" />;
}
