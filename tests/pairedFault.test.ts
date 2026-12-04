import { describe, it, expect } from "vitest";
import { mockProvider } from "../src/providers/mockProvider.js";
import { wrapWithFaults } from "../src/providers/faultInjector.js";
import { deriveCaseSeed } from "../src/providers/faultSession.js";
import { buildProductExtractionRequest } from "../src/tasks/productExtraction.js";

describe("paired fault injection", () => {
  it("matches first-call faults for identical case seeds across fresh injectors", async () => {
    const seed = deriveCaseSeed(42, "prod-001", 0);
    const rates = { rate_limit_429: 0.5, broken_json: 0.5 };
    const req = buildProductExtractionRequest(
      'Extract product SKU: P1 price: $1 product: "A"',
      "mock",
    );

  const naive = wrapWithFaults(mockProvider, { rates, seed });
    const hardened = wrapWithFaults(mockProvider, { rates, seed });

    const outcomes: string[] = [];
    const runOnce = async (p: typeof naive) => {
      try {
        await p.complete(req);
        outcomes.push("ok");
      } catch (e) {
        outcomes.push(e instanceof Error ? e.message : "err");
      }
    };

    await runOnce(naive);
    await runOnce(hardened);
    expect(outcomes[0]).toBe(outcomes[1]);
  });
});