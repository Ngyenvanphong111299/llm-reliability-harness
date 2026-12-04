import { describe, it, expect } from "vitest";
import { runHardenedPipeline } from "../src/reliability/hardenedPipeline.js";
import { productExtractionSchema } from "../src/tasks/schemas.js";
import { buildProductExtractionRequest } from "../src/tasks/productExtraction.js";
import type { ChatCompletionResponse } from "../src/providers/types.js";

describe("pipeline timeout via AbortController", () => {
  it("aborts hung provider calls", async () => {
    const slow = {
      name: "slow",
      complete: (_req: unknown, signal?: AbortSignal): Promise<ChatCompletionResponse> =>
        new Promise((resolve, reject) => {
          const t = setTimeout(
            () =>
              resolve({
                id: "1",
                object: "chat.completion",
                created: 0,
                model: "m",
                choices: [
                  {
                    index: 0,
                    message: { role: "assistant", content: "{}" },
                    finish_reason: "stop",
                  },
                ],
              }),
            500,
          );
          signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(t);
              reject(new Error("Pipeline timeout"));
            },
            { once: true },
          );
        }),
    };

    const result = await runHardenedPipeline(
      buildProductExtractionRequest("SKU: T price $1 product \"X\"", "m"),
      {
        provider: slow,
        schema: productExtractionSchema,
        maxRetries: 0,
        attemptTimeoutMs: 80,
      },
    );
    expect(result.success).toBe(false);
    expect(result.errors.some((e) => /timeout|abort/i.test(e))).toBe(true);
  });
});