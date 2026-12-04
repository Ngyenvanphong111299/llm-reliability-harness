import type {
  ChatCompletionProvider,
  ChatCompletionRequest,
  ChatCompletionResponse,
} from "./types.js";
import { fnv1a32, hashToUnit } from "./hash.js";

function detectTaskType(request: ChatCompletionRequest): string {
  const meta = request.metadata?.task_type;
  if (meta) return meta;
  const joined = request.messages.map((m) => m.content).join("\n");
  if (joined.includes("product_extraction") || joined.includes("SKU")) {
    return "product_extraction";
  }
  if (joined.includes("lead_research") || joined.includes("company_name")) {
    return "lead_research";
  }
  if (request.tools?.length) return "agent_tools";
  if (joined.includes("repair") || joined.includes("valid JSON")) {
    return "repair";
  }
  return "generic_json";
}

function extractUserPayload(request: ChatCompletionRequest): string {
  const user = [...request.messages].reverse().find((m) => m.role === "user");
  return user?.content ?? "";
}

function parseProductFromPrompt(text: string): Record<string, unknown> {
  const sku = text.match(/SKU[:\s]+([A-Z0-9-]+)/i)?.[1] ?? "SKU-DEFAULT";
  const price = text.match(/price[:\s]+\$?([\d.]+)/i)?.[1] ?? "29.99";
  const name = text.match(/product[:\s]+"([^"]+)"/i)?.[1] ?? "Sample Widget";
  return {
    sku,
    name,
    price_usd: Number(price),
    category: "hardware",
    in_stock: true,
  };
}

function parseLeadFromPrompt(text: string): Record<string, unknown> {
  const company =
    text.match(/company[:\s]+"([^"]+)"/i)?.[1] ??
    text.match(/company_name[:\s]+([^\n]+)/i)?.[1]?.trim() ??
    "Acme Corp";
  const domain = text.match(/domain[:\s]+([^\s\n]+)/i)?.[1] ?? "acme.example";
  return {
    company_name: company,
    domain,
    industry: "Software",
    employee_range: "51-200",
    confidence: 0.87,
    sources: ["mock_catalog", "mock_web"],
  };
}

export class MockProvider implements ChatCompletionProvider {
  readonly name = "mock";

  async complete(request: ChatCompletionRequest): Promise<ChatCompletionResponse> {
    const task = detectTaskType(request);
    const payload = extractUserPayload(request);
    const seed = `${task}:${payload}:${request.model}`;
    const h = fnv1a32(seed);
    const id = `mock-${h.toString(16)}`;

    if (task === "agent_tools" && request.tools?.length) {
      const lower = payload.toLowerCase();
      const preferred =
        lower.includes("email") || lower.includes("draft")
          ? "create_draft_email"
          : "search_catalog";
      const toolName =
        request.tools.find((t) => t.function.name === preferred)?.function
          .name ?? request.tools[0]!.function.name;
      const args =
        toolName === "search_catalog"
          ? JSON.stringify({ query: "widget", limit: 3 })
          : JSON.stringify({
              to: "lead@example.com",
              subject: "Follow up",
              body: "Hello from the harness.",
            });
      return {
        id,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: request.model,
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: `call_${h}`,
                  type: "function",
                  function: { name: toolName, arguments: args },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 },
      };
    }

    let obj: Record<string, unknown>;
    switch (task) {
      case "product_extraction":
        obj = parseProductFromPrompt(payload);
        break;
      case "lead_research":
        obj = parseLeadFromPrompt(payload);
        break;
      case "repair":
        obj = { repaired: true, note: "mock repair payload" };
        break;
      default:
        obj = { ok: true, task, hash: h };
    }

    // Slight deterministic variation for eval diversity
    const unit = hashToUnit(seed);
    if (unit > 0.95) {
      obj = { ...obj, bonus_field: "rare" };
    }

    const content = JSON.stringify(obj);
    return {
      id,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: request.model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content },
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: 80 + (payload.length % 50),
        completion_tokens: content.length,
        total_tokens: 80 + content.length,
      },
    };
  }
}

export const mockProvider = new MockProvider();