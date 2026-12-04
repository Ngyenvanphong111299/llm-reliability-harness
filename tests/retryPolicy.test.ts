import { describe, it, expect, vi } from "vitest";
import { isRetryableProviderError } from "../src/reliability/retryPolicy.js";
import type { ProviderError } from "../src/providers/types.js";
import { runHardenedPipeline } from "../src/reliability/hardenedPipeline.js";
import { productExtractionSchema } from "../src/tasks/schemas.js";
import { buildProductExtractionRequest } from "../src/tasks/productExtraction.js";
import { backoffMs } from "../src/reliability/hardenedPipeline.js";

describe("retry policy", () => {
  it("does not mark 401/403 as retryable", () => {
    const err = new Error("auth") as ProviderError;
    err.status = 401;
    expect(isRetryableProviderError(err)).toBe(false);
  });

  it("retries 429 with backoff", async () => {
    let calls = 0;
    const provider = {
      name: "r429",
      async complete() {
        calls += 1;
        if (calls < 3) {
          const e = new Error("rate") as ProviderError;
          e.status = 429;
          e.retryable = true;
          throw e;
        }
        return {
          id: "x",
          object: "chat.completion" as const,
          created: 0,
          model: "m",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant" as const,
                content: JSON.stringify({
                  sku: "S",
                  name: "N",
                  price_usd: 1,
                  category: "c",
                  in_stock: true,
                }),
              },
              finish_reason: "stop" as const,
            },
          ],
        };
      },
    };

    const sleeps: number[] = [];
    vi.spyOn(global, "setTimeout").mockImplementation((fn, ms) => {
      if (typeof ms === "number") sleeps.push(ms);
      (fn as () => void)();
      return 0 as unknown as NodeJS.Timeout;
    });

    const result = await runHardenedPipeline(
      buildProductExtractionRequest('SKU: S price $1 product "N"', "m"),
      { provider, schema: productExtractionSchema, maxRetries: 4, attemptTimeoutMs: 5_000 },
    );
    expect(result.success).toBe(true);
    expect(calls).toBe(3);
    expect(sleeps.some((s) => s >= backoffMs(0))).toBe(true);
    vi.restoreAllMocks();
  });
});