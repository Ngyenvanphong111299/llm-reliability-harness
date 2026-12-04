/** Coarse error taxonomy for JSONL traces and eval summaries. */
export function classifyError(message: string): string {
  const m = message.toLowerCase();
  if (m.includes("429") || m.includes("rate limit")) return "rate_limit";
  if (m.includes("5xx") || m.includes("api error 5")) return "server_error";
  if (m.includes("timeout") || m.includes("aborted")) return "timeout";
  if (m.includes("invalid json")) return "invalid_json";
  if (m.includes("schema validation")) return "schema_validation";
  if (m.includes("empty model")) return "empty_response";
  if (m.includes("tool") || m.includes("unknown tool")) return "tool_error";
  if (m.includes("missing required env")) return "config_error";
  return "other";
}