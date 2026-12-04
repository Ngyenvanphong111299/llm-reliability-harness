import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { mockProvider } from "../src/providers/mockProvider.js";
import { MinimaxProvider } from "../src/providers/minimaxProvider.js";
import {
  wrapWithFaults,
  type FaultRates,
} from "../src/providers/faultInjector.js";
import type { ChatCompletionProvider } from "../src/providers/types.js";
import { JsonlLogger } from "../src/tracing/jsonlLogger.js";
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
}

interface EvalReport {
  provider: string;
  repeats: number;
  faultRates: FaultRates;
  naive: { passRate: number; avgAttempts: number; runs: RunMetrics[] };
  hardened: { passRate: number; avgAttempts: number; runs: RunMetrics[] };
  caseCount: number;
  timestamp: string;
}

function parseArgs(): { provider: string; repeats: number; seed: number } {
  const args = process.argv.slice(2);
  let provider = "mock";
  let repeats = 1;
  let seed = 42;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--provider" && args[i + 1]) provider = args[++i]!;
    if (args[i] === "--repeats" && args[i + 1]) repeats = Number(args[++i]);
    if (args[i] === "--seed" && args[i + 1]) seed = Number(args[++i]);
  }
  return { provider, repeats, seed };
}

const defaultFaultRates: FaultRates = {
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
): Promise<RunMetrics> {
  const opts = {
    provider,
    maxRetries: 4,
    timeoutMs: 10_000,
    logger,
    runId,
  };

  if (c.task === "product_extraction") {
    const r = await runProductExtractionHardened(c.prompt, opts);
    const ok = checkCaseSuccess(c, r.data, r.success);
    return { success: ok, attempts: r.attempts, errors: r.errors };
  }
  if (c.task === "lead_research") {
    const r = await runLeadResearchHardened(c.prompt, opts);
    const ok = checkCaseSuccess(c, r.data, r.success);
    return { success: ok, attempts: r.attempts, errors: r.errors };
  }
  const tools =
    c.tool === "create_draft_email"
      ? [createDraftEmailTool, searchCatalogTool]
      : [searchCatalogTool, createDraftEmailTool];
  const r = await runAgentToolsHardened(c.prompt, tools, opts);
  const ok = checkCaseSuccess(c, r.data, r.success);
  return { success: ok, attempts: r.attempts, errors: r.errors };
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
      return { success: ok, attempts: r.attempts, errors: r.errors };
    }
    if (c.task === "lead_research") {
      const r = await runLeadResearchNaive(c.prompt, { provider });
      const parsed = leadResearchSchema.safeParse(r.data);
      const ok = parsed.success && checkCaseSuccess(c, parsed.data, true);
      return { success: ok, attempts: r.attempts, errors: r.errors };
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
    return { success: ok, attempts: r.attempts, errors: r.errors };
  } catch (err) {
    return {
      success: false,
      attempts: 1,
      errors: [err instanceof Error ? err.message : String(err)],
    };
  }
}

function aggregate(runs: RunMetrics[]): { passRate: number; avgAttempts: number } {
  const passRate = runs.filter((r) => r.success).length / runs.length;
  const avgAttempts = runs.reduce((s, r) => s + r.attempts, 0) / runs.length;
  return { passRate, avgAttempts };
}

function toMarkdown(report: EvalReport): string {
  return `# Eval report (${report.provider})

- **Cases:** ${report.caseCount}
- **Repeats:** ${report.repeats}
- **Timestamp:** ${report.timestamp}

## Results

| Mode | Pass rate | Avg attempts |
|------|-----------|--------------|
| Naive | ${(report.naive.passRate * 100).toFixed(1)}% | ${report.naive.avgAttempts.toFixed(2)} |
| Hardened | ${(report.hardened.passRate * 100).toFixed(1)}% | ${report.hardened.avgAttempts.toFixed(2)} |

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
  const faulted = wrapWithFaults(base, {
    rates: providerName === "mock" ? defaultFaultRates : { slow_response: 0.05 },
    seed,
    slowResponseMs: 50,
  });

  const naiveRuns: RunMetrics[] = [];
  const hardenedRuns: RunMetrics[] = [];
  const logger = new JsonlLogger(path.join(outDir, "traces"));

  for (let rep = 0; rep < repeats; rep++) {
    for (const c of cases) {
      const runId = `${c.id}-r${rep}`;
      naiveRuns.push(await runCaseNaive(c, faulted));
      hardenedRuns.push(await runCaseHardened(c, faulted, logger, runId));
    }
  }

  const naiveAgg = aggregate(naiveRuns);
  const hardenedAgg = aggregate(hardenedRuns);

  const report: EvalReport = {
    provider: providerName,
    repeats,
    faultRates: providerName === "mock" ? defaultFaultRates : { slow_response: 0.05 },
    naive: { ...naiveAgg, runs: naiveRuns },
    hardened: { ...hardenedAgg, runs: hardenedRuns },
    caseCount: cases.length,
    timestamp: new Date().toISOString(),
  };

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const jsonPath = path.join(outDir, `eval-${providerName}-${stamp}.json`);
  const mdPath = path.join(outDir, `eval-${providerName}-${stamp}.md`);

  await writeFile(jsonPath, JSON.stringify(report, null, 2));
  await writeFile(mdPath, toMarkdown(report));

  console.log(`Wrote ${jsonPath}`);
  console.log(`Naive pass rate: ${(naiveAgg.passRate * 100).toFixed(1)}%`);
  console.log(`Hardened pass rate: ${(hardenedAgg.passRate * 100).toFixed(1)}%`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});