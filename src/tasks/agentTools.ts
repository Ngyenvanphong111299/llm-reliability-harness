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

export const searchCatalogTool: ToolDefinition = {
  type: "function",
  function: {
    name: "search_catalog",
    description: "Search product catalog",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query" },
        limit: { type: "integer", description: "Max results" },
      },
      required: ["query"],
    },
  },
};

export const createDraftEmailTool: ToolDefinition = {
  type: "function",
  function: {
    name: "create_draft_email",
    description: "Create a draft email",
    parameters: {
      type: "object",
      properties: {
        to: { type: "string" },
        subject: { type: "string" },
        body: { type: "string" },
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
      {
        role: "system",
        content: "Choose the correct tool and provide valid arguments.",
      },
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
  const request = buildAgentToolsRequest(
    userMessage,
    tools,
    options.provider.name,
  );
  return runHardenedPipeline(request, {
    ...options,
    schema: toolCallResultSchema,
  });
}

export async function runAgentToolsNaive(
  userMessage: string,
  tools: ToolDefinition[],
  options: Pick<PipelineOptions<unknown>, "provider">,
): Promise<PipelineResult<unknown>> {
  const request = buildAgentToolsRequest(
    userMessage,
    tools,
    options.provider.name,
  );
  return runNaiveCompletion(request, options.provider);
}