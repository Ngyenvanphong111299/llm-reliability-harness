import type { ChatCompletionRequest } from "../providers/types.js";
import { leadResearchSchema, type LeadResearch } from "./schemas.js";
import {
  runHardenedPipeline,
  runNaiveCompletion,
  type PipelineOptions,
  type PipelineResult,
} from "../reliability/hardenedPipeline.js";

export function buildLeadResearchRequest(
  prompt: string,
  model: string,
): ChatCompletionRequest {
  return {
    model,
    response_format: { type: "json_object" },
    metadata: { task_type: "lead_research" },
    messages: [
      {
        role: "system",
        content:
          "Return lead research JSON with keys: company_name, domain, industry, employee_range, confidence (low|medium|high), sources (array of https URL strings cited from the input).",
      },
      { role: "user", content: prompt },
    ],
  };
}

export async function runLeadResearchHardened(
  prompt: string,
  options: Omit<PipelineOptions<LeadResearch>, "schema">,
): Promise<PipelineResult<LeadResearch>> {
  const request = buildLeadResearchRequest(prompt, options.provider.name);
  return runHardenedPipeline(request, {
    ...options,
    schema: leadResearchSchema,
  });
}

export async function runLeadResearchNaive(
  prompt: string,
  options: Pick<PipelineOptions<unknown>, "provider" | "attemptTimeoutMs">,
): Promise<PipelineResult<unknown>> {
  const request = buildLeadResearchRequest(prompt, options.provider.name);
  return runNaiveCompletion(
    request,
    options.provider,
    options.attemptTimeoutMs,
  );
}