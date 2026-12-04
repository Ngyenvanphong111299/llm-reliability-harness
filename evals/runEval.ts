import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { mockProvider } from "../src/providers/mockProvider.js";
import { MinimaxProvider } from "../src/providers/minimaxProvider.js";
import {
  type FaultRates,
} from "../src/providers/faultInjector.js";
import type { ChatCompletionProvider } from "../src/providers/types.js";
import { JsonlLogger, type TraceRecord } from "../src/tracing/jsonlLogger.js";
import { buildEvalProviderStack } from "../src/reliability/evalProviderStack.js";
import { runProductExtractionHardened, runProductExtractionNaive } from "../src/tasks/productExtraction.js";
import { runLeadResearchHardened, runLeadResearchNaive } from "../src/tasks/leadResearch.js";
import {
  runAgentToolsHardened,
  runAgentToolsNaive,
  searchCatalogTool,
  createDraftEmailTool,
} from "../src/tasks/agentTools.js";
import { productExtractionSchema, leadResearchSchema } from "../src/tasks/schemas.js";
import { z } from "zod";

interface EvalCase {
  id: string;
  task: "product_extraction" | "lead_research" | "agent_tools";
  prompt: string;
  expect_keys?: string[];
  tool?: string;
}

interface CasesFile {
  version: number;
  cases: EvalCase[];
}

interface RunMetrics {
  success: boolean;
  attempts: number;
  errors: string[];
  latencyMs: number;
  totalTokens: number;
}

interface LatencyPercentiles {
  p50: number;
  p95: number;
}

interface FaultStats {
  faultsCaught: number;
  faultsRecovered: number;
  unrecoveredFailures: number;
}

interface EvalReport {
  provider: string;
  repeats: number;
  faultRates: FaultRates;
  caseCount: number;
  timestamp: string;
  naive: {
    passRate: number;
    avgAttempts: number;
    latencyMs: LatencyPercentiles;
    tokens: LatencyPercentiles;
    runs: RunMetrics[];
  };
  hardened: {
    passRate: number;
    avgAttempts: number;
    latencyMs: LatencyPercentiles;
    tokens: LatencyPercentiles;
    faultStats: FaultStats;
    runs: RunMetrics[];
  };
  traceFile: string;
}

function parseArgs(): { provider: string; repeats: number; seed: number } {
  const args = process.argv.slice(2);
  let provider = "mock";
  let repeats = 3;
  let seed = 42;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--provider" && args[i + 1]) provider = args[++i]!;
    if (args[i] === "--repeats" && args[i + 1]) repeats = Number(args[++i]);
    if (args[i] === "--seed" && args[i + 1]) seed = Number(args[++i]);
  }
  return { provider, repeats, seed };
}

const defaultFaultRates: FaultRates = {
  timeout: 0.03,
  broken_json: 0.12,
  partial_json: 0.08,
  schema_drift: 0.1,
  malformed_tool_call: 0.06,
  hallucinated_tool: 0.05,
  rate_limit_429: 0.05,
  server_5xx: 0.04,
  empty_response: 0.06,
  slow_response: 0.1,
};

function getBaseProvider(name: string): ChatCompletionProvider {
  if (name === "minimax") return new MinimaxProvider();
  return mockProvider;
}

async function loadCases(): Promise<EvalCase[]> {
  const raw = await readFile(path.join("evals", "cases.json"), "utf8");
  const parsed = JSON.parse(raw) as CasesFile;
  return parsed.cases;
}

function checkCaseSuccess(
  c: EvalCase,
  data: unknown,
  success: boolean,
): boolean {
  if (!success || data == null) return false;
  if (c.task === "agent_tools") {
    const arr = data as Array<{ name: string }>;
    return arr.some((t) => t.name === c.tool);
  }
  if (c.expect_keys?.length && typeof data === "object") {
    return c.expect_keys.every((k) => k in (data as Record<string, unknown>));
  }
  return true;
}

async function runCaseHardened(
  c: EvalCase,
  provider: ChatCompletionProvider,
  logger: JsonlLogger,
  runId: string,
  idempotencyStore: ReturnType<typeof buildEvalProviderStack>["idempotency"],
): Promise<RunMetrics> {
  const opts = {
    provider,
    maxRetries: 4,
    timeoutMs: 10_000,
    logger,
    runId,
    requestId: runId,
    idempotencyKey: `eval:${runId}`,
    idempotencyStore,
  };

  if (c.task === "product_extraction") {
    const r = await runProductExtractionHardened(c.prompt, opts);
    const ok = checkCaseSuccess(c, r.data, r.success);
    return {
      success: ok,
      attempts: r.attempts,
      errors: r.errors,
      latencyMs: r.totalLatencyMs,
      totalTokens: r.totalTokens,
    };
  }
  if (c.task === "lead_research") {
    const r = await runLeadResearchHardened(c.prompt, opts);
    const ok = checkCaseSuccess(c, r.data, r.success);
    return {
      success: ok,
      attempts: r.attempts,
      errors: r.errors,
      latencyMs: r.totalLatencyMs,
      totalTokens: r.totalTokens,
    };
  }
  const tools =
    c.tool === "create_draft_email"
      ? [createDraftEmailTool, searchCatalogTool]
      : [searchCatalogTool, createDraftEmailTool];
  const r = await runAgentToolsHardened(c.prompt, tools, opts);
  const ok = checkCaseSuccess(c, r.data, r.success);
  return {
    success: ok,
    attempts: r.attempts,
    errors: r.errors,
    latencyMs: r.totalLatencyMs,
    totalTokens: r.totalTokens,
  };
}

async function runCaseNaive(
  c: EvalCase,
  provider: ChatCompletionProvider,
): Promise<RunMetrics> {
  try {
    if (c.task === "product_extraction") {
      const r = await runProductExtractionNaive(c.prompt, { provider });
      const parsed = productExtractionSchema.safeParse(r.data);
      const ok = parsed.success && checkCaseSuccess(c, parsed.data, true);
      return {
        success: ok,
        attempts: r.attempts,
        errors: r.errors,
        latencyMs: r.totalLatencyMs,
        totalTokens: r.totalTokens,
      };
    }
    if (c.task === "lead_research") {
      const r = await runLeadResearchNaive(c.prompt, { provider });
      const parsed = leadResearchSchema.safeParse(r.data);
      const ok = parsed.success && checkCaseSuccess(c, parsed.data, true);
      return {
        success: ok,
        attempts: r.attempts,
        errors: r.errors,
        latencyMs: r.totalLatencyMs,
        totalTokens: r.totalTokens,
      };
    }
    const tools =
      c.tool === "create_draft_email"
        ? [createDraftEmailTool, searchCatalogTool]
        : [searchCatalogTool, createDraftEmailTool];
    const r = await runAgentToolsNaive(c.prompt, tools, { provider });
    const schema = z.array(z.object({ name: z.string(), args: z.record(z.unknown()) }));
    let ok = false;
    if (r.success && r.data) {
      const parsed = schema.safeParse(r.data);
      ok = parsed.success && checkCaseSuccess(c, parsed.data, true);
    }
    return {
      success: ok,
      attempts: r.attempts,
      errors: r.errors,
      latencyMs: r.totalLatencyMs,
      totalTokens: r.totalTokens,
    };
  } catch (err) {
    return {
      success: false,
      attempts: 1,
      errors: [err instanceof Error ? err.message : String(err)],
      latencyMs: 0,
      totalTokens: 0,
    };
  }
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx]!;
}

function latencyStats(runs: RunMetrics[]): { latencyMs: LatencyPercentiles; tokens: LatencyPercentiles } {
  const lat = [...runs.map((r) => r.latencyMs)].sort((a, b) => a - b);
  const tok = [...runs.map((r) => r.totalTokens)].sort((a, b) => a - b);
  return {
    latencyMs: { p50: percentile(lat, 50), p95: percentile(lat, 95) },
    tokens: { p50: percentile(tok, 50), p95: percentile(tok, 95) },
  };
}

function aggregate(runs: RunMetrics[]): { passRate: number; avgAttempts: number } {
  const passRate = runs.filter((r) => r.success).length / runs.length;
  const avgAttempts = runs.reduce((s, r) => s + r.attempts, 0) / runs.length;
  return { passRate, avgAttempts };
}

function faultStatsFromTraces(
  traces: TraceRecord[],
  hardenedRuns: RunMetrics[],
): FaultStats {
  const byRequest = new Map<string, TraceRecord[]>();
  for (const t of traces) {
    const key = t.request_id;
    const arr = byRequest.get(key) ?? [];
    arr.push(t);
    byRequest.set(key, arr);
  }

  let faultsCaught = 0;
  let faultsRecovered = 0;
  for (const events of byRequest.values()) {
    const faultEvents = events.filter(
      (e) =>
        e.event === "validation_error" ||
        e.event === "provider_error",
    );
    faultsCaught += faultEvents.length;
    const final = events[events.length - 1];
    if (
      faultEvents.length > 0 &&
      (final?.final_outcome === "success" || final?.event === "success" || final?.event === "tool_calls_valid")
    ) {
      faultsRecovered += 1;
    }
  }

  const unrecoveredFailures = hardenedRuns.filter((r) => !r.success).length;

  return { faultsCaught, faultsRecovered, unrecoveredFailures };
}

async function loadTraceRecords(filePath: string): Promise<TraceRecord[]> {
  const text = await readFile(filePath, "utf8");
  return text
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as TraceRecord);
}

function toMarkdown(report: EvalReport): string {
  const n = report.naive;
  const h = report.hardened;
  return `# Eval report (${report.provider})

- **Cases:** ${report.caseCount}
- **Repeats:** ${report.repeats}
- **Total runs per mode:** ${report.caseCount * report.repeats}
- **Timestamp:** ${report.timestamp}
- **Trace file:** \`${report.traceFile}\`

## Results

| Mode | Success rate | Avg attempts | Latency p50 (ms) | Latency p95 (ms) | Tokens p50 | Tokens p95 |
|------|--------------|--------------|------------------|------------------|------------|------------|
| Naive | ${(n.passRate * 100).toFixed(1)}% | ${n.avgAttempts.toFixed(2)} | ${n.latencyMs.p50} | ${n.latencyMs.p95} | ${n.tokens.p50} | ${n.tokens.p95} |
| Hardened | ${(h.passRate * 100).toFixed(1)}% | ${h.avgAttempts.toFixed(2)} | ${h.latencyMs.p50} | ${h.latencyMs.p95} | ${h.tokens.p50} | ${h.tokens.p95} |

## Hardened pipeline fault handling

| Metric | Value |
|--------|-------|
| Faults caught (validation + provider errors in traces) | ${h.faultStats.faultsCaught} |
| Runs recovered after ≥1 fault event | ${h.faultStats.faultsRecovered} |
| Unrecovered failures | ${h.faultStats.unrecoveredFailures} |

## Fault injection rates

\`\`\`json
${JSON.stringify(report.faultRates, null, 2)}
\`\`\`
`;
}

async function main(): Promise<void> {
  const { provider: providerName, repeats, seed } = parseArgs();
  const cases = await loadCases();
  const outDir = path.join("evals", "results");
  await mkdir(outDir, { recursive: true });
  await mkdir(path.join(outDir, "traces"), { recursive: true });

  const base = getBaseProvider(providerName);
  const faultRates =
    providerName === "mock"
      ? defaultFaultRates
      : {
          slow_response: 0.05,
          rate_limit_429: 0.02,
          server_5xx: 0.02,
          broken_json: 0.05,
        };

  const { provider: faulted, idempotency } = buildEvalProviderStack(base, {
    rates: faultRates,
    seed,
    slowResponseMs: 50,
    timeoutMs: 5,
    enableCircuitBreaker: true,
  });

  const naiveRuns: RunMetrics[] = [];
  const hardenedRuns: RunMetrics[] = [];
  const traceBasename = `trace-${providerName}-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`;
  const logger = new JsonlLogger(path.join(outDir, "traces"), traceBasename);

  for (let rep = 0; rep < repeats; rep++) {
    for (const c of cases) {
      const runId = `${c.id}-r${rep}`;
      naiveRuns.push(await runCaseNaive(c, faulted));
      hardenedRuns.push(await runCaseHardened(c, faulted, logger, runId, idempotency));
    }
  }

  const naiveAgg = aggregate(naiveRuns);
  const hardenedAgg = aggregate(hardenedRuns);
  const naiveLat = latencyStats(naiveRuns);
  const hardenedLat = latencyStats(hardenedRuns);
  const traces = await loadTraceRecords(logger.getPath());
  const faultStats = faultStatsFromTraces(traces, hardenedRuns);

  const report: EvalReport = {
    provider: providerName,
    repeats,
    faultRates,
    caseCount: cases.length,
    timestamp: new Date().toISOString(),
    naive: { ...naiveAgg, ...naiveLat, runs: naiveRuns },
    hardened: { ...hardenedAgg, ...hardenedLat, faultStats, runs: hardenedRuns },
    traceFile: logger.getPath(),
  };

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const jsonPath = path.join(outDir, `eval-${providerName}-${stamp}.json`);
  const mdPath = path.join(outDir, `eval-${providerName}-${stamp}.md`);

  await writeFile(jsonPath, JSON.stringify(report, null, 2));
  await writeFile(mdPath, toMarkdown(report));

  console.log(`Wrote ${jsonPath}`);
  console.log(`Naive pass rate: ${(naiveAgg.passRate * 100).toFixed(1)}%`);
  console.log(`Hardened pass rate: ${(hardenedAgg.passRate * 100).toFixed(1)}%`);
  console.log(`Faults caught: ${faultStats.faultsCaught}, recovered runs: ${faultStats.faultsRecovered}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});