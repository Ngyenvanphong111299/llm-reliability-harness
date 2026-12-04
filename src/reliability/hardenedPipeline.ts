import { z } from "zod";
import type {
  ChatCompletionProvider,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ProviderError,
} from "../providers/types.js";
import { validateToolCalls } from "./toolValidation.js";
import type { JsonlLogger } from "../tracing/jsonlLogger.js";

export interface PipelineOptions<T> {
  provider: ChatCompletionProvider;
  schema: z.ZodType<T>;
  maxRetries?: number;
  timeoutMs?: number;
  repairModel?: string;
  logger?: JsonlLogger;
  runId?: string;
}

export interface PipelineResult<T> {
  data: T | null;
  raw: ChatCompletionResponse | null;
  attempts: number;
  success: boolean;
  errors: string[];
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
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

function backoffMs(attempt: number, base = 100, cap = 5_000): number {
  const exp = Math.min(cap, base * 2 ** attempt);
  const jitter = Math.floor(Math.random() * exp * 0.25);
  return exp + jitter;
}

function isRetryable(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const pe = err as ProviderError;
  if (pe.retryable) return true;
  if (pe.status === 429 || (pe.status !== undefined && pe.status >= 500)) {
    return true;
  }
  if (pe.code === "TIMEOUT") return true;
  return false;
}

function extractContent(response: ChatCompletionResponse): string {
  return response.choices[0]?.message?.content ?? "";
}

function extractToolCalls(response: ChatCompletionResponse) {
  return response.choices[0]?.message?.tool_calls;
}

async function withTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error("Pipeline timeout")), timeoutMs);
  try {
    return await fn(ac.signal);
  } finally {
    clearTimeout(timer);
  }
}

export async function runHardenedPipeline<T>(
  request: ChatCompletionRequest,
  options: PipelineOptions<T>,
): Promise<PipelineResult<T>> {
  const maxRetries = options.maxRetries ?? 4;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const errors: string[] = [];
  let lastRaw: ChatCompletionResponse | null = null;
  let attempt = 0;

  const messages = [...request.messages];

  for (attempt = 0; attempt <= maxRetries; attempt++) {
    const req: ChatCompletionRequest = {
      ...request,
      messages,
    };

    try {
      const response = await withTimeout(
        (signal) => options.provider.complete(req, signal),
        timeoutMs,
      );
      lastRaw = response;

      const toolResult = validateToolCalls(
        extractToolCalls(response),
        request.tools,
      );
      if (!toolResult.ok) {
        errors.push(...toolResult.errors);
        if (attempt < maxRetries) {
          messages.push({
            role: "assistant",
            content: JSON.stringify({
              error: "invalid_tool_response",
              detail: toolResult.errors,
            }),
          });
          messages.push({
            role: "user",
            content: `Fix tool errors: ${toolResult.errors.join("; ")}. Use only declared tools with valid JSON arguments.`,
          });
          await sleep(backoffMs(attempt));
          continue;
        }
        break;
      }

      if (toolResult.calls.length > 0) {
        options.logger?.log({
          run_id: options.runId ?? "unknown",
          attempt,
          event: "tool_calls_valid",
          provider: options.provider.name,
          detail: toolResult.calls,
        });
        return {
          data: toolResult.calls as unknown as T,
          raw: response,
          attempts: attempt + 1,
          success: true,
          errors,
        };
      }

      const content = extractContent(response).trim();
      if (!content) {
        errors.push("Empty model response");
        if (attempt < maxRetries) {
          messages.push({
            role: "user",
            content: "Previous response was empty. Return valid JSON only.",
          });
          await sleep(backoffMs(attempt));
          continue;
        }
        break;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(content);
      } catch {
        errors.push("Invalid JSON in response");
        if (attempt < maxRetries) {
          messages.push({
            role: "user",
            content: `Repair invalid JSON. Output only valid JSON matching the schema. Broken payload was: ${content.slice(0, 200)}`,
          });
          await sleep(backoffMs(attempt));
          continue;
        }
        break;
      }

      const validated = options.schema.safeParse(parsed);
      if (!validated.success) {
        errors.push(validated.error.message);
        if (attempt < maxRetries) {
          messages.push({
            role: "user",
            content: `Schema validation failed: ${validated.error.message}. Return corrected JSON.`,
          });
          await sleep(backoffMs(attempt));
          continue;
        }
        break;
      }

      options.logger?.log({
        run_id: options.runId ?? "unknown",
        attempt,
        event: "success",
        provider: options.provider.name,
      });

      return {
        data: validated.data,
        raw: response,
        attempts: attempt + 1,
        success: true,
        errors,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(msg);
      options.logger?.log({
        run_id: options.runId ?? "unknown",
        attempt,
        event: "error",
        provider: options.provider.name,
        detail: msg,
      });

      if (attempt < maxRetries && isRetryable(err)) {
        await sleep(backoffMs(attempt));
        continue;
      }
      if (attempt < maxRetries) {
        await sleep(backoffMs(attempt));
        continue;
      }
      break;
    }
  }

  return {
    data: null,
    raw: lastRaw,
    attempts: attempt + 1,
    success: false,
    errors,
  };
}

export async function runNaiveCompletion(
  request: ChatCompletionRequest,
  provider: ChatCompletionProvider,
): Promise<PipelineResult<unknown>> {
  try {
    const raw = await provider.complete(request);
    const toolCalls = extractToolCalls(raw);
    if (toolCalls?.length) {
      const calls = toolCalls.map((tc) => ({
        name: tc.function.name,
        args: JSON.parse(tc.function.arguments) as unknown,
      }));
      return {
        data: calls,
        raw,
        attempts: 1,
        success: true,
        errors: [],
      };
    }
    const content = raw.choices[0]?.message?.content ?? "";
    const parsed = content ? JSON.parse(content) : null;
    return {
      data: parsed,
      raw,
      attempts: 1,
      success: true,
      errors: [],
    };
  } catch (err) {
    return {
      data: null,
      raw: null,
      attempts: 1,
      success: false,
      errors: [err instanceof Error ? err.message : String(err)],
    };
  }
}