import { describe, it, expect } from "vitest";
import {
  InMemoryIdempotencyStore,
  withIdempotency,
} from "../src/reliability/idempotency.js";

describe("idempotency", () => {
  it("returns cached value on duplicate key", async () => {
    const store = new InMemoryIdempotencyStore();
    let calls = 0;
    const fn = async () => {
      calls += 1;
      return "result-a";
    };
    const a = await withIdempotency(store, "key-1", fn);
    const b = await withIdempotency(store, "key-1", fn);
    expect(a).toBe("result-a");
    expect(b).toBe("result-a");
    expect(calls).toBe(1);
  });
});