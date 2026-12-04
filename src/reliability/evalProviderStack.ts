import type { ChatCompletionProvider } from "../providers/types.js";
import {
  wrapWithFaults,
  type FaultInjectorOptions,
} from "../providers/faultInjector.js";
import { FaultSession } from "../providers/faultSession.js";
import { CircuitBreakerProvider } from "./circuitBreaker.js";
import { InMemoryIdempotencyStore } from "./idempotency.js";

export interface EvalStackOptions extends FaultInjectorOptions {
  circuitFailureThreshold?: number;
  circuitCooldownMs?: number;
  enableCircuitBreaker?: boolean;
  onCircuitFallback?: () => void;
}

export interface EvalProviderStack {
  provider: ChatCompletionProvider;
  idempotency: InMemoryIdempotencyStore;
  faultSession: FaultSession;
  circuitBreaker?: CircuitBreakerProvider;
}

/**
 * Builds fault injection (shared session) and optional circuit breaker.
 * Fallback uses the same fault-wrapped provider — never a clean bypass.
 */
export function buildEvalProviderStack(
  base: ChatCompletionProvider,
  options: EvalStackOptions,
): EvalProviderStack {
  const idempotency = new InMemoryIdempotencyStore();
  const faultSession =
    options.session ??
    new FaultSession(options.seed ?? 42, options.rates);

  const faulted = wrapWithFaults(base, {
    ...options,
    session: faultSession,
  });

  if (options.enableCircuitBreaker === false) {
    return { provider: faulted, idempotency, faultSession };
  }

  const circuitBreaker = new CircuitBreakerProvider(faulted, {
    failureThreshold: options.circuitFailureThreshold ?? 4,
    cooldownMs: options.circuitCooldownMs ?? 2_000,
    fallback: faulted,
    onFallback: options.onCircuitFallback,
  });

  return {
    provider: circuitBreaker,
    idempotency,
    faultSession,
    circuitBreaker,
  };
}