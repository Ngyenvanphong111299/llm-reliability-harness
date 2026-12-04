import type {
  ChatCompletionProvider,
  ChatCompletionRequest,
  ChatCompletionResponse,
} from "../providers/types.js";

export interface CircuitBreakerOptions {
  failureThreshold: number;
  cooldownMs: number;
  fallback?: ChatCompletionProvider;
  onFallback?: () => void;
}

type State = "closed" | "open" | "half_open";

export class CircuitBreakerProvider implements ChatCompletionProvider {
  readonly name: string;
  private state: State = "closed";
  private failures = 0;
  private openedAt = 0;
  private fallbackCalls = 0;

  constructor(
    private primary: ChatCompletionProvider,
    private options: CircuitBreakerOptions,
  ) {
    this.name = `circuit:${primary.name}`;
  }

  private onSuccess(): void {
    this.failures = 0;
    this.state = "closed";
  }

  private onFailure(): void {
    this.failures += 1;
    if (this.failures >= this.options.failureThreshold) {
      this.state = "open";
      this.openedAt = Date.now();
    }
  }

  private maybeHalfOpen(): void {
    if (
      this.state === "open" &&
      Date.now() - this.openedAt >= this.options.cooldownMs
    ) {
      this.state = "half_open";
    }
  }

  async complete(
    request: ChatCompletionRequest,
    signal?: AbortSignal,
  ): Promise<ChatCompletionResponse> {
    this.maybeHalfOpen();

    if (this.state === "open" && this.options.fallback) {
      this.fallbackCalls += 1;
      this.options.onFallback?.();
      return this.options.fallback.complete(request, signal);
    }

    try {
      const res = await this.primary.complete(request, signal);
      this.onSuccess();
      return res;
    } catch (err) {
      this.onFailure();
      throw err;
    }
  }

  getState(): State {
    return this.state;
  }

  getFallbackCallCount(): number {
    return this.fallbackCalls;
  }
}