import { describe, it, expect } from "vitest";
import { mockProvider } from "../src/providers/mockProvider.js";
import { runHardenedPipeline } from "../src/reliability/hardenedPipeline.js";
import { productExtractionSchema } from "../src/tasks/schemas.js";
import { buildProductExtractionRequest } from "../src/tasks/productExtraction.js";

describe("mock original user input", () => {
  it("parses first user turn after repair messages, not repair text", async () => {
    const taskPrompt =
      'Extract product JSON. SKU: KEEP-9 price: $9.00 product: "Saved" category: hardware in_stock: true';

    let calls = 0;
    const flaky = {
      name: "flaky-mock",
      async complete(req: Parameters<typeof mockProvider.complete>[0]) {
        calls += 1;
        if (calls === 1) {
          const base = await mockProvider.complete(req);
          return {
            ...base,
            choices: [
              {
                ...base.choices[0]!,
                message: { role: "assistant" as const, content: '{"sku":' },
              },
            ],
          };
        }
        return mockProvider.complete(req);
      },
    };

    const result = await runHardenedPipeline(
      buildProductExtractionRequest(taskPrompt, "mock"),
      {
        provider: flaky,
        schema: productExtractionSchema,
        maxRetries: 2,
        attemptTimeoutMs: 5_000,
      },
    );

    expect(result.success).toBe(true);
    expect(result.data?.sku).toBe("KEEP-9");
  });

  it("does not treat ~120 employees as numeric confidence", async () => {
    const prompt =
      'Extract lead research JSON.\ncompany_name: X\ndomain: x.example\nindustry: SaaS\nemployee_range: 51-200\nconfidence: medium\nsources: ["https://x.example/a"]\n~120 employees';
    const res = await mockProvider.complete({
      model: "mock",
      metadata: { task_type: "lead_research" },
      messages: [{ role: "user", content: prompt }],
    });
    const body = JSON.parse(res.choices[0]!.message.content!) as {
      confidence: string;
    };
    expect(body.confidence).toBe("medium");
  });
});