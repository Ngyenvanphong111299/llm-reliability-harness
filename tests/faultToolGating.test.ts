import { describe, it, expect } from "vitest";
import { mockProvider } from "../src/providers/mockProvider.js";
import { wrapWithFaults } from "../src/providers/faultInjector.js";
import { buildProductExtractionRequest } from "../src/tasks/productExtraction.js";

describe("fault tool gating", () => {
  it("skips hallucinated_tool when request has no tools", async () => {
    const faulty = wrapWithFaults(mockProvider, {
      rates: { hallucinated_tool: 1 },
      seed: 55,
    });
    const res = await faulty.complete(
      buildProductExtractionRequest('SKU: A price $1 product "Z" category: x in_stock: true', "mock"),
    );
    expect(res.choices[0]?.message.content).toContain("sku");
    expect(res.choices[0]?.message.tool_calls).toBeUndefined();
  });
});