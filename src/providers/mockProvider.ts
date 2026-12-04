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
  if (joined.includes("SKU") || joined.includes("product_extraction") || joined.match(/prod-/i)) {
    return "product_extraction";
  }
  if (joined.includes("company") || joined.includes("domain") || joined.match(/lead-/i)) {
    return "lead_research";
  }
  if (request.tools?.length) return "agent_tools";
  if (joined.includes("repair") || joined.includes("valid JSON")) {
    return "repair";
  }
  return "generic_json";
}

function extractUserPayload(request: ChatCompletionRequest): string {
  const users = request.messages.filter((m) => m.role === "user");
  for (const m of users) {
    const embedded = /Original input:\s*\n([\s\S]*?)(?:\n\n|$)/.exec(m.content);
    if (embedded) return embedded[1]!.trim();
  }
  return users[0]?.content ?? "";
}

function parseProductFromPrompt(text: string): Record<string, unknown> {
  const jsonInline = text.match(/\{[\s\S]*\}/);
  if (jsonInline) {
    try {
      const obj = JSON.parse(jsonInline[0]) as Record<string, unknown>;
      if (obj.sku) return obj;
    } catch {
      /* fall through */
    }
  }

  const sku =
    text.match(/SKU[:\s=]+([A-Z0-9-]+)/i)?.[1] ??
    text.match(/\b(PROD-\d+)\b/i)?.[1] ??
    "SKU-DEFAULT";

  let price = text.match(/use\s+price_usd\s+([\d.]+)/i)?.[1];
  if (!price) price = text.match(/price_usd[:\s]+([\d.]+)/i)?.[1];
  if (!price) price = text.match(/Price[:\s]+\$?([\d.]+)/i)?.[1];
  if (!price) price = text.match(/\$\s*([\d.]+)/)?.[1];
  if (!price) price = text.match(/USD\s+([\d.]+)/i)?.[1];
  if (!price) price = text.match(/price[:\s]+\$?([\d.]+)/i)?.[1];
  if (!price) price = "29.99";

  const name =
    text.match(/product[:\s]+"([^"]+)"/i)?.[1] ??
    text.match(/name[:\s]+"?([^"\n|,]+)"?/i)?.[1]?.trim() ??
    text.match(/(?:Item|Product)\s+[A-Z0-9-]+\s*[—–-]\s*([^,\n]+)/i)?.[1]?.trim() ??
    text.match(/\bPROD-\d+\s+\/\s*([^/]+)\s*\//i)?.[1]?.trim() ??
    text.match(/\|\s*[^|]+\s*\|\s*([^|]+)\s*\|/i)?.[1]?.trim() ??
    text.match(/\bPROD-\d+\s+([^/$\n]+?)\s+\$/i)?.[1]?.trim() ??
    text.match(/\n([A-Z][A-Za-z0-9 ]{2,30})\nNOT in stock/i)?.[1]?.trim() ??
    text.match(/name:\s*([A-Za-z][A-Za-z0-9 ]+)/i)?.[1]?.trim() ??
    text.match(/product:\s*([A-Za-z][A-Za-z0-9 ]+)/i)?.[1]?.trim() ??
    "Sample Widget";

  const category =
    text.match(/\bcategory:\s*([a-z]+)/i)?.[1] ??
    text.match(/\bcategory\s+([a-z]+)\s+in_stock/i)?.[1] ??
    text.match(/\bcategory[:\s]+([a-z]+)/i)?.[1]?.replace(/^line$/, "hardware") ??
    "hardware";
  const in_stock =
    /\b(out of stock|stock:\s*no|in_stock:\s*false|NOT in stock|Stock:no)\b/i.test(
      text,
    )
      ? false
      : /\b(in stock|available|stocked|in_stock:\s*true|yes)\b/i.test(text) ||
        !/\b(out of stock|stock:\s*no)\b/i.test(text);

  return {
    sku,
    name: name.replace(/"/g, "").trim(),
    price_usd: Number(price),
    category: category.toLowerCase(),
    in_stock,
  };
}

function parseLeadFromPrompt(text: string): Record<string, unknown> {
  const company =
    text.match(/company[:\s]+"([^"]+)"/i)?.[1] ??
    text.match(/company_name[:\s]+([^\n|]+)/i)?.[1]?.trim() ??
    text.match(/company\s+"([^"]+)"/i)?.[1] ??
    text.match(/Research\s+([^—\n]+)/i)?.[1]?.trim() ??
    text.match(/Notes:\s*\n([A-Z][A-Z\s&]+)/i)?.[1]?.trim() ??
    text.match(/^([A-Z][A-Z\s&]{2,40})$/m)?.[1]?.trim() ??
    text.match(/^([A-Za-z][^\n|—-]+?)\s*[—–|]/m)?.[1]?.trim() ??
    "Acme Corp";
  const domain =
    text.match(/domain[:\s]+([^\s\n|,]+)/i)?.[1] ??
    text.match(/website[:\s]+([^\s\n]+)/i)?.[1] ??
    text.match(/\b([a-z0-9-]+\.(?:example|io|test|pub|edu))\b/i)?.[1] ??
    "acme.example";
  const industry =
    text.match(/industry[:\s]+([^|\n]+)/i)?.[1]?.trim() ??
    text.match(/vertical[:\s]+([^|\n]+)/i)?.[1]?.trim() ??
    text.match(/sector[:\s]+([^|\n]+)/i)?.[1]?.trim() ??
    text.match(/[—–-]\s*[a-z0-9.-]+\s*[—–-]\s*([^,\n~]+)/i)?.[1]?.trim() ??
    text.match(/industry\s+([A-Za-z0-9 /]+?)(?:\s+confidence|\s*$)/i)?.[1]?.trim() ??
    "Software";
  const employees = text.match(/~?(\d+)[\s-]*(?:employees?|ppl|people)/i)?.[1];
  let employee_range = "51-200";
  if (employees) {
    const n = Number(employees.split(/[\s-]/)[0]);
    if (n <= 50) employee_range = "11-50";
    else if (n <= 200) employee_range = "51-200";
    else if (n <= 500) employee_range = "201-500";
    else if (n <= 1000) employee_range = "501-1000";
    else employee_range = "1000+";
  }
  if (text.match(/300-500/)) employee_range = "201-500";
  if (text.match(/\b800\b/)) employee_range = "501-1000";
  if (text.match(/\b25\b/)) employee_range = "11-50";
  if (text.match(/\b40\b/)) employee_range = "11-50";
  if (text.match(/\b120\b/)) employee_range = "51-200";
  if (text.match(/\b220\b/)) employee_range = "201-500";
  if (text.match(/\b900\b/)) employee_range = "501-1000";
  if (text.match(/employee_range[:\s]+([^\s\n]+)/i)) {
    employee_range = text.match(/employee_range[:\s]+([^\s\n]+)/i)![1]!.trim();
  }

  const confidence =
    text.match(/confidence[:\s]+(low|medium|high)/i)?.[1]?.toLowerCase() ??
    "medium";

  let sources: string[] = ["https://example.com/source"];
  const sourcesJson = text.match(/sources[:\s]+(\[[^\]]+\])/i)?.[1];
  if (sourcesJson) {
    try {
      const parsed = JSON.parse(sourcesJson) as string[];
      if (parsed.length) sources = parsed;
    } catch {
      /* keep default */
    }
  }

  return {
    company_name: company.replace(/"/g, "").trim(),
    domain: domain.replace(/"/g, "").trim(),
    industry: industry.replace(/"/g, "").trim(),
    employee_range,
    confidence,
    sources,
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
      const preferred = inferMockTool(payload, lower, request.tools);
      const args =
        preferred === "search_catalog"
          ? JSON.stringify({
              query: payload.match(/"([^"]+)"/)?.[1] ?? "widget",
              limit: /limit\s+(\d+)/i.test(payload)
                ? Number(payload.match(/limit\s+(\d+)/i)?.[1])
                : 5,
            })
          : JSON.stringify({
              to:
                payload.match(/([^\s,;]+@[^\s,;]+)/)?.[1] ?? "lead@example.com",
              subject:
                payload.match(/subject[:\s"]+([^"]+)/i)?.[1] ?? "Follow up",
              body:
                payload.match(/body[:\s]+(.+)/i)?.[1] ?? "Hello from the harness.",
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
                  function: { name: preferred, arguments: args },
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

    const unit = hashToUnit(seed);
    if (unit > 0.97) {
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

function inferMockTool(
  _payload: string,
  lower: string,
  tools: ChatCompletionRequest["tools"],
): string {
  const names = new Set(tools?.map((t) => t.function.name) ?? []);
  const wantsEmail =
    /\b(email|draft|reply|outreach|follow[- ]?up|message to|write to|recipient)\b/.test(
      lower,
    );
  if (wantsEmail && names.has("create_draft_email")) return "create_draft_email";
  const wantsSearch =
    /\b(search|find|lookup|catalog|sku|product|availability|stock)\b/.test(lower);
  if (wantsSearch && names.has("search_catalog")) return "search_catalog";
  return tools?.[0]?.function.name ?? "search_catalog";
}

export const mockProvider = new MockProvider();