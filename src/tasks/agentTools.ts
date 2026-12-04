import type {
  ChatCompletionRequest,
  ToolDefinition,
} from "../providers/types.js";
import {
  runHardenedPipeline,
  runNaiveCompletion,
  type PipelineOptions,
  type PipelineResult,
} from "../reliability/hardenedPipeline.js";
import { z } from "zod";
import {
  AGENT_TOOLS_SYSTEM_PROMPT,
  inferToolIntent,
  validateToolSemantics,
} from "./toolSemantics.js";

export const searchCatalogTool: ToolDefinition = {
  type: "function",
  function: {
    name: "search_catalog",
    description:
      "Search the product catalog by keyword or SKU. Use for finding items, stock, or availability — not for writing email.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query or SKU fragment" },
        limit: { type: "integer", description: "Max results (default 5)" },
      },
      required: ["query"],
    },
  },
};

export const createDraftEmailTool: ToolDefinition = {
  type: "function",
  function: {
    name: "create_draft_email",
    description:
      "Create a draft sales email in the CRM. Use for outreach, follow-ups, and replies — not for catalog search.",
    parameters: {
      type: "object",
      properties: {
        to: { type: "string", description: "Recipient email address" },
        subject: { type: "string", description: "Email subject line" },
        body: { type: "string", description: "Plain-text email body" },
      },
      required: ["to", "subject", "body"],
    },
  },
};

const toolCallResultSchema = z.array(
  z.object({
    name: z.string(),
    args: z.record(z.unknown()),
  }),
);

export type AgentToolResult = z.infer<typeof toolCallResultSchema>;

export function buildAgentToolsRequest(
  userMessage: string,
  tools: ToolDefinition[],
  model: string,
): ChatCompletionRequest {
  return {
    model,
    metadata: { task_type: "agent_tools" },
    messages: [
      { role: "system", content: AGENT_TOOLS_SYSTEM_PROMPT },
      { role: "user", content: userMessage },
    ],
    tools,
    tool_choice: "auto",
  };
}

export async function runAgentToolsHardened(
  userMessage: string,
  tools: ToolDefinition[],
  options: Omit<PipelineOptions<AgentToolResult>, "schema">,
): Promise<PipelineResult<AgentToolResult>> {
  const intent = inferToolIntent(userMessage, tools);
  const request = buildAgentToolsRequest(
    userMessage,
    tools,
    options.provider.name,
  );
  return runHardenedPipeline(request, {
    ...options,
    schema: toolCallResultSchema,
    toolSemanticCheck: (calls) => validateToolSemantics(calls, intent),
  });
}

export async function runAgentToolsNaive(
  userMessage: string,
  tools: ToolDefinition[],
  options: Pick<PipelineOptions<unknown>, "provider" | "attemptTimeoutMs">,
): Promise<PipelineResult<unknown>> {
  const request = buildAgentToolsRequest(
    userMessage,
    tools,
    options.provider.name,
  );
  return runNaiveCompletion(
    request,
    options.provider,
    options.attemptTimeoutMs,
  );
}