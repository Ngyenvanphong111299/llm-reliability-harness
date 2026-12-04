import type {
  ChatCompletionProvider,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ProviderError,
} from "./types.js";

export type FaultType =
  | "timeout"
  | "broken_json"
  | "partial_json"
  | "schema_drift"
  | "malformed_tool_call"
  | "hallucinated_tool"
  | "rate_limit_429"
  | "server_5xx"
  | "empty_response"
  | "slow_response";

export interface FaultRates {
  timeout?: number;
  broken_json?: number;
  partial_json?: number;
  schema_drift?: number;
  malformed_tool_call?: number;
  hallucinated_tool?: number;
  rate_limit_429?: number;
  server_5xx?: number;
  empty_response?: number;
  slow_response?: number;
}

export interface FaultInjectorOptions {
  rates: FaultRates;
  seed?: number;
  slowResponseMs?: number;
  timeoutMs?: number;
}

/** Mulberry32 PRNG */
export function createRng(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function pickFault(rng: () => number, rates: FaultRates): FaultType | null {
  const entries = Object.entries(rates).filter(
    ([, v]) => (v ?? 0) > 0,
  ) as [FaultType, number][];
  for (const [fault, rate] of entries) {
    if (rng() < rate) return fault;
  }
  return null;
}

function withFaultResponse(
  base: ChatCompletionResponse,
  fault: FaultType,
): ChatCompletionResponse {
  const choice = base.choices[0];
  if (!choice) return base;

  switch (fault) {
    case "broken_json":
      return {
        ...base,
        choices: [
          {
            ...choice,
            message: {
              ...choice.message,
              content: '{"sku": "X", broken',
            },
          },
        ],
      };
    case "partial_json":
      return {
        ...base,
        choices: [
          {
            ...choice,
            message: {
              ...choice.message,
              content: '{"sku": "PARTIAL"',
            },
          },
        ],
      };
    case "schema_drift":
      return {
        ...base,
        choices: [
          {
            ...choice,
            message: {
              ...choice.message,
              content: JSON.stringify({
                sku_id: "DRIFT",
                title: "wrong keys",
              }),
            },
          },
        ],
      };
    case "malformed_tool_call":
      return {
        ...base,
        choices: [
          {
            ...choice,
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "call_bad",
                  type: "function",
                  function: {
                    name: "search_catalog",
                    arguments: "{not json",
                  },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      };
    case "hallucinated_tool":
      return {
        ...base,
        choices: [
          {
            ...choice,
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "call_fake",
                  type: "function",
                  function: {
                    name: "delete_everything",
                    arguments: "{}",
                  },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      };
    case "empty_response":
      return {
        ...base,
        choices: [
          {
            ...choice,
            message: { role: "assistant", content: "" },
            finish_reason: "stop",
          },
        ],
      };
    default:
      return base;
  }
}

export class FaultInjectingProvider implements ChatCompletionProvider {
  readonly name: string;
  private rng: () => number;
  private attempt = 0;

  constructor(
    private inner: ChatCompletionProvider,
    private options: FaultInjectorOptions,
  ) {
    this.name = `fault:${inner.name}`;
    this.rng = createRng(options.seed ?? 42);
  }

  async complete(
    request: ChatCompletionRequest,
    signal?: AbortSignal,
  ): Promise<ChatCompletionResponse> {
    this.attempt += 1;
    const fault = pickFault(this.rng, this.options.rates);

    if (fault === "timeout") {
      const ms = this.options.timeoutMs ?? 60_000;
      await new Promise((_, reject) => {
        const t = setTimeout(() => {
          const err = new Error(`Injected timeout after ${ms}ms`) as ProviderError;
          err.code = "TIMEOUT";
          err.retryable = true;
          reject(err);
        }, 5);
        signal?.addEventListener("abort", () => {
          clearTimeout(t);
          reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        });
      });
    }

    if (fault === "rate_limit_429") {
      const err = new Error("Injected rate limit") as ProviderError;
      err.status = 429;
      err.retryable = true;
      throw err;
    }

    if (fault === "server_5xx") {
      const err = new Error("Injected server error") as ProviderError;
      err.status = 503;
      err.retryable = true;
      throw err;
    }

    if (fault === "slow_response") {
      const delay = this.options.slowResponseMs ?? 200;
      await new Promise((r) => setTimeout(r, delay));
    }

    const response = await this.inner.complete(request, signal);

    if (!fault) return response;

    if (
      fault === "broken_json" ||
      fault === "partial_json" ||
      fault === "schema_drift" ||
      fault === "malformed_tool_call" ||
      fault === "hallucinated_tool" ||
      fault === "empty_response"
    ) {
      return withFaultResponse(response, fault);
    }

    return response;
  }

  getAttemptCount(): number {
    return this.attempt;
  }
}

export function wrapWithFaults(
  inner: ChatCompletionProvider,
  options: FaultInjectorOptions,
): FaultInjectingProvider {
  return new FaultInjectingProvider(inner, options);
}