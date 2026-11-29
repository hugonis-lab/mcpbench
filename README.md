# mcpbench

Measure MCP schema bloat and live `tools/call` response token tax before you ship. Score deferred `tool_search` recall and multi-step `Pass^k` reliability across models.

Maintained by [Hugonis](https://hugonis.me/benchmarks/) under the MIT license.

## Installation

Requires Node.js 22 or newer with zero runtime npm dependencies. Use a local checkout today; `npx mcpbench` works once published to npm:

```bash
# Local checkout (works right now)
chmod +x bin/mcpbench.mjs
ln -sf "$PWD/bin/mcpbench.mjs" "$HOME/.local/bin/mcpbench"

# npm / npx (package ready; awaiting registry publish)
npx mcpbench audit --cmd "npx -y @modelcontextprotocol/server-filesystem /tmp"
```

## Quick Start

Audit any stdio or Streamable HTTP MCP server with zero API keys. The audit grades eager schema tax (`A`–`F`) and deferred BM25 `tool_search` recall:

```bash
mcpbench audit --cmd "node examples/demo-ops-mcp.mjs"
```

Expected output:

```text
mcpbench audit — ops-control-mcp (protocol 2025-03-26)
  Grade: B (89/100)  |  Tools: 10  |  Eager Token Tax: 1,893 tok (6,104 bytes)
  Deferred tool_search (hybrid): Recall@3 100%  |  Recall@5 100%  |  MRR 1  |  Deferred Ctx: 1,112 tok (-41.3%)
```

Run a multi-model benchmark suite with live `tools/call` payload measurement and `k` trials for `Pass^k` consistency:

```bash
mcpbench run examples/ops-suite.json \
  --trials 3 \
  -o examples/sample-results.json \
  --report examples/sample-report.html
```

Sample summary output:

```text
  Schema Token Tax      : 1,893 tok (Grade B, 10 tools)
  Response Payload Tax  : 67.4 avg / 142 p95 / 2,426 total tok (36 calls)
  Deferred tool_search  : Recall@3 100% | Recall@5 100% | MRR 1
```

Compare two runs into a self-contained HTML diff report, generate adversarial stress cases, and gate CI on accuracy, token-bloat, or latency regressions:

```bash
mcpbench compare before.json after.json --report diff.html
mcpbench stress examples/ops-suite.json -o stress-suite.json
mcpbench diff base.json head.json --fail-on-regression --max-latency-growth-pct 25 --format markdown
```

## Commands

| Command | Purpose |
| :--- | :--- |
| `mcpbench audit` | Grades eager schema token tax (`A`–`F`), nesting depth, and deferred `tool_search` Recall@3, Recall@5, and MRR |
| `mcpbench run` | Runs single-step assertions and multi-step trajectories, measuring live `tools/call` response tokens, `Pass@1`, `Pass^k`, and `$/Success` |
| `mcpbench compare` | Compares Before vs After runs into a zero-CDN dark/light HTML diff report with trajectory replay and top trimmed tools |
| `mcpbench stress` | Auto-generates abstention, similar-tool disambiguation, and prompt-injection cases from live schemas |
| `mcpbench diff` | Prints terminal or Markdown PR tables and exits `1` on pass-rate or schema-bloat regressions |
| `mcpbench report` | Builds a standalone interactive HTML matrix report with a clickable tool-call inspector |

## Configuration

All endpoints, model IDs, and provider keys follow 12-Factor environment configuration. Copy [`.env.example`](.env.example) to `.env` or export variables in your shell:

| Variable | Purpose |
| :--- | :--- |
| `MCPBENCH_MODEL_A_URL`, `MCPBENCH_MODEL_A` | OpenAI-compatible base URL and model ID for slot A in `examples/ops-suite.json` |
| `MCPBENCH_MODEL_B_URL`, `MCPBENCH_MODEL_B` | OpenAI-compatible base URL and model ID for slot B in `examples/ops-suite.json` |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL` | Hosted OpenAI credentials and optional custom base URL override |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` | Hosted Anthropic credentials and optional custom base URL override |
| `MCPBENCH_SMOKE_MAX_MS`, `MCPBENCH_REPLAY_MAX_MS` | Wall-clock CI ceiling overrides (ms) for `npm run smoke` (default `2400`) and live replay tests (default `1440`) |
| `XDG_CONFIG_HOME`, `NO_COLOR` | Portable config directory override and plain-text terminal output toggle |

## Before vs After Case Study

A local fork of Grade-F `@modelcontextprotocol/server-filesystem@2.4.0` ([patch](benchmarks/case-study/server-filesystem-opt.patch)) keeps full path-sandbox and `--read-only` parity. The patch strips non-input `outputSchema` bloat, removes deprecated `read_file`, and drops duplicate `structuredContent`. Live `k=3` evaluation across 12 cases:

| Metric | Before (Stock v2.4.0) | After (Optimized) | Delta |
| :--- | ---: | ---: | ---: |
| Schema Grade & Eager Tax | F (31/100), 5,553 tok | A (100/100), 1,930 tok | -65.2% |
| Live Response Tax (Avg / p95) | 318.1 / 1,683 tok | 66.9 / 148 tok | -79.0% / -91.2% |
| Combined Token Tax | 6,102.4 tok/run | 2,045.5 tok/run | -66.5% |
| Deferred BM25 Recall@5 | 78.8% (2,108 tok) | 97.0% (767 tok) | +18.2pp |
| Small-Model Pass@1 / Pass^3 | 88.9% / 85.8% | 100.0% / 100.0% | +11.1pp / +14.2pp |
| Heavy-Model p50 Latency | 3,710 ms | 2,089 ms | -43.7% |
| Est. Cost per 10k Runs ($3/1M) | $183.07 | $61.36 | $121.71 saved |

Inspect the interactive trajectory diff report locally at [benchmarks/mcpbench-filesystem-before-after.html](benchmarks/mcpbench-filesystem-before-after.html) or live on [Hugonis Benchmarks](https://hugonis.me/benchmarks/).

## 15-Server Token Tax Benchmark

Live audits across 15 open-source MCP servers (248 tools across npm, PyPI, and Rust):

- **Widest spread (1,136×)**: `server-postgres` used 52 tokens (Grade A), while `cua-driver` burned 59,085 tokens (Grade F).
- **Typical 5-server stack**: `filesystem`, `git`, `playwright`, `github`, and `context7` cost 20,733 tokens before turn 1.
- **Cold-prefill latency cliff**: Scaling from 26 to 100 tools slowed first-turn prefill by 5.2× to 7.4×.

Browse the full dataset in [benchmarks/2026-mcp-token-tax-report.html](benchmarks/2026-mcp-token-tax-report.html) and [benchmarks/README.md](benchmarks/README.md).

## Programmatic API & Tests

Import the core functions directly from Node.js 22+:

```js
import { auditTools, evaluateToolSearch, runSuite, compareRuns } from "mcpbench";
```

Run the unit suite, offline end-to-end CLI smoke benchmark, and recorded baseline threshold gate:

```bash
npm test
npm run smoke
npm run bench:gate
```

CI enforces accuracy (`Pass@1`, `Pass^3`, `Recall@5`), schema/response token-tax budgets, and latency/throughput regression gates against [benchmarks/regression-thresholds.json](benchmarks/regression-thresholds.json) and [benchmarks/tool-calling/latency-baseline.json](benchmarks/tool-calling/latency-baseline.json):

| Gate | Baseline | Budget & Tolerance | Override |
| :--- | :--- | :--- | :--- |
| Baseline threshold gate (`npm run bench:gate`) | Recorded 2026-11-23/24 core & case-study before/after metrics (`100%` Pass@1/Pass^3, `565ms`/`1,553ms` latency, `-79.0%` resp tax, `-66.5%` combined tax) | <=5% pass-rate/latency regression, <=10% token-tax regression | `--candidate`, `MCPBENCH_GATE_MAX_*_PCT` |
| Committed artifacts (`results-core*`, case study) | Recorded `p50`, `p95`, mean, `trials/s`, `tok/s` | ±10% tolerance; max +25% / +120 ms p50 growth; >=35% case-study heavy p50 cut | `--max-latency-growth-pct` / `-ms` |
| Live 144-trial stdio replay (`npm test`) | ~225 ms wall-clock | 1,200 ms + 20% (`1,440 ms` cap, >=100 trials/s) | `MCPBENCH_REPLAY_MAX_MS` |
| Offline CLI smoke pipeline (`npm run smoke`) | ~600 ms wall-clock | 2,000 ms + 20% (`2,400 ms` cap, <=500 ms model p50) | `MCPBENCH_SMOKE_MAX_MS` |

## Services

For hands-on optimization, [Hugonis](https://hugonis.me/benchmarks/#audit-funnel) offers a flat $249 48-hour MCP Audit & PR via Polar.sh, refunded if no measurable lift appears.

## License

[MIT](LICENSE).
