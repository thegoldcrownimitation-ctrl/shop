import { createFileRoute } from "@tanstack/react-router";
import { AccountPage, type AccountTab } from "@/components/storefront/account-page";
import { pageHead } from "@/utils/page-head";

const VALID_TABS = new Set<AccountTab>(["overview", "orders", "addresses", "profile"]);

export const Route = createFileRoute("/account")({
  validateSearch: (raw: Record<string, unknown>): { tab?: AccountTab | undefined } => {
    const tab = typeof raw["tab"] === "string" && VALID_TABS.has(raw["tab"] as AccountTab)
      ? (raw["tab"] as AccountTab)
      : undefined;
    return { tab };
  },
  component: Page,
  head: () =>
    pageHead(
      "Customer Account | The Gold Crown",
      "Sign in or register to manage orders, addresses, and wishlist at The Gold Crown.",
      "/account",
      { noindex: true },
    ),
});

function Page() {
  const { tab } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <AccountPage
      tab={tab}
      onTabChange={(nextTab) =>
        void navigate({
          search: (prev) => ({
            ...prev,
            tab: nextTab === "overview" ? undefined : nextTab,
          }),
          replace: true,
          resetScroll: false,
        })
      }
    />
  );
}
