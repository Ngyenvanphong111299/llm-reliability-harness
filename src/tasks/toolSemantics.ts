import type { ToolDefinition } from "../providers/types.js";

export interface ToolIntentSpec {
  requiredTool: string;
  /** Substring checks on arguments (case-insensitive). */
  argsMustInclude?: Record<string, string>;
}

export function inferToolIntent(
  userMessage: string,
  tools: ToolDefinition[],
): ToolIntentSpec | null {
  const lower = userMessage.toLowerCase();
  const names = new Set(tools.map((t) => t.function.name));

  if (names.has("create_draft_email")) {
    const wantsEmail =
      /\b(email|draft|reply|outreach|follow[- ]?up|message to|write to)\b/.test(
        lower,
      );
    if (wantsEmail) {
      const toMatch = userMessage.match(
        /(?:to|recipient)[:\s]+([^\s,;]+@[^\s,;]+)/i,
      );
      return {
        requiredTool: "create_draft_email",
        argsMustInclude: toMatch
          ? { to: toMatch[1]!.toLowerCase() }
          : undefined,
      };
    }
  }

  if (names.has("search_catalog")) {
    const wantsSearch =
      /\b(search|find|lookup|catalog|sku|product|availability|stock)\b/.test(
        lower,
      );
    if (wantsSearch) {
      const q = userMessage.match(/(?:for|query)[:\s]+"([^"]+)"/i)?.[1];
      return {
        requiredTool: "search_catalog",
        argsMustInclude: q ? { query: q.toLowerCase() } : undefined,
      };
    }
  }

  return null;
}

export function validateToolSemantics(
  calls: Array<{ name: string; args: unknown }>,
  intent: ToolIntentSpec | null,
): { ok: boolean; error?: string } {
  if (!intent) return { ok: true };
  const call = calls[0];
  if (!call) return { ok: false, error: "No tool call returned" };
  if (call.name !== intent.requiredTool) {
    return {
      ok: false,
      error: `Wrong tool "${call.name}"; this task requires "${intent.requiredTool}".`,
    };
  }
  if (intent.argsMustInclude && typeof call.args === "object" && call.args) {
    const args = call.args as Record<string, unknown>;
    for (const [key, need] of Object.entries(intent.argsMustInclude)) {
      const val = String(args[key] ?? "").toLowerCase();
      if (!val.includes(need.toLowerCase())) {
        return {
          ok: false,
          error: `Tool "${call.name}" argument "${key}" should include "${need}" (got "${args[key]}").`,
        };
      }
    }
  }
  return { ok: true };
}

export const AGENT_TOOLS_SYSTEM_PROMPT = `You are a sales ops agent with exactly two tools:

1. search_catalog — Use when the user wants to find products, SKUs, catalog items, stock, or availability. Requires a search query string.
2. create_draft_email — Use when the user wants to draft, write, or send an email, outreach, follow-up, or reply. Requires to, subject, and body.

Pick the tool that matches the user's intent. Do not use search_catalog for email tasks or create_draft_email for product lookup.`;