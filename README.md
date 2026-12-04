# llm-reliability-harness

Fault-injection harness for flaky LLM agents: structured-output validation, bounded retries, tool-call checks, tracing, and repeatable evals.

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
  HP --> FI
  FI --> MP
  FI --> MM
  CB --> MM
  CB --> MP
  HP --> JL
  JL --> TS
```

## Quick start

```bash
pnpm install
cp .env.example .env   # fill MINIMAX_* for live runs
pnpm test
pnpm eval:mock
pnpm trace:summary
```

## Scripts

| Script | Description |
|--------|-------------|
| `pnpm build` | Compile TypeScript to `dist/` |
| `pnpm lint` | ESLint |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm test` | Vitest unit/integration tests |
| `pnpm eval:mock` | Offline eval with mock provider + fault injection |
| `pnpm eval:minimax` | Live eval (requires `MINIMAX_*` env) |
| `pnpm trace:summary` | Summarize JSONL traces under `evals/results/traces/` |

## Reliability playbook

1. **Validate early** — Parse JSON and run Zod schemas on every assistant message; validate tool names and arguments against declared schemas.
2. **Repair loop** — On validation failure, append a user turn describing the error and re-prompt (bounded retries).
3. **Backoff** — Exponential backoff with jitter between retryable errors (429, 5xx, timeouts).
4. **Timeouts** — Wrap each provider call with `AbortController` and a pipeline timeout budget.
5. **Tool governance** — Reject unknown tools and malformed argument JSON before executing side effects.
6. **Idempotency** — Cache results by idempotency key for safe retries of mutating operations.
7. **Circuit breaker** — Trip after repeated failures and route to a fallback model/provider.
8. **Trace everything** — Emit structured JSONL per attempt for post-hoc analysis (`pnpm trace:summary`).

## Fault injection

`faultInjector.ts` wraps any `ChatCompletionProvider` with seeded RNG and configurable rates:

`timeout`, `broken_json`, `partial_json`, `schema_drift`, `malformed_tool_call`, `hallucinated_tool`, `rate_limit_429`, `server_5xx`, `empty_response`, `slow_response`.

Use this in evals and tests to prove the hardened pipeline outperforms a naive single-shot client.

## Evals

Gold cases live in `evals/cases.json` (42 scenarios across product extraction, lead research, and agent tools).

`evals/runEval.ts` compares **naive** vs **hardened** pipelines with fault injection, writing:

- `evals/results/eval-<provider>-<timestamp>.json`
- `evals/results/eval-<provider>-<timestamp>.md`

## Mock eval results (placeholder)

> Run `pnpm eval:mock` after install. Latest offline numbers will appear here when you merge.

| Mode | Pass rate | Avg attempts |
|------|-----------|--------------|
| Naive | _run eval:mock_ | _run eval:mock_ |
| Hardened | _run eval:mock_ | _run eval:mock_ |

## Minimax eval results (placeholder)

> Requires `MINIMAX_API_KEY`, `MINIMAX_BASE_URL`, and `MINIMAX_MODEL`. Run `pnpm eval:minimax`.

| Mode | Pass rate | Avg attempts |
|------|-----------|--------------|
| Naive | _pending live run_ | _pending_ |
| Hardened | _pending live run_ | _pending_ |

## License

See [LICENSE](LICENSE).