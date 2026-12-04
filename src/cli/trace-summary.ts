import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

interface TraceLine {
  ts?: string;
  run_id: string;
  attempt: number;
  event: string;
  provider: string;
  detail?: unknown;
}

async function loadLines(file: string): Promise<TraceLine[]> {
  const text = await readFile(file, "utf8");
  return text
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as TraceLine);
}

function summarize(lines: TraceLine[]): void {
  const byRun = new Map<string, TraceLine[]>();
  for (const line of lines) {
    const arr = byRun.get(line.run_id) ?? [];
    arr.push(line);
    byRun.set(line.run_id, arr);
  }

  let successes = 0;
  let errors = 0;
  let maxAttempt = 0;

  for (const [, events] of byRun) {
    const last = events[events.length - 1];
    if (last?.event === "success" || last?.event === "tool_calls_valid") {
      successes += 1;
    } else {
      errors += 1;
    }
    for (const e of events) {
      maxAttempt = Math.max(maxAttempt, e.attempt + 1);
    }
  }

  console.log("Trace summary");
  console.log("-------------");
  console.log(`Runs: ${byRun.size}`);
  console.log(`Successful terminal events: ${successes}`);
  console.log(`Failed / incomplete: ${errors}`);
  console.log(`Max attempts observed: ${maxAttempt}`);
}

async function main(): Promise<void> {
  const arg = process.argv[2];
  const dir = path.resolve(
    arg ?? path.join("evals", "results", "traces"),
  );

  let files: string[];
  try {
    const entries = await readdir(dir);
    files = entries.filter((f) => f.endsWith(".jsonl")).map((f) => path.join(dir, f));
  } catch {
    console.error(`No trace directory: ${dir}`);
    process.exit(1);
  }

  if (!files.length) {
    console.log("No .jsonl trace files found.");
    return;
  }

  const all: TraceLine[] = [];
  for (const f of files) {
    all.push(...(await loadLines(f)));
  }
  summarize(all);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});