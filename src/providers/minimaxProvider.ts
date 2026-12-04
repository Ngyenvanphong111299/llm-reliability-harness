import type {
  ChatCompletionProvider,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ProviderError,
} from "./types.js";

function getEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    const err = new Error(`Missing required env: ${name}`) as ProviderError;
    err.code = "MISSING_ENV";
    throw err;
  }
  return v;
}

export class MinimaxProvider implements ChatCompletionProvider {
  readonly name = "minimax";

  async complete(
    request: ChatCompletionRequest,
    signal?: AbortSignal,
  ): Promise<ChatCompletionResponse> {
    const baseUrl = getEnv("MINIMAX_BASE_URL").replace(/\/$/, "");
    const apiKey = getEnv("MINIMAX_API_KEY");
    const model = process.env.MINIMAX_MODEL ?? request.model;

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ ...request, model }),
      signal,
    });

    if (!res.ok) {
      const body = await res.text();
      const err = new Error(
        `Minimax API error ${res.status}: ${body.slice(0, 500)}`,
      ) as ProviderError;
      err.status = res.status;
      err.retryable = res.status === 429 || res.status >= 500;
      throw err;
    }

    return (await res.json()) as ChatCompletionResponse;
  }
}

export const minimaxProvider = new MinimaxProvider();