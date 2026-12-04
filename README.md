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

| Parameter | Mock (`pnpm eval:mock`) | Live v1/v2 (archived) | Live v3 |
|-----------|-------------------------|----------------------|---------|
| Model | `mock` (deterministic) | `MiniMax-M3.1-Flash` | `MiniMax-M3.1-Flash` |
| Base URL | n/a | `https://api.minimax.io/v1` | `https://api.minimax.io/v1` |
| Cases × repeats | 42 × 3 = **126 runs/mode** | 126 runs/mode | **126 runs/mode** |
| Global seed | **42** | **42** | **42** |
| Per-case fault seed | `deriveCaseSeed(42, caseId, repeat)` | same | same |
| Scoring | Mock: value match vs mock baseline; live: `evals/goldCases.ts` (derivable fields only) | v2 scored unfair gold (see below) | derivable fields in `evals/goldCases.ts` |
| Attempt timeout (naive + hardened) | 4s mock / 30s live | v2: hardened 30s, naive unbounded → unfair latency | **30s** both modes |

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

**Live fault rates** (minimax profile — v1, v2, and v3 use this light injection set):

| Fault | Rate |
|-------|------|
| `slow_response` | 0.05 |
| `rate_limit_429` | 0.02 |
| `server_5xx` | 0.02 |
| `broken_json` | 0.05 |

### Baseline vs hardened (aggregate)

#### Mock offline (current code, snapshot `eval-mock-2026-12-04T05-07-02-890Z`)

| Mode | Success rate | Avg attempts | Faults caught | Recovered* | Unrecovered | Latency p50 | Latency p95 | Tokens p50 | Tokens p95 | Total tokens |
|------|--------------|--------------|---------------|------------|-------------|-------------|-------------|------------|------------|--------------|
| Naive | **73.8%** | 1.00 | — | — | — | 0 ms | 4001 ms | 164 | 260 | 19,979 |
| Hardened | **98.4%** | 1.41 | 54 | 31 | 2 | 0 ms | 4004 ms | 195 | 516 | 32,141 |

**Pairwise:** both pass 93 · both fail 2 · **recovered 31** · **regressed 0** · circuit fallbacks **0** · timeout trace events **14**.

\*Recovered = hardened run succeeded after ≥1 trace fault event, **excluding** `circuit_fallback`.

#### Live MiniMax v1 (2026-12-04T04:15:38Z, owner run, pre-review code)

| Mode | Success rate | Avg attempts | Faults caught | Recovered* | Unrecovered | Latency p50 | Latency p95 | Tokens p50 | Tokens p95 | Total tokens |
|------|--------------|--------------|---------------|------------|-------------|-------------|-------------|------------|------------|--------------|
| Naive | **15.9%** | 1.00 | — | — | — | 3151 ms | 20130 ms | 568 | 1475 | 77,726 |
| Hardened | **77.0%** | 2.45 | 197 | 73 | 29 | **6211 ms** | **50001 ms** | 883 | 2786 | **147,262** |

#### Live MiniMax v2 (2026-12-04T05:02:23Z, commit `28e0e27`, owner run)

> **Honest note:** Scores were dominated by **gold/eval bugs** (pipeline returned schema-valid JSON on essentially every hardened run; failures were value/gold mismatches — hidden defaults, unfair lead fields, tool gold mismatches, mock parsing last user turn after repair).

| Mode | Success rate | Avg attempts | Faults caught | Recovered | Unrecovered | Latency p50 | Latency p95 | Tokens p50 | Tokens p95 | Total tokens |
|------|--------------|--------------|---------------|-----------|-------------|-------------|-------------|------------|------------|--------------|
| Naive | **46.8%** | 1.00 | — | — | — | 2850 ms | 10295 ms | 615 | 1253 | (see artifact) |
| Hardened | **51.6%** | 1.59 | 74 | 50 | 61 | **3213 ms** | **32225 ms** | 765 | 3216 | **137,895** |

Per-task v2: product **64.4% → 68.9%** · lead **6.7% → 8.9%** · tools **75.0% → 83.3%**. Circuit fallbacks **0**; timeout trace events **3**.

#### Live MiniMax v3 (2026-12-04T05:22:25Z, commit `56aafb8`, owner run)

MiniMax-M3.1-Flash @ `https://api.minimax.io/v1`, **30s** attempt timeout, seed **42**, **126 runs/mode**, same light live fault injection as v2.

| Mode | Success rate | Avg attempts | Faults caught | Recovered* | Unrecovered | Latency p50 | Latency p95 | Tokens p50 | Tokens p95 | Total tokens |
|------|--------------|--------------|---------------|------------|-------------|-------------|-------------|------------|------------|--------------|
| Naive | **92.1%** (116/126) | 1.00 | — | — | — | 1303 ms | 5304 ms | 354 | 1095 | **61,376** |
| Hardened | **98.4%** (124/126) | 1.10 | 12 | 11 | 2 | 1353 ms | 8199 ms | 362 | 1227 | **70,149** |

**Pairwise:** both pass **115** · both fail **1** · **recovered 9** · **regressed 1** · circuit fallbacks **0** · timeout trace events **1**.

Per-task v3: product **93.3% (42/45) → 95.6% (43/45)** · lead **95.6% (43/45) → 100% (45/45)** · tools **86.1% (31/36) → 100% (36/36)**.

**Observed recoveries (hardened):** JSON repair on `prod-007`, `prod-015`, and `lead-012`; a tool-semantic re-prompt on `agent-email-03` (first call was `search_catalog`); retries after injected `5xx`.

**Residual failures:** `prod-011` r0 failed in **both** modes (valid JSON, wrong field values). `prod-011` r1 **passed naive, failed hardened** — each mode used a single attempt with no pipeline error, so the hardened regression is **model sampling** (live pairing shares only the injected fault seed, not the model’s random sample).

### Per-task breakdown

**Mock (snapshot `eval-mock-2026-12-04T05-07-02-890Z`)**

| Task | Naive success | Hardened success |
|------|---------------|------------------|
| product_extraction | 71.1% (32/45) | **100.0%** (45/45) |
| lead_research | 68.9% (31/45) | **95.6%** (43/45) |
| agent_tools | 83.3% (30/36) | **100.0%** (36/36) |

**Live v2 (historical, gold-skewed)**

| Task | Naive | Hardened |
|------|-------|----------|
| product_extraction | 64.4% | 68.9% |
| lead_research | 6.7% | 8.9% |
| agent_tools | 75.0% | 83.3% |

**Live v3 (commit `56aafb8`, 2026-12-04)**

| Task | Naive success | Hardened success |
|------|---------------|------------------|
| product_extraction | 93.3% (42/45) | 95.6% (43/45) |
| lead_research | 95.6% (43/45) | 100.0% (45/45) |
| agent_tools | 86.1% (31/36) | 100.0% (36/36) |

**Live v1 (owner run, legacy case set)**

| Task | Naive success | Hardened success |
|------|---------------|------------------|
| product_extraction | 0% (0/45) | 97.8% (44/45) |
| lead_research | 8.9% (4/45) | 71.1% (32/45) |
| agent_tools | 44.4% (16/36) | 58.3% (21/36) |

### Version history

1. **v1 live (2026-12-04)** — MiniMax-M3.1-Flash @ `https://api.minimax.io/v1`, 126 runs/mode. Naive **15.9%** vs hardened **77.0%**. Hardened latency p50/p95 **6211 / 50001 ms**; **147,262** total completion tokens across hardened runs. Uplift looked real but review found eval-integrity gaps.
2. **Review findings (fixed on this branch)** — Circuit breaker fallback bypassed fault injection; naive/hardened did not share per-case fault seeds; timeout fault did not honor `AbortController`; non-retryable errors were retried; MiniMax requests forwarded `metadata`; tool scoring ignored wrong-but-valid tool choices and argument semantics; 10s live timeout starved `lead_research`; gold checks were often key-only.
3. **v2 live (`28e0e27`)** — Naive **46.8%** vs hardened **51.6%**; uplift masked by eval/gold issues (see table note).
4. **Gold + mock eval fixes (this commit)** — Original-input repair context; fair derivable lead gold (`confidence` bucket, URL `sources`); tool/product gold alignment; mock first-user parsing; tool faults gated on `tools`; up to 2 semantic re-prompts; naive attempt timeout.
5. **v3 live (`56aafb8`)** — After gold/mock fixes. Naive **92.1%** vs hardened **98.4%**; see table above and *Limitations / how to read these numbers*.

### Failure analysis (live v1)

| Root cause | Symptom in v1 | Mitigation in current code |
|------------|---------------|----------------------------|
| Markdown JSON fences / invalid JSON | Naive parse errors (`Unexpected token '`'`) | `parseModelJson` strips fences and extracts first `{...}` object |
| 10s attempt timeout | Hardened p95 latency pinned at ~50s (multiple attempts); lead tasks failed | Default **30s** `attemptTimeoutMs` for minimax; configurable per call |
| Wrong-but-valid tool | `create_draft_email` cases called `search_catalog` | Rich tool descriptions + `inferToolIntent` + one semantic re-prompt; score tool args |
| Circuit breaker clean fallback | Inflated hardened success under correlated faults | Fallback uses same fault-wrapped provider; `circuit_fallback` excluded from “recovered” |
| Unpaired fault RNG | Naive/hardened not comparable | `deriveCaseSeed` + fresh `FaultSession` per case/repeat for both modes |
| Loose gold checks | Key presence passed incorrect field values | `evals/goldCases.ts` field-level gold; only derivable fields |
| v2 lead gold unfair | ~6–9% lead pass despite valid JSON | Lead prompts include `employee_range`, `confidence` bucket, `sources` URLs |
| Mock last-user parsing | Repair turn produced SKU-DEFAULT / wrong company | Mock reads **first** / `Original input:` block; repairs restate original input |
| Tool gold mismatches | agent-search-02/05 wrong `query` in gold | Gold args match prompt text |

### Limitations / how to read these numbers

- **Mock vs live scoring** — Mock **98.4%** hardened success measures **fault recovery** against the mock provider’s own clean baseline output, not extraction accuracy on real text. Live runs are scored against handwritten gold in `evals/goldCases.ts`.
- **v1, v2, and v3 are not directly comparable** — Each round changed what “pass” means:
  - **v1** used pre-review harness code (unpaired faults, loose gold, short timeouts, breaker bypass, etc.).
  - **v2** (`28e0e27`) fixed pipeline integrity but still used unfair gold (hidden product defaults, lead fields not derivable from prompts, tool gold mismatches, mock repair parsing the last user turn).
  - **v3** (`56aafb8`) applies the eval-integrity fixes: derivable lead prompts (labeled fields, `confidence` bucket, URL `sources`), aligned tool/product gold, original-input repair context, and fair naive timeouts. **v3 lead cases are easier than v2** because the input text now contains the fields gold expects.
- **Email tool gold** — For draft-email cases, gold checks only the `to` field (not subject/body).
- **Light live fault injection** — Only four fault types at low rates (see table above). With **126 runs/mode**, headline pass rates have roughly **±a few percentage points** of sampling noise.
- **Pairwise regressions** — A single live **regressed** outcome (`prod-011` r1) came from **model non-determinism**, not a logged pipeline fault (see v3 notes above).
- **Mock baseline vs gold (clean runs)** — Six mock cases still miss gold without injected faults (e.g. `prod-007`/`prod-013` category default, `prod-009`/`prod-010` regex edge cases, `agent-search-02`/`agent-search-05` query parsing). That shows gold was authored independently of mock output, not copied from it.
- **Other harness limits** — Semantic tool intent is heuristic (up to two re-prompts). Circuit-breaker fallback uses the same fault-wrapped provider, not a separate standby region/model. API latency, rate limits, and model updates are not fully reproduced offline.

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