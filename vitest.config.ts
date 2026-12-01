import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";

// Unit tests mock `fetch` and must pass on a fresh clone or CI without a `.env`, and must never
// talk to the real store. Fixed placeholder credentials override any local `.env` values.
// Only the opt-in live suite (RUN_LIVE_SHOPIFY=1, src/test/shopify-live.test.ts) uses `.env`.
const TEST_SHOPIFY_ENV = {
  VITE_SHOPIFY_STORE_DOMAIN: "test-shop.myshopify.com",
  VITE_SHOPIFY_STOREFRONT_TOKEN: "test-public-storefront-token",
};

const runLiveShopify = !!process.env["RUN_LIVE_SHOPIFY"];

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    env: runLiveShopify ? {} : TEST_SHOPIFY_ENV,
  },
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
});
