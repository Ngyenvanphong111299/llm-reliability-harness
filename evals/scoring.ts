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

function scoreField(key: string, expected: unknown, got: unknown): boolean {
  if (key === "confidence" && typeof expected === "string") {
    return normString(got) === normString(expected);
  }
  if (key === "sources" && Array.isArray(expected)) {
    if (!Array.isArray(got)) return false;
    return (expected as string[]).every((url) =>
      got.some((g) => normString(String(g)) === normString(url)),
    );
  }
  if (typeof expected === "number") {
    return numClose(got, expected);
  }
  if (typeof expected === "boolean") {
    return Boolean(got) === expected;
  }
  if (Array.isArray(expected)) {
    return Array.isArray(got);
  }
  if (normString(got) === normString(expected)) return true;
  return normString(String(got)).includes(normString(String(expected)));
}

export function scoreCase(c: EvalCase, data: unknown, pipelineOk: boolean): boolean {
  if (!pipelineOk || data == null) return false;

  if (c.task === "agent_tools") {
    const arr = data as Array<{ name: string; args: Record<string, unknown> }>;
    const call = arr[0];
    if (!call || call.name !== c.expected_tool) return false;
    if (c.gold_args) {
      for (const [key, expected] of Object.entries(c.gold_args)) {
        if (!scoreField(key, expected, call.args[key])) return false;
      }
    }
    return true;
  }

  if (typeof data !== "object" || !c.gold) return false;
  const record = data as Record<string, unknown>;
  const keys = c.scored_fields ?? Object.keys(c.gold);
  for (const key of keys) {
    const expected = c.gold[key];
    if (expected === undefined) continue;
    if (!scoreField(key, expected, record[key])) return false;
  }
  return true;
}