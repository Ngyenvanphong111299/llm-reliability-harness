import { z } from "zod";
import type {
  ChatCompletionProvider,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ProviderError,
} from "../providers/types.js";
import { PROMPT_VERSION } from "../constants.js";
import { validateToolCalls } from "./toolValidation.js";
import type { JsonlLogger } from "../tracing/jsonlLogger.js";
import { classifyError } from "../tracing/errorClass.js";
import type { IdempotencyStore } from "./idempotency.js";

export interface PipelineOptions<T> {
  provider: ChatCompletionProvider;
  schema: z.ZodType<T>;
  maxRetries?: number;
  timeoutMs?: number;
  repairModel?: string;
  logger?: JsonlLogger;
  runId?: string;
  requestId?: string;
  promptVersion?: string;
  idempotencyKey?: string;
  idempotencyStore?: IdempotencyStore;
}

export interface PipelineResult<T> {
  data: T | null;
  raw: ChatCompletionResponse | null;
  attempts: number;
  success: boolean;
  errors: string[];
  totalLatencyMs: number;
  totalTokens: number;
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

function usageTotals(response: ChatCompletionResponse | null): number {
  return response?.usage?.total_tokens ?? 0;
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

async function logAttempt(
  options: PipelineOptions<unknown>,
  fields: {
    attempt: number;
    model: string;
    latencyMs: number;
    response: ChatCompletionResponse | null;
    errorClass?: string;
    finalOutcome?: "success" | "failure" | "in_progress";
    event: string;
    detail?: unknown;
  },
): Promise<void> {
  if (!options.logger) return;
  const requestId = options.requestId ?? options.runId ?? "unknown";
  await options.logger.log({
    request_id: requestId,
    prompt_version: options.promptVersion ?? PROMPT_VERSION,
    run_id: options.runId,
    attempt: fields.attempt,
    event: fields.event,
    model: fields.model,
    provider: options.provider.name,
    latency_ms: fields.latencyMs,
    prompt_tokens: fields.response?.usage?.prompt_tokens,
    completion_tokens: fields.response?.usage?.completion_tokens,
    total_tokens: fields.response?.usage?.total_tokens,
    error_class: fields.errorClass,
    retry_count: fields.attempt,
    final_outcome: fields.finalOutcome ?? "in_progress",
    detail: fields.detail,
  });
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
  let totalLatencyMs = 0;
  let totalTokens = 0;

  if (options.idempotencyKey && options.idempotencyStore) {
    const cached = await options.idempotencyStore.get(options.idempotencyKey);
    if (cached) {
      try {
        const data = JSON.parse(cached) as T;
        return {
          data,
          raw: null,
          attempts: 0,
          success: true,
          errors: [],
          totalLatencyMs: 0,
          totalTokens: 0,
        };
      } catch {
        /* ignore corrupt cache */
      }
    }
  }

  const messages = [...request.messages];

  for (attempt = 0; attempt <= maxRetries; attempt++) {
    const req: ChatCompletionRequest = {
      ...request,
      messages,
    };
    const attemptStart = Date.now();

    try {
      const response = await withTimeout(
        (signal) => options.provider.complete(req, signal),
        timeoutMs,
      );
      const latencyMs = Date.now() - attemptStart;
      totalLatencyMs += latencyMs;
      lastRaw = response;
      totalTokens += usageTotals(response);

      const toolResult = validateToolCalls(
        extractToolCalls(response),
        request.tools,
      );
      if (!toolResult.ok) {
        const errMsg = toolResult.errors.join("; ");
        errors.push(...toolResult.errors);
        await logAttempt(options, {
          attempt,
          model: response.model,
          latencyMs,
          response,
          errorClass: "tool_error",
          event: "validation_error",
          detail: toolResult.errors,
        });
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
            content: `Fix tool errors: ${errMsg}. Use only declared tools with valid JSON arguments.`,
          });
          await sleep(backoffMs(attempt));
          continue;
        }
        break;
      }

      if (toolResult.calls.length > 0) {
        await logAttempt(options, {
          attempt,
          model: response.model,
          latencyMs,
          response,
          event: "tool_calls_valid",
          finalOutcome: "success",
        });
        const data = toolResult.calls as unknown as T;
        if (options.idempotencyKey && options.idempotencyStore) {
          await options.idempotencyStore.set(
            options.idempotencyKey,
            JSON.stringify(data),
          );
        }
        return {
          data,
          raw: response,
          attempts: attempt + 1,
          success: true,
          errors,
          totalLatencyMs,
          totalTokens,
        };
      }

      const content = extractContent(response).trim();
      if (!content) {
        errors.push("Empty model response");
        await logAttempt(options, {
          attempt,
          model: response.model,
          latencyMs,
          response,
          errorClass: "empty_response",
          event: "validation_error",
        });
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
        await logAttempt(options, {
          attempt,
          model: response.model,
          latencyMs,
          response,
          errorClass: "invalid_json",
          event: "validation_error",
          detail: content.slice(0, 200),
        });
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
        const msg = validated.error.message;
        errors.push(msg);
        await logAttempt(options, {
          attempt,
          model: response.model,
          latencyMs,
          response,
          errorClass: "schema_validation",
          event: "validation_error",
          detail: msg,
        });
        if (attempt < maxRetries) {
          messages.push({
            role: "user",
            content: `Schema validation failed: ${msg}. Return corrected JSON.`,
          });
          await sleep(backoffMs(attempt));
          continue;
        }
        break;
      }

      await logAttempt(options, {
        attempt,
        model: response.model,
        latencyMs,
        response,
        event: "success",
        finalOutcome: "success",
      });

      if (options.idempotencyKey && options.idempotencyStore) {
        await options.idempotencyStore.set(
          options.idempotencyKey,
          JSON.stringify(validated.data),
        );
      }

      return {
        data: validated.data,
        raw: response,
        attempts: attempt + 1,
        success: true,
        errors,
        totalLatencyMs,
        totalTokens,
      };
    } catch (err) {
      const latencyMs = Date.now() - attemptStart;
      totalLatencyMs += latencyMs;
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(msg);
      const errorClass = classifyError(msg);
      await logAttempt(options, {
        attempt,
        model: request.model,
        latencyMs,
        response: lastRaw,
        errorClass,
        event: "provider_error",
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

  await logAttempt(options, {
    attempt,
    model: request.model,
    latencyMs: 0,
    response: lastRaw,
    errorClass: errors.length ? classifyError(errors[errors.length - 1]!) : "other",
    event: "pipeline_exhausted",
    finalOutcome: "failure",
    detail: errors,
  });

  return {
    data: null,
    raw: lastRaw,
    attempts: attempt + 1,
    success: false,
    errors,
    totalLatencyMs,
    totalTokens,
  };
}

export async function runNaiveCompletion(
  request: ChatCompletionRequest,
  provider: ChatCompletionProvider,
): Promise<PipelineResult<unknown>> {
  const start = Date.now();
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
        totalLatencyMs: Date.now() - start,
        totalTokens: usageTotals(raw),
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
      totalLatencyMs: Date.now() - start,
      totalTokens: usageTotals(raw),
    };
  } catch (err) {
    return {
      data: null,
      raw: null,
      attempts: 1,
      success: false,
      errors: [err instanceof Error ? err.message : String(err)],
      totalLatencyMs: Date.now() - start,
      totalTokens: 0,
    };
  }
}