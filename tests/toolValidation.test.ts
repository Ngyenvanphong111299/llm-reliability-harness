import { describe, it, expect } from "vitest";
import { validateToolCalls } from "../src/reliability/toolValidation.js";
import { searchCatalogTool, createDraftEmailTool } from "../src/tasks/agentTools.js";

describe("toolValidation", () => {
  it("rejects unknown tools", () => {
    const r = validateToolCalls(
      [
        {
          id: "1",
          type: "function",
          function: { name: "nope", arguments: "{}" },
        },
      ],
      [searchCatalogTool],
    );
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toContain("Unknown tool");
  });

  it("accepts valid search_catalog args", () => {
    const r = validateToolCalls(
      [
        {
          id: "1",
          type: "function",
          function: {
            name: "search_catalog",
            arguments: JSON.stringify({ query: "bolt", limit: 2 }),
          },
        },
      ],
      [searchCatalogTool],
    );
    expect(r.ok).toBe(true);
    expect(r.calls[0]?.name).toBe("search_catalog");
  });

  it("rejects invalid email draft args", () => {
    const r = validateToolCalls(
      [
        {
          id: "1",
          type: "function",
          function: {
            name: "create_draft_email",
            arguments: JSON.stringify({ to: "a@b.com" }),
          },
        },
      ],
      [createDraftEmailTool],
    );
    expect(r.ok).toBe(false);
  });
});