import type {
  ChatCompletionProvider,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ProviderError,
} from "./types.js";
import { FaultSession } from "./faultSession.js";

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
  session?: FaultSession;
  slowResponseMs?: number;
  /** How long the injected timeout fault blocks (must exceed pipeline deadline). */
  timeoutHangMs?: number;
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

function schemaDriftPayload(request: ChatCompletionRequest): string {
  const task = request.metadata?.task_type;
  if (task === "lead_research") {
    return JSON.stringify({
      company: "WRONG_KEY",
      website: "drift.example",
      headcount: "100",
    });
  }
  if (task === "agent_tools") {
    return JSON.stringify({ tool: "wrong_shape", params: [] });
  }
  return JSON.stringify({
    sku_id: "DRIFT",
    title: "wrong keys",
    price: "not-a-number",
  });
}

function withFaultResponse(
  base: ChatCompletionResponse,
  fault: FaultType,
  request: ChatCompletionRequest,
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
              content: schemaDriftPayload(request),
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

function sleepMs(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });
}

export class FaultInjectingProvider implements ChatCompletionProvider {
  readonly name: string;
  private session: FaultSession;

  constructor(
    private inner: ChatCompletionProvider,
    private options: FaultInjectorOptions,
  ) {
    this.name = `fault:${inner.name}`;
    this.session =
      options.session ??
      new FaultSession(options.seed ?? 42, options.rates);
  }

  getSession(): FaultSession {
    return this.session;
  }

  async complete(
    request: ChatCompletionRequest,
    signal?: AbortSignal,
  ): Promise<ChatCompletionResponse> {
    let fault = this.session.nextFault();
    if (
      fault &&
      (fault === "malformed_tool_call" || fault === "hallucinated_tool") &&
      !request.tools?.length
    ) {
      fault = null;
    }

    if (fault === "timeout") {
      const hang = this.options.timeoutHangMs ?? 60_000;
      try {
        await sleepMs(hang, signal);
      } catch (err) {
        const pe = (err instanceof Error ? err : new Error(String(err))) as ProviderError;
        if (!pe.code) pe.code = "TIMEOUT";
        pe.retryable = true;
        throw pe;
      }
      const err = new Error(`Injected timeout hang ${hang}ms`) as ProviderError;
      err.code = "TIMEOUT";
      err.retryable = true;
      throw err;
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
      await sleepMs(delay, signal);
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
      return withFaultResponse(response, fault, request);
    }

    return response;
  }
}

export function wrapWithFaults(
  inner: ChatCompletionProvider,
  options: FaultInjectorOptions,
): FaultInjectingProvider {
  return new FaultInjectingProvider(inner, options);
}