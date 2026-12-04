import { describe, it, expect } from "vitest";
import { toMinimaxRequestBody } from "../src/providers/minimaxProvider.js";

describe("minimax request body", () => {
  it("omits custom metadata and sets max_tokens", () => {
    const body = toMinimaxRequestBody(
      {
        model: "m",
        metadata: { task_type: "secret" },
        messages: [{ role: "user", content: "hi" }],
      },
      "MiniMax-M3",
      512,
    );
    expect(body).not.toHaveProperty("metadata");
    expect(body.max_tokens).toBe(512);
    expect(body.model).toBe("MiniMax-M3");
  });
});