import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, ...rest }: { children: ReactNode; to: string; [k: string]: unknown }) => (
    <a href={to} {...(rest as Record<string, string>)}>
      {children}
    </a>
  ),
}));

vi.mock("@/lib/shopify", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/shopify")>();
  return {
    ...actual,
    isShopifyConfigured: true,
    STORE_DOMAIN_EXPORT: "test-shop.myshopify.com",
    shopifyFetch: vi.fn(),
  };
});

import { shopifyFetch } from "@/lib/shopify";
import { CustomerProvider, useCustomer } from "@/components/storefront/customer-context";
import { AccountPage } from "@/components/storefront/account-page";
import {
  fetchCustomerProfile,
  persistCustomerToken,
  getPersistedCustomerToken,
} from "@/services/shopify-customer";

const mockShopifyFetch = vi.mocked(shopifyFetch);

const customerFixture = (overrides: Record<string, unknown> = {}) => ({
  id: "gid://shopify/Customer/1",
  firstName: "Asha",
  lastName: "Patel",
  displayName: "Asha Patel",
  email: "asha@example.com",
  phone: null,
  acceptsMarketing: false,
  defaultAddress: null,
  addresses: {
    nodes: [
      {
        id: "addr-1",
        firstName: "Asha",
        lastName: "Patel",
        address1: "12 CG Road",
        address2: null,
        city: "Ahmedabad",
        province: "Gujarat",
        country: "India",
        zip: "380009",
        phone: null,
      },
    ],
  },
  orders: { nodes: [] },
  ...overrides,
});

describe("Email + password customer session & account portal", () => {
  beforeEach(() => {
    localStorage.clear();
    mockShopifyFetch.mockReset();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ authenticated: false, customer: null, configured: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("throws on transient profile errors instead of logging the customer out", async () => {
    persistCustomerToken("tok-keep", new Date(Date.now() + 30 * 86400_000).toISOString());
    mockShopifyFetch.mockRejectedValueOnce(new Error("Shopify 503"));

    await expect(fetchCustomerProfile("tok-keep")).rejects.toThrow("503");
    expect(getPersistedCustomerToken()).toBe("tok-keep");

    // Only an explicit customer: null clears the persisted token.
    mockShopifyFetch.mockResolvedValueOnce({ customer: null });
    await expect(fetchCustomerProfile("tok-keep")).resolves.toBeNull();
    expect(getPersistedCustomerToken()).toBeNull();
  });

  it("renews an expiring Storefront customer token automatically on session load", async () => {
    // Expires in 2 days (within the 7-day renewal window)
    persistCustomerToken("old-tok", new Date(Date.now() + 2 * 86400_000).toISOString());
    const renewedExpiry = new Date(Date.now() + 30 * 86400_000).toISOString();

    mockShopifyFetch
      .mockResolvedValueOnce({
        customerAccessTokenRenew: {
          customerAccessToken: { accessToken: "renewed-tok", expiresAt: renewedExpiry },
          userErrors: [],
        },
      })
      .mockResolvedValueOnce({ customer: customerFixture() });

    render(
      <CustomerProvider>
        <AccountPage tab="profile" />
      </CustomerProvider>,
    );

    expect(await screen.findByText("Asha Patel")).toBeInTheDocument();
    expect(getPersistedCustomerToken()).toBe("renewed-tok");
    expect(screen.getByText(/Email & Password/i)).toBeInTheDocument();
    expect(screen.queryByText(/PKCE/)).not.toBeInTheDocument();
  });

  it("shows a loading state instead of flashing Sign In while session restores", () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
    render(
      <CustomerProvider>
        <AccountPage />
      </CustomerProvider>,
    );
    expect(screen.getByText("Loading your account…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sign In with Password" })).not.toBeInTheDocument();
  });

  it("saves profile edits and default address flag via Storefront API", async () => {
    persistCustomerToken("valid-tok", new Date(Date.now() + 20 * 86400_000).toISOString());
    mockShopifyFetch
      .mockResolvedValueOnce({ customer: customerFixture() }) // initial load
      .mockResolvedValueOnce({
        customerUpdate: {
          customer: { id: "gid://shopify/Customer/1" },
          customerAccessToken: null,
          customerUserErrors: [],
        },
      })
      .mockResolvedValueOnce({ customer: customerFixture({ firstName: "Priya", displayName: "Priya Patel" }) })
      .mockResolvedValueOnce({ customerAddressUpdate: { customerAddress: { id: "addr-1" }, customerUserErrors: [] } })
      .mockResolvedValueOnce({ customerDefaultAddressUpdate: { customerUserErrors: [] } })
      .mockResolvedValueOnce({ customer: customerFixture({ firstName: "Priya" }) });

    function Harness() {
      const ctx = useCustomer();
      return (
        <div>
          <span data-testid="name">{ctx.customer?.firstName ?? "none"}</span>
          <button type="button" onClick={() => void ctx.updateProfile({ firstName: "Priya", lastName: "Patel" })}>
            SaveProfile
          </button>
          <button
            type="button"
            onClick={() =>
              void ctx.updateAddress(
                "addr-1",
                {
                  firstName: "Priya",
                  lastName: "Patel",
                  address1: "12 CG Road",
                  city: "Ahmedabad",
                  province: "Gujarat",
                  country: "India",
                  zip: "380009",
                },
                true,
              )
            }
          >
            SaveAddr
          </button>
        </div>
      );
    }

    render(
      <CustomerProvider>
        <Harness />
      </CustomerProvider>,
    );

    await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("Asha"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "SaveProfile" }));
    });
    await waitFor(() => expect(screen.getByTestId("name")).toHaveTextContent("Priya"));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "SaveAddr" }));
    });
    const calledQueries = mockShopifyFetch.mock.calls.map((c) => String(c[0]));
    expect(calledQueries.some((q) => q.includes("customerUpdate"))).toBe(true);
    expect(calledQueries.some((q) => q.includes("customerDefaultAddressUpdate"))).toBe(true);
  });

  it("opens accessible dialogs for profile edit and address deletion without alert/confirm", async () => {
    persistCustomerToken("valid-tok", new Date(Date.now() + 20 * 86400_000).toISOString());
    mockShopifyFetch.mockResolvedValueOnce({ customer: customerFixture() });

    render(
      <CustomerProvider>
        <AccountPage tab="addresses" />
      </CustomerProvider>,
    );

    await screen.findByText("12 CG Road");
    fireEvent.click(screen.getByRole("button", { name: /Delete/i }));
    const dialog = await screen.findByRole("dialog", { name: "Delete Address?" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});
