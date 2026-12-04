import { z } from "zod";
import type { ToolCall, ToolDefinition } from "../providers/types.js";

export interface ToolValidationResult {
  ok: boolean;
  errors: string[];
  calls: Array<{ name: string; args: unknown }>;
}

const jsonSchemaToZod = (
  schema: ToolDefinition["function"]["parameters"],
): z.ZodTypeAny => {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const [key, prop] of Object.entries(schema.properties)) {
    let field: z.ZodTypeAny = z.string();
    if (prop.type === "number" || prop.type === "integer") field = z.number();
    if (prop.type === "boolean") field = z.boolean();
    if (prop.enum?.length) field = z.enum(prop.enum as [string, ...string[]]);
    if (!schema.required?.includes(key)) field = field.optional();
    shape[key] = field;
  }
  return z.object(shape).strict();
};

export function validateToolCalls(
  toolCalls: ToolCall[] | undefined,
  tools: ToolDefinition[] | undefined,
): ToolValidationResult {
  if (!toolCalls?.length) {
    return { ok: true, errors: [], calls: [] };
  }
  if (!tools?.length) {
    return {
      ok: false,
      errors: ["Tool calls present but no tools defined on request"],
      calls: [],
    };
  }

  const byName = new Map(tools.map((t) => [t.function.name, t]));
  const errors: string[] = [];
  const calls: Array<{ name: string; args: unknown }> = [];

  for (const call of toolCalls) {
    const def = byName.get(call.function.name);
    if (!def) {
      errors.push(`Unknown tool: ${call.function.name}`);
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(call.function.arguments);
    } catch {
      errors.push(`Malformed JSON arguments for ${call.function.name}`);
      continue;
    }
    const zodSchema = jsonSchemaToZod(def.function.parameters);
    const result = zodSchema.safeParse(parsed);
    if (!result.success) {
      errors.push(
        `Invalid args for ${call.function.name}: ${result.error.message}`,
      );
      continue;
    }
    calls.push({ name: call.function.name, args: result.data });
  }

  return { ok: errors.length === 0, errors, calls };
}