import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { TraceRecord } from "../tracing/jsonlLogger.js";

async function loadLines(file: string): Promise<TraceRecord[]> {
  const text = await readFile(file, "utf8");
  return text
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as TraceRecord);
}

function summarize(lines: TraceRecord[]): void {
  const byRequest = new Map<string, TraceRecord[]>();
  for (const line of lines) {
    const arr = byRequest.get(line.request_id) ?? [];
    arr.push(line);
    byRequest.set(line.request_id, arr);
  }

  const taxonomy = new Map<string, number>();
  let successes = 0;
  let failures = 0;
  let maxAttempt = 0;

  for (const events of byRequest.values()) {
    for (const e of events) {
      maxAttempt = Math.max(maxAttempt, e.attempt + 1);
      if (e.error_class) {
        taxonomy.set(e.error_class, (taxonomy.get(e.error_class) ?? 0) + 1);
      }
    }
    const last = events[events.length - 1];
    const ok =
      last?.final_outcome === "success" ||
      last?.event === "success" ||
      last?.event === "tool_calls_valid";
    if (ok) successes += 1;
    else failures += 1;
  }

  console.log("Trace summary");
  console.log("-------------");
  console.log(`Requests: ${byRequest.size}`);
  console.log(`Successful: ${successes}`);
  console.log(`Failed / incomplete: ${failures}`);
  console.log(`Max attempts observed: ${maxAttempt}`);
  console.log("");
  console.log("Error taxonomy");
  console.log("----------------");
  console.log("| error_class | count |");
  console.log("|-------------|-------|");
  const sorted = [...taxonomy.entries()].sort((a, b) => b[1] - a[1]);
  if (!sorted.length) {
    console.log("| (none) | 0 |");
  } else {
    for (const [cls, count] of sorted) {
      console.log(`| ${cls} | ${count} |`);
    }
  }
}

async function main(): Promise<void> {
  const arg = process.argv[2];
  const target = arg ? path.resolve(arg) : path.join("evals", "results", "traces");

  let files: string[];
  if (arg && arg.endsWith(".jsonl")) {
    files = [target];
  } else {
    try {
      const entries = await readdir(target);
      files = entries
        .filter((f) => f.endsWith(".jsonl"))
        .map((f) => path.join(target, f));
    } catch {
      console.error(`No trace path: ${target}`);
      process.exit(1);
    }
  }

  if (!files.length) {
    console.log("No .jsonl trace files found.");
    return;
  }

  const all: TraceRecord[] = [];
  for (const f of files) {
    all.push(...(await loadLines(f)));
  }
  summarize(all);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});