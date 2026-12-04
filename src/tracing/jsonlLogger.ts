import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

export interface TraceRecord {
  ts?: string;
  request_id: string;
  prompt_version: string;
  run_id?: string;
  attempt: number;
  event: string;
  model: string;
  provider: string;
  latency_ms?: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  error_class?: string;
  retry_count?: number;
  final_outcome?: "success" | "failure" | "in_progress";
  detail?: unknown;
}

export class JsonlLogger {
  private filePath: string;
  private ready: Promise<void>;

  constructor(logDir = "evals/results/traces", fileBasename?: string) {
    const name =
      fileBasename ?? `trace-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`;
    this.filePath = path.join(logDir, name);
    this.ready = mkdir(logDir, { recursive: true }).then(() => undefined);
  }

  async log(record: TraceRecord): Promise<void> {
    await this.ready;
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      ...record,
    });
    await appendFile(this.filePath, line + "\n", "utf8");
  }

  getPath(): string {
    return this.filePath;
  }
}