import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

export interface TraceRecord {
  ts?: string;
  run_id: string;
  attempt: number;
  event: string;
  provider: string;
  detail?: unknown;
}

export class JsonlLogger {
  private filePath: string;
  private ready: Promise<void>;

  constructor(logDir = "evals/results/traces") {
    this.filePath = path.join(logDir, `trace-${Date.now()}.jsonl`);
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