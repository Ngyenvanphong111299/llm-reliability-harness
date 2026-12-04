import { describe, it, expect } from "vitest";
import { parseModelJson, stripJsonFences } from "../src/reliability/jsonExtract.js";

describe("jsonExtract", () => {
  it("strips fences and parses inner object", () => {
    const raw = '```json\n{"sku":"A","n":1}\n```';
    expect(stripJsonFences(raw)).toContain('"sku"');
    const parsed = parseModelJson(raw) as { sku: string };
    expect(parsed.sku).toBe("A");
  });

  it("extracts first object from prose", () => {
    const parsed = parseModelJson(
      'Here you go:\n{"company_name":"X","domain":"x.test","industry":"y","employee_range":"1","confidence":0.5,"sources":["a"]}\nThanks',
    ) as { domain: string };
    expect(parsed.domain).toBe("x.test");
  });
});