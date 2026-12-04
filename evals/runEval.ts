import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { mockProvider } from "../src/providers/mockProvider.js";
import { MinimaxProvider } from "../src/providers/minimaxProvider.js";
import { type FaultRates } from "../src/providers/faultInjector.js";
import type { ChatCompletionProvider } from "../src/providers/types.js";
import { JsonlLogger, type TraceRecord } from "../src/tracing/jsonlLogger.js";
import { buildEvalProviderStack } from "../src/reliability/evalProviderStack.js";
import { deriveCaseSeed } from "../src/providers/faultSession.js";
import { runProductExtractionHardened, runProductExtractionNaive } from "../src/tasks/productExtraction.js";
import { runLeadResearchHardened, runLeadResearchNaive } from "../src/tasks/leadResearch.js";
import {
  runAgentToolsHardened,
  runAgentToolsNaive,
  searchCatalogTool,
  createDraftEmailTool,
} from "../src/tasks/agentTools.js";
import { GOLD_CASES, type EvalCase } from "./goldCases.js";
import { scoreCase } from "./scoring.js";

async function mockBaselineOutput(
  c: EvalCase,
  base: ChatCompletionProvider,
): Promise<unknown> {
  if (c.task === "product_extraction") {
    const r = await runProductExtractionNaive(c.prompt, { provider: base });
    return r.data;
  }
  if (c.task === "lead_research") {
    const r = await runLeadResearchNaive(c.prompt, { provider: base });
    return r.data;
  }
  const r = await runAgentToolsNaive(c.prompt, [searchCatalogTool, createDraftEmailTool], {
    provider: base,
  });
  return r.data;
}

function scoreForEval(
  providerName: string,
  c: EvalCase,
  data: unknown,
  pipelineOk: boolean,
  mockGold?: unknown,
): boolean {
  if (providerName === "mock" && mockGold != null) {
    if (c.task === "agent_tools") {
      const baseline = mockGold as Array<{ name: string; args: Record<string, unknown> }>;
      const call = baseline[0];
      return scoreCase(
        {
          ...c,
          expected_tool: call?.name ?? c.expected_tool,
          gold_args: call?.args,
        },
        data,
        pipelineOk,
      );
    }
    return scoreCase({ ...c, gold: mockGold as Record<string, unknown> }, data, pipelineOk);
  }
  return scoreCase(c, data, pipelineOk);
}

interface RunMetrics {
  success: boolean;
  attempts: number;
  errors: string[];
  latencyMs: number;
  totalTokens: number;
  circuitFallbackCalls: number;
}

interface LatencyPercentiles {
  p50: number;
  p95: number;
}

interface FaultStats {
  faultsCaught: number;
  faultsRecovered: number;
  unrecoveredFailures: number;
  circuitFallbackCalls: number;
  timeoutEvents: number;
}

interface PairwiseStats {
  bothPass: number;
  bothFail: number;
  recovered: number;
  regressed: number;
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
  perTask: {
    naive: Record<TaskBucket, { runs: number; pass: number; passRate: number; avgAttempts: number; totalTokens: number }>;
    hardened: Record<TaskBucket, { runs: number; pass: number; passRate: number; avgAttempts: number; totalTokens: number }>;
  };
  pairwise: PairwiseStats;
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

function liveAttemptTimeoutMs(providerName: string): number {
  return providerName === "minimax" ? 30_000 : 4_000;
}

function makeStack(
  base: ChatCompletionProvider,
  faultRates: FaultRates,
  caseSeed: number,
  timeoutHangMs: number,
  onCircuitFallback?: () => void,
) {
  return buildEvalProviderStack(base, {
    rates: faultRates,
    seed: caseSeed,
    slowResponseMs: 50,
    timeoutHangMs,
    enableCircuitBreaker: true,
    circuitFailureThreshold: 4,
    circuitCooldownMs: 2_000,
    onCircuitFallback,
  });
}

type TaskBucket = EvalCase["task"];

function taskStats(
  runs: RunMetrics[],
  cases: EvalCase[],
): Record<
  TaskBucket,
  { runs: number; pass: number; avgAttempts: number; tokens: number }
> {
  const buckets: Record<TaskBucket, { runs: number; pass: number; attempts: number; tokens: number }> = {
    product_extraction: { runs: 0, pass: 0, attempts: 0, tokens: 0 },
    lead_research: { runs: 0, pass: 0, attempts: 0, tokens: 0 },
    agent_tools: { runs: 0, pass: 0, attempts: 0, tokens: 0 },
  };
  runs.forEach((run, i) => {
    const caseIdx = i % cases.length;
    const task = cases[caseIdx]!.task;
    const b = buckets[task];
    b.runs += 1;
    if (run.success) b.pass += 1;
    b.attempts += run.attempts;
    b.tokens += run.totalTokens;
  });
  return Object.fromEntries(
    Object.entries(buckets).map(([task, b]) => [
      task,
      {
        runs: b.runs,
        pass: b.pass,
        avgAttempts: b.runs ? b.attempts / b.runs : 0,
        tokens: b.tokens,
      },
    ]),
  ) as Record<TaskBucket, { runs: number; pass: number; avgAttempts: number; tokens: number }>;
}

async function runCaseHardened(
  c: EvalCase,
  stack: ReturnType<typeof makeStack>,
  logger: JsonlLogger,
  runId: string,
  providerName: string,
  mockGold?: unknown,
): Promise<RunMetrics> {
  const fbBefore = stack.circuitBreaker?.getFallbackCallCount() ?? 0;
  const opts = {
    provider: stack.provider,
    maxRetries: 4,
    attemptTimeoutMs: liveAttemptTimeoutMs(providerName),
    logger,
    runId,
    requestId: runId,
    idempotencyKey: `eval:${runId}`,
    idempotencyStore: stack.idempotency,
  };

  let r;
  if (c.task === "product_extraction") {
    r = await runProductExtractionHardened(c.prompt, opts);
  } else if (c.task === "lead_research") {
    r = await runLeadResearchHardened(c.prompt, opts);
  } else {
    const tools = [searchCatalogTool, createDraftEmailTool];
    r = await runAgentToolsHardened(c.prompt, tools, opts);
  }

  const ok = scoreForEval(providerName, c, r.data, r.success, mockGold);
  const fbAfter = stack.circuitBreaker?.getFallbackCallCount() ?? 0;
  return {
    success: ok,
    attempts: r.attempts,
    errors: r.errors,
    latencyMs: r.totalLatencyMs,
    totalTokens: r.totalTokens,
    circuitFallbackCalls: fbAfter - fbBefore,
  };
}

async function runCaseNaive(
  c: EvalCase,
  stack: ReturnType<typeof makeStack>,
  providerName: string,
  mockGold?: unknown,
): Promise<RunMetrics> {
  const provider = stack.provider;
  const attemptTimeoutMs = liveAttemptTimeoutMs(providerName);
  let r;
  if (c.task === "product_extraction") {
    r = await runProductExtractionNaive(c.prompt, { provider, attemptTimeoutMs });
  } else if (c.task === "lead_research") {
    r = await runLeadResearchNaive(c.prompt, { provider, attemptTimeoutMs });
  } else {
    r = await runAgentToolsNaive(c.prompt, [searchCatalogTool, createDraftEmailTool], {
      provider,
      attemptTimeoutMs,
    });
  }
  const ok = scoreForEval(providerName, c, r.data, r.success, mockGold);
  return {
    success: ok,
    attempts: r.attempts,
    errors: r.errors,
    latencyMs: r.totalLatencyMs,
    totalTokens: r.totalTokens,
    circuitFallbackCalls: 0,
  };
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx]!;
}

function latencyStats(runs: RunMetrics[]): {
  latencyMs: LatencyPercentiles;
  tokens: LatencyPercentiles;
} {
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
    const arr = byRequest.get(t.request_id) ?? [];
    arr.push(t);
    byRequest.set(t.request_id, arr);
  }

  let faultsCaught = 0;
  let faultsRecovered = 0;
  for (const events of byRequest.values()) {
    const hadCircuitFallback = events.some((e) => e.event === "circuit_fallback");
    const faultEvents = events.filter(
      (e) =>
        e.event === "validation_error" || e.event === "provider_error",
    );
    faultsCaught += faultEvents.length;
    const final = events[events.length - 1];
    const success =
      final?.final_outcome === "success" ||
      final?.event === "success" ||
      final?.event === "tool_calls_valid";
    if (
      faultEvents.length > 0 &&
      success &&
      !hadCircuitFallback
    ) {
      faultsRecovered += 1;
    }
  }

  const circuitFallbackCalls = hardenedRuns.reduce(
    (s, r) => s + r.circuitFallbackCalls,
    0,
  );

  const timeoutEvents = traces.filter(
    (t) => t.error_class === "timeout" || /timeout|aborted/i.test(String(t.detail ?? "")),
  ).length;

  return {
    faultsCaught,
    faultsRecovered,
    unrecoveredFailures: hardenedRuns.filter((r) => !r.success).length,
    circuitFallbackCalls,
    timeoutEvents,
  };
}

function pairwiseStats(
  naiveRuns: RunMetrics[],
  hardenedRuns: RunMetrics[],
): PairwiseStats {
  const stats: PairwiseStats = {
    bothPass: 0,
    bothFail: 0,
    recovered: 0,
    regressed: 0,
  };
  for (let i = 0; i < naiveRuns.length; i++) {
    const n = naiveRuns[i]!.success;
    const h = hardenedRuns[i]!.success;
    if (n && h) stats.bothPass += 1;
    else if (!n && !h) stats.bothFail += 1;
    else if (!n && h) stats.recovered += 1;
    else stats.regressed += 1;
  }
  return stats;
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
| Runs recovered after ≥1 fault (excludes circuit-fallback wins) | ${h.faultStats.faultsRecovered} |
| Unrecovered failures | ${h.faultStats.unrecoveredFailures} |
| Circuit breaker fallback provider calls | ${h.faultStats.circuitFallbackCalls} |
| Timeout-related trace events | ${h.faultStats.timeoutEvents} |

## Pairwise (naive vs hardened, same case/repeat)

| Outcome | Count |
|---------|-------|
| Both pass | ${report.pairwise.bothPass} |
| Both fail | ${report.pairwise.bothFail} |
| Recovered (naive fail → hardened pass) | ${report.pairwise.recovered} |
| Regressed (naive pass → hardened fail) | ${report.pairwise.regressed} |

## Per-task success rate

| Task | Naive | Hardened |
|------|-------|----------|
| product_extraction | ${(report.perTask.naive.product_extraction.passRate * 100).toFixed(1)}% (${report.perTask.naive.product_extraction.pass}/${report.perTask.naive.product_extraction.runs}) | ${(report.perTask.hardened.product_extraction.passRate * 100).toFixed(1)}% (${report.perTask.hardened.product_extraction.pass}/${report.perTask.hardened.product_extraction.runs}) |
| lead_research | ${(report.perTask.naive.lead_research.passRate * 100).toFixed(1)}% | ${(report.perTask.hardened.lead_research.passRate * 100).toFixed(1)}% |
| agent_tools | ${(report.perTask.naive.agent_tools.passRate * 100).toFixed(1)}% | ${(report.perTask.hardened.agent_tools.passRate * 100).toFixed(1)}% |

## Fault injection rates

\`\`\`json
${JSON.stringify(report.faultRates, null, 2)}
\`\`\`
`;
}

function formatPerTask(
  raw: ReturnType<typeof taskStats>,
): Record<TaskBucket, { runs: number; pass: number; passRate: number; avgAttempts: number; totalTokens: number }> {
  return Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [
      k,
      {
        runs: v.runs,
        pass: v.pass,
        passRate: v.runs ? v.pass / v.runs : 0,
        avgAttempts: v.avgAttempts,
        totalTokens: v.tokens,
      },
    ]),
  ) as Record<TaskBucket, { runs: number; pass: number; passRate: number; avgAttempts: number; totalTokens: number }>;
}

async function syncCasesJson(): Promise<void> {
  await writeFile(
    path.join("evals", "cases.json"),
    JSON.stringify({ version: 2, cases: GOLD_CASES }, null, 2),
  );
}

async function main(): Promise<void> {
  const { provider: providerName, repeats, seed } = parseArgs();
  const cases = GOLD_CASES;
  await syncCasesJson();

  const outDir = path.join("evals", "results");
  await mkdir(outDir, { recursive: true });
  await mkdir(path.join(outDir, "traces"), { recursive: true });

  const base = getBaseProvider(providerName);
  const mockGoldByCase = new Map<string, unknown>();
  if (providerName === "mock") {
    for (const c of cases) {
      mockGoldByCase.set(c.id, await mockBaselineOutput(c, base));
    }
  }
  const faultRates =
    providerName === "mock"
      ? defaultFaultRates
      : {
          slow_response: 0.05,
          rate_limit_429: 0.02,
          server_5xx: 0.02,
          broken_json: 0.05,
        };

  const attemptTimeout = liveAttemptTimeoutMs(providerName);
  const timeoutHangMs =
    providerName === "mock" ? attemptTimeout + 2_000 : 45_000;

  const naiveRuns: RunMetrics[] = [];
  const hardenedRuns: RunMetrics[] = [];
  const traceBasename = `trace-${providerName}-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`;
  const logger = new JsonlLogger(path.join(outDir, "traces"), traceBasename);

  for (let rep = 0; rep < repeats; rep++) {
    for (const c of cases) {
      const runId = `${c.id}-r${rep}`;
      const caseSeed = deriveCaseSeed(seed, c.id, rep);

      const mockGold = mockGoldByCase.get(c.id);
      const naiveStack = makeStack(base, faultRates, caseSeed, timeoutHangMs);
      naiveRuns.push(await runCaseNaive(c, naiveStack, providerName, mockGold));

      let circuitLogged = false;
      const hardenedStack = makeStack(base, faultRates, caseSeed, timeoutHangMs, () => {
        if (!circuitLogged) {
          circuitLogged = true;
          void logger.log({
            request_id: runId,
            prompt_version: "1.0.0",
            run_id: runId,
            attempt: 0,
            event: "circuit_fallback",
            model: base.name,
            provider: "circuit",
            final_outcome: "in_progress",
          });
        }
      });
      hardenedRuns.push(
        await runCaseHardened(c, hardenedStack, logger, runId, providerName, mockGold),
      );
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
    perTask: {
      naive: formatPerTask(taskStats(naiveRuns, cases)),
      hardened: formatPerTask(taskStats(hardenedRuns, cases)),
    },
    pairwise: pairwiseStats(naiveRuns, hardenedRuns),
  };

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const jsonPath = path.join(outDir, `eval-${providerName}-${stamp}.json`);
  const mdPath = path.join(outDir, `eval-${providerName}-${stamp}.md`);

  await writeFile(jsonPath, JSON.stringify(report, null, 2));
  await writeFile(mdPath, toMarkdown(report));

  console.log(`Wrote ${jsonPath}`);
  console.log(`Naive pass rate: ${(naiveAgg.passRate * 100).toFixed(1)}%`);
  console.log(`Hardened pass rate: ${(hardenedAgg.passRate * 100).toFixed(1)}%`);
  console.log(
    `Faults caught: ${faultStats.faultsCaught}, recovered: ${faultStats.faultsRecovered}, pairwise +${pairwiseStats(naiveRuns, hardenedRuns).recovered}/-${pairwiseStats(naiveRuns, hardenedRuns).regressed}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});