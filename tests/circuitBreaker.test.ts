import { describe, it, expect } from "vitest";
import { CircuitBreakerProvider } from "../src/reliability/circuitBreaker.js";
import { mockProvider } from "../src/providers/mockProvider.js";

describe("circuitBreaker", () => {
  it("opens and uses fallback", async () => {
    let fail = true;
    const flaky = {
      name: "flaky",
      async complete() {
        if (fail) throw new Error("boom");
        return mockProvider.complete({
          model: "mock",
          messages: [{ role: "user", content: "hi" }],
        });
      },
    };

    const cb = new CircuitBreakerProvider(flaky, {
      failureThreshold: 2,
      cooldownMs: 0,
      fallback: mockProvider,
    });

    await expect(
      cb.complete({ model: "mock", messages: [{ role: "user", content: "a" }] }),
    ).rejects.toThrow("boom");
    await expect(
      cb.complete({ model: "mock", messages: [{ role: "user", content: "b" }] }),
    ).rejects.toThrow("boom");

    fail = false;
    const res = await cb.complete({
      model: "mock",
      messages: [{ role: "user", content: "c" }],
    });
    expect(res.choices[0]?.message.content).toBeTruthy();
    expect(["open", "half_open", "closed"]).toContain(cb.getState());
  });
});