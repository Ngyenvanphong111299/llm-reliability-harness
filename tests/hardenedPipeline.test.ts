import { describe, it, expect } from "vitest";
import { mockProvider } from "../src/providers/mockProvider.js";
import { runProductExtractionHardened } from "../src/tasks/productExtraction.js";
import {
  runAgentToolsHardened,
  searchCatalogTool,
} from "../src/tasks/agentTools.js";
import { wrapWithFaults } from "../src/providers/faultInjector.js";

describe("hardened pipeline integration", () => {
  it("passes product extraction on clean mock", async () => {
    const r = await runProductExtractionHardened(
      'Extract product SKU: CLEAN-1 price: $9.00 product: "Gasket"',
      { provider: mockProvider, maxRetries: 2 },
    );
    expect(r.success).toBe(true);
    expect(r.data?.sku).toMatch(/CLEAN-1|SKU/);
  });

  it("recovers agent tool calls under hallucinated_tool faults", async () => {
    const faulty = wrapWithFaults(mockProvider, {
      rates: { hallucinated_tool: 0.35 },
      seed: 77,
    });
    const r = await runAgentToolsHardened(
      "Search catalog for washers",
      [searchCatalogTool],
      { provider: faulty, maxRetries: 8, attemptTimeoutMs: 10_000 },
    );
    expect(r.success).toBe(true);
    expect(r.data?.[0]?.name).toBe("search_catalog");
  });
});