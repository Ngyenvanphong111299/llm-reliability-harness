import type { ChatMessage } from "../providers/types.js";

const ORIGINAL_BLOCK = /Original input:\s*\n([\s\S]*?)(?:\n\n|$)/;

/** First task user turn, not the latest repair instruction. */
export function getOriginalUserInput(messages: ChatMessage[]): string {
  for (const m of messages) {
    if (m.role === "user") {
      const embedded = ORIGINAL_BLOCK.exec(m.content);
      if (embedded) return embedded[1]!.trim();
    }
  }
  const first = messages.find((m) => m.role === "user");
  return first?.content ?? "";
}

export function withOriginalInputRepair(
  originalInput: string,
  repairInstruction: string,
): string {
  return `Original input:\n${originalInput}\n\n${repairInstruction}`;
}