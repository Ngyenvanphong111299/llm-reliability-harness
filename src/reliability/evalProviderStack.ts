import type { ChatCompletionProvider } from "../providers/types.js";
import {
  wrapWithFaults,
  type FaultInjectorOptions,
} from "../providers/faultInjector.js";
import { CircuitBreakerProvider } from "./circuitBreaker.js";
import { InMemoryIdempotencyStore } from "./idempotency.js";

export interface EvalStackOptions extends FaultInjectorOptions {
  /** Trip breaker after this many consecutive provider failures. */
  circuitFailureThreshold?: number;
  circuitCooldownMs?: number;
  enableCircuitBreaker?: boolean;
}

/** Fault injection + optional circuit-breaker fallback to the clean base provider. */
export function buildEvalProviderStack(
  base: ChatCompletionProvider,
  options: EvalStackOptions,
): { provider: ChatCompletionProvider; idempotency: InMemoryIdempotencyStore } {
  const idempotency = new InMemoryIdempotencyStore();
  const faulted = wrapWithFaults(base, options);

  if (options.enableCircuitBreaker === false) {
    return { provider: faulted, idempotency };
  }

  const provider = new CircuitBreakerProvider(faulted, {
    failureThreshold: options.circuitFailureThreshold ?? 4,
    cooldownMs: options.circuitCooldownMs ?? 2_000,
    fallback: base,
  });

  return { provider, idempotency };
}