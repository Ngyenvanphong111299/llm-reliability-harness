import type { EvalCase } from "./goldCases.js";

function normString(v: unknown): string {
  return String(v ?? "").trim().toLowerCase();
}

function numClose(a: unknown, b: unknown, epsilon = 0.05): boolean {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isNaN(na) || Number.isNaN(nb)) return false;
  return Math.abs(na - nb) <= epsilon;
}

export function scoreCase(c: EvalCase, data: unknown, pipelineOk: boolean): boolean {
  if (!pipelineOk || data == null) return false;

  if (c.task === "agent_tools") {
    const arr = data as Array<{ name: string; args: Record<string, unknown> }>;
    const call = arr[0];
    if (!call || call.name !== c.expected_tool) return false;
    if (c.gold_args) {
      for (const [key, expected] of Object.entries(c.gold_args)) {
        const got = call.args[key];
        if (typeof expected === "number") {
          if (!numClose(got, expected)) return false;
        } else if (normString(got) !== normString(expected)) {
          if (!normString(String(got)).includes(normString(String(expected)))) {
            return false;
          }
        }
      }
    }
    return true;
  }

  if (typeof data !== "object" || !c.gold) return false;
  const record = data as Record<string, unknown>;
  for (const [key, expected] of Object.entries(c.gold)) {
    const got = record[key];
    if (typeof expected === "number") {
      if (!numClose(got, expected)) return false;
    } else if (typeof expected === "boolean") {
      if (Boolean(got) !== expected) return false;
    } else if (key === "sources") {
      if (!Array.isArray(got) || got.length < 1) return false;
    } else if (Array.isArray(expected)) {
      if (!Array.isArray(got)) return false;
    } else {
      if (normString(got) !== normString(expected)) {
        if (!normString(String(got)).includes(normString(String(expected)))) {
          return false;
        }
      }
    }
  }
  return true;
}