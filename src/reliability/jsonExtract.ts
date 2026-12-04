/** Strip markdown fences and extract the first JSON object from model text. */
export function stripJsonFences(text: string): string {
  const t = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  if (fence) return fence[1]!.trim();
  return t;
}

export function extractFirstJsonObject(text: string): string {
  const stripped = stripJsonFences(text);
  const start = stripped.indexOf("{");
  if (start === -1) return stripped;
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < stripped.length; i++) {
    const ch = stripped[i]!;
    if (inString) {
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") depth += 1;
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) return stripped.slice(start, i + 1);
    }
  }
  return stripped.slice(start);
}

export function parseModelJson(text: string): unknown {
  const candidate = extractFirstJsonObject(text);
  return JSON.parse(candidate) as unknown;
}