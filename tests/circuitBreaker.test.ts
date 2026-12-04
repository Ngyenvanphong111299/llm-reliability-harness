import { describe, it, expect, vi, afterEach } from "vitest";
import { CircuitBreakerProvider } from "../src/reliability/circuitBreaker.js";
import { wrapWithFaults } from "../src/providers/faultInjector.js";
import { mockProvider } from "../src/providers/mockProvider.js";
describe("circuitBreaker", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens after threshold and uses fault-wrapped fallback (tracks fallback calls)", async () => {
    const faultedFallback = wrapWithFaults(mockProvider, {
      rates: { broken_json: 1 },
      seed: 99,
    });
    let fallbackHits = 0;

    const flakyPrimary = {
      name: "flaky",
      async complete() {
        throw new Error("boom");
      },
    };

    const cb = new CircuitBreakerProvider(flakyPrimary, {
      failureThreshold: 2,
      cooldownMs: 5_000,
      fallback: faultedFallback,
      onFallback: () => {
        fallbackHits += 1;
      },
    });

    await expect(
      cb.complete({ model: "mock", messages: [{ role: "user", content: "a" }] }),
    ).rejects.toThrow("boom");
    await expect(
      cb.complete({ model: "mock", messages: [{ role: "user", content: "b" }] }),
    ).rejects.toThrow("boom");
    expect(cb.getState()).toBe("open");

    const res = await cb.complete({
      model: "mock",
      messages: [{ role: "user", content: "any" }],
      metadata: { task_type: "product_extraction" },
    });
    expect(fallbackHits).toBeGreaterThan(0);
    expect(cb.getFallbackCallCount()).toBeGreaterThan(0);
    expect(res.choices[0]?.message.content).toContain("broken");
  });

  it("respects non-zero cooldown before half-open retry of primary", async () => {
    vi.useFakeTimers();
    const flaky = {
      name: "flaky",
      calls: 0,
      async complete() {
        this.calls += 1;
        if (this.calls <= 2) throw new Error("fail");
        return mockProvider.complete({
          model: "mock",
          messages: [{ role: "user", content: "ok" }],
        });
      },
    };

    const cb = new CircuitBreakerProvider(flaky, {
      failureThreshold: 2,
      cooldownMs: 10_000,
      fallback: mockProvider,
    });

    await expect(
      cb.complete({ model: "mock", messages: [{ role: "user", content: "1" }] }),
    ).rejects.toThrow();
    await expect(
      cb.complete({ model: "mock", messages: [{ role: "user", content: "2" }] }),
    ).rejects.toThrow();
    expect(cb.getState()).toBe("open");

    vi.advanceTimersByTime(5_000);
    const viaFallback = await cb.complete({
      model: "mock",
      messages: [{ role: "user", content: "3" }],
    });
    expect(viaFallback.choices[0]?.message.content).toBeTruthy();
    expect(cb.getFallbackCallCount()).toBe(1);

    vi.advanceTimersByTime(6_000);
    const viaPrimary = await cb.complete({
      model: "mock",
      messages: [{ role: "user", content: "4" }],
    });
    expect(viaPrimary.choices[0]?.message.content).toBeTruthy();
    expect(cb.getState()).toBe("closed");
  });
});