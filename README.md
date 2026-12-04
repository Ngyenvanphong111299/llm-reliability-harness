# llm-reliability-harness

**Portfolio demo.** This repository shows how a senior engineer debugs flaky large-language-model (LLM) agents under production-like failure modes — not a deployed product with end users.

## The problem

Agent workflows that pass in development often fail **randomly in production**: the model returns partial JSON, drifts from your schema, hallucinates tools, hits rate limits, or times out. A single-shot `fetch` to the chat API hides these failures until users complain.

This harness makes those failures **repeatable** (seeded fault injection), **observable** (JSONL traces per attempt), and **recoverable** (validation, repair re-prompts, bounded retries, tool governance, idempotency, and a circuit breaker).

## Architecture

```mermaid
flowchart TB
  subgraph Tasks
    PE[productExtraction]
    LR[leadResearch]
    AT[agentTools]
  end

  subgraph Reliability
    HP[hardenedPipeline]
    TV[toolValidation]
    ID[idempotency]
    CB[circuitBreaker]
  end

  subgraph Providers
    MP[mockProvider]
    MM[minimaxProvider]
    FI[faultInjector]
  end

  subgraph Observability
    JL[jsonlLogger]
    TS[trace:summary CLI]
  end

  PE --> HP
  LR --> HP
  AT --> HP
  HP --> TV
  HP --> ID
  HP --> FI
  FI --> MP
  FI --> MM
  CB --> FI
  CB --> MM
  HP --> JL
  JL --> TS
```

## Debugging playbook: “works in test, fails randomly in prod”

1. **Reproduce with fault injection** — Wrap the provider in `faultInjector` with seeded rates matching production pain (start with JSON and 429/5xx). Run `pnpm eval:mock` until naive pass rate drops.
2. **Collect structured traces** — Enable `JsonlLogger` on the hardened pipeline. Each attempt logs `request_id`, `prompt_version`, `model`, `latency_ms`, token counts, `error_class`, and `retry_count`.
3. **Classify failures** — Run `pnpm trace:summary path/to/trace.jsonl` for an error taxonomy table (`invalid_json`, `schema_validation`, `tool_error`, `rate_limit`, etc.).
4. **Validate before side effects** — Parse JSON and run Zod schemas; validate tool names and arguments against declared tool schemas. Never execute tools on bad payloads.
5. **Repair, don’t re-roll** — Append a user turn with the validation error and re-prompt (bounded attempts). Generic “try again” prompts waste tokens.
6. **Retry only retryable errors** — Exponential backoff with jitter for 429, 5xx, and timeouts; cap total latency with `AbortController`.
7. **Make retries safe** — Idempotency keys for mutating steps; circuit breaker + fallback model when the primary provider stays unhealthy.
8. **Measure uplift** — Compare naive vs hardened on the same cases and fault profile; track success rate, recovery count, and p50/p95 latency and tokens.

## Quick start

```bash
pnpm install
cp .env.example .env   # optional: MINIMAX_* for live provider only
pnpm lint && pnpm typecheck && pnpm test
pnpm eval:mock
pnpm trace:summary evals/results/traces/<latest-trace>.jsonl
```

### Live MiniMax eval (API key required)

The API key must come **only** from the environment — never commit secrets.

```bash
export MINIMAX_API_KEY="your-key"
export MINIMAX_BASE_URL="https://api.minimax.io/v1"   # or your OpenAI-compatible endpoint
export MINIMAX_MODEL="MiniMax-M2.5-highspeed"             # example; set per your account
pnpm eval:minimax
```

Optional flags: `pnpm exec tsx evals/runEval.ts --provider minimax --repeats 3 --seed 42`

## Scripts

| Script | Description |
|--------|-------------|
| `pnpm build` | Compile TypeScript to `dist/` |
| `pnpm lint` | ESLint |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm test` | Vitest (fault types + recovery paths) |
| `pnpm eval:mock` | Offline eval: mock provider + fault injection (default 3 repeats × 42 cases) |
| `pnpm eval:minimax` | Live eval when `MINIMAX_API_KEY`, `MINIMAX_BASE_URL`, and `MINIMAX_MODEL` are set |
| `pnpm trace:summary [file.jsonl]` | Summarize traces into an error taxonomy table |

## Eval tasks and gold set

- **Product data extraction** → JSON (`sku`, `name`, `price_usd`, …)
- **Lead research summary** → structured company record
- **Agent tool step** → `search_catalog`, `create_draft_email`

`evals/cases.json` contains **42** gold scenarios. `evals/runEval.ts` runs **naive** (single shot, no repair loop) vs **hardened** under the same fault profile, writing `evals/results/eval-<provider>-<timestamp>.json` and `.md`.

## Mock eval results (offline, seed 42, 3 repeats)

Measured on Node 20 with `pnpm eval:mock` (126 runs per mode: 42 cases × 3 repeats). Committed snapshot: `evals/results/eval-mock-2026-12-04T03-30-29-779Z.md`.

| Mode | Success rate | Avg attempts | Latency p50 | Latency p95 | Tokens p50 | Tokens p95 |
|------|--------------|--------------|-------------|-------------|------------|------------|
| Naive | 65.9% | 1.00 | 0 ms | 50 ms | 167 | 236 |
| Hardened | 97.6% | 1.65 | 0 ms | 50 ms | 234 | 709 |

**Hardened fault handling (same run):** 85 faults caught in traces, 40 runs recovered after ≥1 fault event, 3 unrecovered failures.

## MiniMax eval results (placeholder)

> Fill this section after a live run with your own key. Do not commit `.env`.

| Mode | Success rate | Avg attempts | Latency p50 | Latency p95 |
|------|--------------|--------------|-------------|-------------|
| Naive | _pending_ | _pending_ | _pending_ | _pending_ |
| Hardened | _pending_ | _pending_ | _pending_ | _pending_ |

## Environment

See `.env.example` (empty values only):

- `MINIMAX_API_KEY`
- `MINIMAX_BASE_URL`
- `MINIMAX_MODEL`

## License

MIT — see [LICENSE](LICENSE).