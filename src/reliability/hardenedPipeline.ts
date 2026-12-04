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
import { isRetryableProviderError } from "./retryPolicy.js";
import { parseModelJson } from "./jsonExtract.js";
import {
  getOriginalUserInput,
  withOriginalInputRepair,
} from "./originalInput.js";

export interface ToolSemanticChecker {
  (calls: Array<{ name: string; args: unknown }>): {
    ok: boolean;
    error?: string;
  };
}

export interface PipelineOptions<T> {
  provider: ChatCompletionProvider;
  schema: z.ZodType<T>;
  maxRetries?: number;
  /** Per provider call timeout (ms). */
  attemptTimeoutMs?: number;
  /** @deprecated use attemptTimeoutMs */
  timeoutMs?: number;
  /** If set, switch to this model name on repair attempts (attempt > 0). */
  repairModel?: string;
  logger?: JsonlLogger;
  runId?: string;
  requestId?: string;
  promptVersion?: string;
  idempotencyKey?: string;
  idempotencyStore?: IdempotencyStore;
  toolSemanticCheck?: ToolSemanticChecker;
}

export interface PipelineResult<T> {
  data: T | null;
  raw: ChatCompletionResponse | null;
  attempts: number;
  success: boolean;
  errors: string[];
  totalLatencyMs: number;
  totalTokens: number;
  repairAttempts: number;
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

export function backoffMs(attempt: number, base = 100, cap = 5_000): number {
  const exp = Math.min(cap, base * 2 ** attempt);
  const jitter = Math.floor(Math.random() * exp * 0.25);
  return exp + jitter;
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

async function withAttemptTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const ac = new AbortController();
  const timer = setTimeout(
    () => ac.abort(new Error("Pipeline timeout")),
    timeoutMs,
  );
  try {
    return await fn(ac.signal);
  } catch (err) {
    if (ac.signal.aborted) {
      const pe = (err instanceof Error ? err : new Error(String(err))) as ProviderError;
      pe.code = pe.code ?? "TIMEOUT";
      pe.retryable = true;
      throw pe;
    }
    throw err;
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
  const attemptTimeoutMs =
    options.attemptTimeoutMs ?? options.timeoutMs ?? 30_000;
  const errors: string[] = [];
  let lastRaw: ChatCompletionResponse | null = null;
  let attempt = 0;
  let totalLatencyMs = 0;
  let totalTokens = 0;
  let repairAttempts = 0;
  let semanticRepromptCount = 0;
  const maxSemanticReprompts = 2;
  const originalUserInput = getOriginalUserInput(request.messages);
  const repairUser = (instruction: string) =>
    withOriginalInputRepair(originalUserInput, instruction);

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
          repairAttempts: 0,
        };
      } catch {
        /* ignore */
      }
    }
  }

  const messages = [...request.messages];

  for (attempt = 0; attempt <= maxRetries; attempt++) {
    const repairPass = attempt > 0;
    if (repairPass) repairAttempts += 1;

    const modelForAttempt =
      repairPass && options.repairModel
        ? options.repairModel
        : request.model;

    const req: ChatCompletionRequest = {
      ...request,
      model: modelForAttempt,
      messages,
    };
    const attemptStart = Date.now();

    try {
      const response = await withAttemptTimeout(
        (signal) => options.provider.complete(req, signal),
        attemptTimeoutMs,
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
            content: repairUser(
              `Fix tool errors: ${errMsg}. Use only declared tools with valid JSON arguments.`,
            ),
          });
          await sleep(backoffMs(attempt));
          continue;
        }
        break;
      }

      if (toolResult.calls.length > 0) {
        if (options.toolSemanticCheck) {
          const sem = options.toolSemanticCheck(toolResult.calls);
          if (
            !sem.ok &&
            semanticRepromptCount < maxSemanticReprompts &&
            attempt < maxRetries
          ) {
            semanticRepromptCount += 1;
            errors.push(sem.error ?? "Tool semantic mismatch");
            await logAttempt(options, {
              attempt,
              model: response.model,
              latencyMs,
              response,
              errorClass: "tool_semantic",
              event: "validation_error",
              detail: sem.error,
            });
            messages.push({
              role: "user",
              content: repairUser(
                `${sem.error} Call the correct tool with matching arguments.`,
              ),
            });
            await sleep(backoffMs(attempt));
            continue;
          }
          if (!sem.ok) {
            errors.push(sem.error ?? "Tool semantic mismatch");
            break;
          }
        }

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
          repairAttempts,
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
            content: repairUser(
              "Previous response was empty. Return valid JSON only.",
            ),
          });
          await sleep(backoffMs(attempt));
          continue;
        }
        break;
      }

      let parsed: unknown;
      try {
        parsed = parseModelJson(content);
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
            content: repairUser(
              `Repair invalid JSON. Output only valid JSON matching the schema. Broken payload was: ${content.slice(0, 200)}`,
            ),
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
            content: repairUser(
              `Schema validation failed: ${msg}. Return corrected JSON.`,
            ),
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
        repairAttempts,
      };
    } catch (err) {
      const latencyMs = Date.now() - attemptStart;
      totalLatencyMs += latencyMs;
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(msg);
      const errorClass = classifyError(msg);
      await logAttempt(options, {
        attempt,
        model: modelForAttempt,
        latencyMs,
        response: lastRaw,
        errorClass,
        event: "provider_error",
        detail: msg,
      });

      if (attempt < maxRetries && isRetryableProviderError(err)) {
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
    errorClass: errors.length
      ? classifyError(errors[errors.length - 1]!)
      : "other",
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
    repairAttempts,
  };
}

export async function runNaiveCompletion(
  request: ChatCompletionRequest,
  provider: ChatCompletionProvider,
  attemptTimeoutMs?: number,
): Promise<PipelineResult<unknown>> {
  const start = Date.now();
  try {
    const raw = attemptTimeoutMs
      ? await withAttemptTimeout(
          (signal) => provider.complete(request, signal),
          attemptTimeoutMs,
        )
      : await provider.complete(request);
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
        repairAttempts: 0,
      };
    }
    const content = raw.choices[0]?.message?.content ?? "";
    const parsed = content ? parseModelJson(content) : null;
    return {
      data: parsed,
      raw,
      attempts: 1,
      success: true,
      errors: [],
      totalLatencyMs: Date.now() - start,
      totalTokens: usageTotals(raw),
      repairAttempts: 0,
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
      repairAttempts: 0,
    };
  }
}