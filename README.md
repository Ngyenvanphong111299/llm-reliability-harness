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
  HP --> JL
  JL --> TS
```

## Debugging playbook: “works in test, fails randomly in prod”

1. **Reproduce with fault injection** — Wrap the provider in `faultInjector` with seeded rates matching production pain. Run `pnpm eval:mock` until naive pass rate drops.
2. **Pair baselines** — Use per-case seeds so naive and hardened see the **same fault sequence** on their first attempt.
3. **Collect structured traces** — Each attempt logs `request_id`, `prompt_version`, `model`, `latency_ms`, token counts, `error_class`, and `retry_count`.
4. **Classify failures** — `pnpm trace:summary path/to/trace.jsonl` prints an error taxonomy table.
5. **Validate before side effects** — Zod on JSON; tool names and arguments against schemas; semantic tool-intent check with one re-prompt.
6. **Repair with budget** — Re-prompt with validation errors; do not retry non-retryable 4xx (except 429); real timeouts via `AbortController`.
7. **Avoid false wins** — Circuit-breaker fallback goes through the same fault injector; recoveries after `circuit_fallback` are excluded from “recovered” counts.
8. **Measure uplift** — Compare naive vs hardened on success rate, faults caught/recovered, p50/p95 latency and tokens, and per-task breakdown.

## Quick start

```bash
pnpm install
cp .env.example .env   # optional: MINIMAX_* for live runs only
pnpm lint && pnpm typecheck && pnpm test
pnpm eval:mock
pnpm trace:summary evals/results/traces/<latest>.jsonl
```

### Live MiniMax eval (API key required)

```bash
export MINIMAX_API_KEY="your-key"
export MINIMAX_BASE_URL="https://api.minimax.io/v1"
export MINIMAX_MODEL="MiniMax-M3.1-Flash"
pnpm eval:minimax
```

Optional: `pnpm exec tsx evals/runEval.ts --provider minimax --repeats 3 --seed 42`

## Scripts

| Script | Description |
|--------|-------------|
| `pnpm eval:mock` | Offline eval: 42 cases × 3 repeats, seeded faults, mock provider |
| `pnpm eval:minimax` | Live eval (30s per-attempt timeout default) |
| `pnpm trace:summary [file.jsonl]` | Error taxonomy from JSONL traces |
| `pnpm test` | Vitest (faults, recovery, circuit breaker, paired seeds, JSON fences, timeouts) |

---

## Results

### Methodology (shared)

| Parameter | Mock (`pnpm eval:mock`) | Live MiniMax v1 (archived) | Live MiniMax v2 |
|-----------|-------------------------|----------------------------|-----------------|
| Model | `mock` (deterministic) | `MiniMax-M3.1-Flash` | _**PLACEHOLDER — your rerun**_ |
| Base URL | n/a | `https://api.minimax.io/v1` | _placeholder_ |
| Cases × repeats | 42 × 3 = **126 runs/mode** | 42 × 3 = **126 runs/mode** | _placeholder_ |
| Global seed | **42** | **42** | _placeholder_ |
| Per-case fault seed | `deriveCaseSeed(42, caseId, repeat)` | same runner; live uses lighter injection profile | _placeholder_ |
| Scoring | Mock: match mock baseline output; live: `evals/goldCases.ts` field values | Prompt-derived gold keys/values + schema | _placeholder_ |
| Hardened attempt timeout | 4s (mock) | 10s (v1; caused many timeouts) | **30s default** in current code |

**Mock fault rates** (independent probabilities per provider call):

| Fault | Rate |
|-------|------|
| `timeout` | 0.03 |
| `broken_json` | 0.12 |
| `partial_json` | 0.08 |
| `schema_drift` | 0.10 |
| `malformed_tool_call` | 0.06 |
| `hallucinated_tool` | 0.05 |
| `rate_limit_429` | 0.05 |
| `server_5xx` | 0.04 |
| `empty_response` | 0.06 |
| `slow_response` | 0.10 |

**Live v1 fault rates** (minimax profile in runner at that revision):

| Fault | Rate |
|-------|------|
| `slow_response` | 0.05 |
| `rate_limit_429` | 0.02 |
| `server_5xx` | 0.02 |
| `broken_json` | 0.05 |

### Baseline vs hardened (aggregate)

#### Mock offline (current code, snapshot `eval-mock-2026-12-04T04-29-15-875Z`)

| Mode | Success rate | Avg attempts | Faults caught | Recovered* | Unrecovered | Latency p50 | Latency p95 | Tokens p50 | Tokens p95 | Total tokens |
|------|--------------|--------------|---------------|------------|-------------|-------------|-------------|------------|------------|--------------|
| Naive | **68.3%** | 1.00 | — | — | — | 0 ms | 6001 ms | 164 | 268 | 19,142 |
| Hardened | **71.4%** | 1.63 | 82 | 36 | 36 | 0 ms | 4005 ms | 211 | 703 | 36,974 |

\*Recovered = hardened run succeeded after ≥1 trace fault event, **excluding** successes that relied on `circuit_fallback`.

#### Live MiniMax v1 (2026-12-04T04:15:38Z, owner run, pre-review code)

| Mode | Success rate | Avg attempts | Faults caught | Recovered* | Unrecovered | Latency p50 | Latency p95 | Tokens p50 | Tokens p95 | Total tokens |
|------|--------------|--------------|---------------|------------|-------------|-------------|-------------|------------|------------|--------------|
| Naive | **15.9%** | 1.00 | — | — | — | 3151 ms | 20130 ms | 568 | 1475 | 77,726 |
| Hardened | **77.0%** | 2.45 | 197 | 73 | 29 | **6211 ms** | **50001 ms** | 883 | 2786 | **147,262** |

#### Live MiniMax v2 — **PLACEHOLDER (awaiting owner rerun on fixed branch)**

| Mode | Success rate | Avg attempts | Faults caught | Recovered | Unrecovered | Latency p50 | Latency p95 | Tokens p50 | Tokens p95 | Total tokens |
|------|--------------|--------------|-----------|-----------|-------------|-------------|-------------|------------|------------|--------------|
| Naive | _pending_ | _pending_ | — | — | — | _pending_ | _pending_ | _pending_ | _pending_ | _pending_ |
| Hardened | _pending_ | _pending_ | _pending_ | _pending_ | _pending_ | _pending_ | _pending_ | _pending_ | _pending_ | _pending_ |

### Per-task breakdown

**Mock (current snapshot)**

| Task | Naive success | Hardened success |
|------|---------------|------------------|
| product_extraction | 62.2% (28/45) | 71.1% (32/45) |
| lead_research | 62.2% (28/45) | 60.0% (27/45) |
| agent_tools | 83.3% (30/36) | 86.1% (31/36) |

**Live v1 (owner run, legacy case set)**

| Task | Naive success | Hardened success |
|------|---------------|------------------|
| product_extraction | 0% (0/45) | 97.8% (44/45) |
| lead_research | 8.9% (4/45) | 71.1% (32/45) |
| agent_tools | 44.4% (16/36) | 58.3% (21/36) |

### Version history

1. **v1 live (2026-12-04)** — MiniMax-M3.1-Flash @ `https://api.minimax.io/v1`, 126 runs/mode. Naive **15.9%** vs hardened **77.0%**. Hardened latency p50/p95 **6211 / 50001 ms**; **147,262** total completion tokens across hardened runs. Uplift looked real but review found eval-integrity gaps.
2. **Review findings (fixed on this branch)** — Circuit breaker fallback bypassed fault injection; naive/hardened did not share per-case fault seeds; timeout fault did not honor `AbortController`; non-retryable errors were retried; MiniMax requests forwarded `metadata`; tool scoring ignored wrong-but-valid tool choices and argument semantics; 10s live timeout starved `lead_research`; gold checks were often key-only.
3. **v2 live** — _**PLACEHOLDER:** owner to rerun `pnpm eval:minimax` on this branch and supply numbers for the table above._

### Failure analysis (live v1)

| Root cause | Symptom in v1 | Mitigation in current code |
|------------|---------------|----------------------------|
| Markdown JSON fences / invalid JSON | Naive parse errors (`Unexpected token '`'`) | `parseModelJson` strips fences and extracts first `{...}` object |
| 10s attempt timeout | Hardened p95 latency pinned at ~50s (multiple attempts); lead tasks failed | Default **30s** `attemptTimeoutMs` for minimax; configurable per call |
| Wrong-but-valid tool | `create_draft_email` cases called `search_catalog` | Rich tool descriptions + `inferToolIntent` + one semantic re-prompt; score tool args |
| Circuit breaker clean fallback | Inflated hardened success under correlated faults | Fallback uses same fault-wrapped provider; `circuit_fallback` excluded from “recovered” |
| Unpaired fault RNG | Naive/hardened not comparable | `deriveCaseSeed` + fresh `FaultSession` per case/repeat for both modes |
| Loose gold checks | Key presence passed incorrect field values | `evals/goldCases.ts` field-level gold; live scored against prompt-derived expectations |

### Known limitations

- **Mock provider ≠ production LLM behavior** — Offline eval measures the reliability *machinery* under synthetic faults; mock scoring compares against deterministic mock baselines.
- **Live variability** — API latency, rate limits, and model updates are not fully simulated offline.
- **Semantic tool check** — Heuristic intent patterns can miss edge phrasing; one re-prompt only.
- **Circuit breaker** — Shared fault-wrapped fallback reduces false positives but does not model a separate standby region/model.
- **Gold maintenance** — Live gold in `evals/goldCases.ts` must stay aligned with prompt wording as tasks evolve.

### How to reproduce

```bash
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm test

# Offline (committed snapshot generated by):
pnpm eval:mock
# writes evals/results/eval-mock-<timestamp>.{json,md}

# Live (secrets only via env):
export MINIMAX_API_KEY="..."
export MINIMAX_BASE_URL="https://api.minimax.io/v1"
export MINIMAX_MODEL="MiniMax-M3.1-Flash"
pnpm eval:minimax

# Trace taxonomy:
pnpm trace:summary evals/results/traces/<trace>.jsonl
```

---

## Environment

`.env.example` (empty values only): `MINIMAX_API_KEY`, `MINIMAX_BASE_URL`, `MINIMAX_MODEL`.

## License

MIT — see [LICENSE](LICENSE).