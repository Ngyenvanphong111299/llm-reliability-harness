import type { ChatCompletionRequest } from "../providers/types.js";
import { productExtractionSchema, type ProductExtraction } from "./schemas.js";
import {
  runHardenedPipeline,
  runNaiveCompletion,
  type PipelineOptions,
  type PipelineResult,
} from "../reliability/hardenedPipeline.js";

export function buildProductExtractionRequest(
  prompt: string,
  model: string,
): ChatCompletionRequest {
  return {
    model,
    response_format: { type: "json_object" },
    metadata: { task_type: "product_extraction" },
    messages: [
      {
        role: "system",
        content:
          "Extract product fields as JSON with keys: sku, name, price_usd, category, in_stock.",
      },
      { role: "user", content: prompt },
    ],
  };
}

export async function runProductExtractionHardened(
  prompt: string,
  options: Omit<PipelineOptions<ProductExtraction>, "schema">,
): Promise<PipelineResult<ProductExtraction>> {
  const request = buildProductExtractionRequest(prompt, options.provider.name);
  return runHardenedPipeline(request, {
    ...options,
    schema: productExtractionSchema,
  });
}

export async function runProductExtractionNaive(
  prompt: string,
  options: Pick<PipelineOptions<unknown>, "provider" | "attemptTimeoutMs">,
): Promise<PipelineResult<unknown>> {
  const request = buildProductExtractionRequest(prompt, options.provider.name);
  return runNaiveCompletion(
    request,
    options.provider,
    options.attemptTimeoutMs,
  );
}