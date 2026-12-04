import { describe, it, expect } from "vitest";
import { mockProvider } from "../src/providers/mockProvider.js";
import {
  wrapWithFaults,
  createRng,
} from "../src/providers/faultInjector.js";
import { buildProductExtractionRequest } from "../src/tasks/productExtraction.js";
import { runHardenedPipeline } from "../src/reliability/hardenedPipeline.js";
import { productExtractionSchema } from "../src/tasks/schemas.js";

const prompt = 'Extract product SKU: T-1 price: $19.99 product: "Bolt"';

describe("fault injector", () => {
  it("createRng is deterministic", () => {
    const a = createRng(99);
    const b = createRng(99);
    expect(a()).toBe(b());
  });

  it("recovers from broken_json with hardened pipeline", async () => {
    let calls = 0;
    const counting = {
      name: "counting-mock",
      async complete(req: Parameters<typeof mockProvider.complete>[0]) {
        calls += 1;
        if (calls === 1) {
          const base = await mockProvider.complete(req);
          return {
            ...base,
            choices: [
              {
                ...base.choices[0]!,
                message: {
                  role: "assistant" as const,
                  content: '{"sku":',
                },
              },
            ],
          };
        }
        return mockProvider.complete(req);
      },
    };

    const request = buildProductExtractionRequest(prompt, "mock");
    const result = await runHardenedPipeline(request, {
      provider: counting,
      schema: productExtractionSchema,
      maxRetries: 3,
      timeoutMs: 5_000,
    });
    expect(result.success).toBe(true);
    expect(result.data?.sku).toBeDefined();
    expect(calls).toBeGreaterThan(1);
  });

  it("injects rate_limit_429", async () => {
    const faulty = wrapWithFaults(mockProvider, {
      rates: { rate_limit_429: 1 },
      seed: 1,
    });
    await expect(
      faulty.complete(buildProductExtractionRequest(prompt, "mock")),
    ).rejects.toMatchObject({ status: 429 });
  });

  it("injects server_5xx", async () => {
    const faulty = wrapWithFaults(mockProvider, {
      rates: { server_5xx: 1 },
      seed: 2,
    });
    await expect(
      faulty.complete(buildProductExtractionRequest(prompt, "mock")),
    ).rejects.toMatchObject({ status: 503 });
  });

  it("injects empty_response", async () => {
    const faulty = wrapWithFaults(mockProvider, {
      rates: { empty_response: 1 },
      seed: 3,
    });
    const res = await faulty.complete(
      buildProductExtractionRequest(prompt, "mock"),
    );
    expect(res.choices[0]?.message.content).toBe("");
  });

  it("injects schema_drift", async () => {
    const faulty = wrapWithFaults(mockProvider, {
      rates: { schema_drift: 1 },
      seed: 4,
    });
    const res = await faulty.complete(
      buildProductExtractionRequest(prompt, "mock"),
    );
    const body = JSON.parse(res.choices[0]!.message.content!);
    expect(body).toHaveProperty("sku_id");
  });

  it("injects hallucinated_tool", async () => {
    const faulty = wrapWithFaults(mockProvider, {
      rates: { hallucinated_tool: 1 },
      seed: 5,
    });
    const res = await faulty.complete({
      model: "mock",
      messages: [{ role: "user", content: "search" }],
      tools: [
        {
          type: "function",
          function: {
            name: "search_catalog",
            description: "x",
            parameters: { type: "object", properties: { query: { type: "string" } } },
          },
        },
      ],
    });
    expect(res.choices[0]?.message.tool_calls?.[0]?.function.name).toBe(
      "delete_everything",
    );
  });

  it("injects partial_json", async () => {
    const faulty = wrapWithFaults(mockProvider, {
      rates: { partial_json: 1 },
      seed: 8,
    });
    const res = await faulty.complete(
      buildProductExtractionRequest(prompt, "mock"),
    );
    expect(() => JSON.parse(res.choices[0]!.message.content!)).toThrow();
  });

  it("injects slow_response", async () => {
    const faulty = wrapWithFaults(mockProvider, {
      rates: { slow_response: 1 },
      seed: 9,
      slowResponseMs: 30,
    });
    const start = Date.now();
    await faulty.complete(buildProductExtractionRequest(prompt, "mock"));
    expect(Date.now() - start).toBeGreaterThanOrEqual(25);
  });

  it("injects timeout fault when abort signal fires before hang completes", async () => {
    const faulty = wrapWithFaults(mockProvider, {
      rates: { timeout: 1 },
      seed: 10,
      timeoutHangMs: 500,
    });
    const ac = new AbortController();
    setTimeout(() => ac.abort(new Error("Pipeline timeout")), 40);
    await expect(
      faulty.complete(buildProductExtractionRequest(prompt, "mock"), ac.signal),
    ).rejects.toBeTruthy();
  });

  it("schema_drift is task-aware for lead_research", async () => {
    const faulty = wrapWithFaults(mockProvider, {
      rates: { schema_drift: 1 },
      seed: 11,
    });
    const res = await faulty.complete({
      model: "mock",
      metadata: { task_type: "lead_research" },
      messages: [{ role: "user", content: "company X" }],
    });
    const body = JSON.parse(res.choices[0]!.message.content!);
    expect(body).toHaveProperty("company");
    expect(body).not.toHaveProperty("company_name");
  });

  it("recovers from partial_json with hardened pipeline", async () => {
    let calls = 0;
    const flaky = {
      name: "partial-json-mock",
      async complete(req: Parameters<typeof mockProvider.complete>[0]) {
        calls += 1;
        if (calls === 1) {
          const base = await mockProvider.complete(req);
          return {
            ...base,
            choices: [
              {
                ...base.choices[0]!,
                message: {
                  role: "assistant" as const,
                  content: '{"sku": "P1"',
                },
              },
            ],
          };
        }
        return mockProvider.complete(req);
      },
    };
    const result = await runHardenedPipeline(
      buildProductExtractionRequest(prompt, "mock"),
      {
        provider: flaky,
        schema: productExtractionSchema,
        maxRetries: 3,
      },
    );
    expect(result.success).toBe(true);
  });

  it("injects malformed_tool_call", async () => {
    const faulty = wrapWithFaults(mockProvider, {
      rates: { malformed_tool_call: 1 },
      seed: 6,
    });
    const res = await faulty.complete({
      model: "mock",
      messages: [{ role: "user", content: "search" }],
      tools: [
        {
          type: "function",
          function: {
            name: "search_catalog",
            description: "x",
            parameters: { type: "object", properties: { query: { type: "string" } } },
          },
        },
      ],
    });
    const args = res.choices[0]?.message.tool_calls?.[0]?.function.arguments;
    expect(() => JSON.parse(args!)).toThrow();
  });
});