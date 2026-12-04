import { describe, it, expect } from "vitest";
import { inferToolIntent, validateToolSemantics } from "../src/tasks/toolSemantics.js";
import { createDraftEmailTool, searchCatalogTool } from "../src/tasks/agentTools.js";

describe("tool semantics", () => {
  it("detects email vs catalog intent", () => {
    const tools = [searchCatalogTool, createDraftEmailTool];
    const email = inferToolIntent(
      "Draft an email to buyer@acme.example about pricing",
      tools,
    );
    expect(email?.requiredTool).toBe("create_draft_email");

    const search = inferToolIntent('Search catalog for query: "bolts"', tools);
    expect(search?.requiredTool).toBe("search_catalog");
  });

  it("flags wrong-but-valid tool choice", () => {
    const intent = inferToolIntent("Write a follow-up email to a@b.co", [
      searchCatalogTool,
      createDraftEmailTool,
    ]);
    const bad = validateToolSemantics(
      [{ name: "search_catalog", args: { query: "x" } }],
      intent,
    );
    expect(bad.ok).toBe(false);
  });
});