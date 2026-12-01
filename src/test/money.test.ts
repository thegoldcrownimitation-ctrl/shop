import { describe, expect, it } from "vitest";
import { money } from "@/data/store";

describe("money()", () => {
  it("formats whole rupee amounts without decimals", () => {
    expect(money(1499)).toBe("₹1,499");
    expect(money(0)).toBe("₹0");
  });

  it("keeps paise instead of silently rounding them away", () => {
    expect(money(499.5)).toBe("₹499.50");
    expect(money(1999.99)).toBe("₹1,999.99");
  });

  it("uses Indian digit grouping", () => {
    expect(money(1234567)).toBe("₹12,34,567");
  });

  it("formats other currencies with their own symbol", () => {
    expect(money(25, "USD")).toBe("$25");
  });
});
