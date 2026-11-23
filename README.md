# mcpbench

Measure MCP schema bloat and live `tools/call` response token tax before you ship. It also scores deferred `tool_search` recall and multi-step `Pass^k` reliability.

Built by [Hugonis](https://hugonis.me/benchmarks/) on Node.js 22 with zero runtime npm dependencies and a pure MIT license.

## Installation

Requires Node.js 22 or newer with zero runtime dependencies. Run from a local checkout today, or via `npx` once published to npm:

```bash
# Local checkout (works right now)
chmod +x bin/mcpbench.mjs
ln -sf "$PWD/bin/mcpbench.mjs" "$HOME/.local/bin/mcpbench"

# npm / npx (package ready; awaiting registry publish)
npx mcpbench audit --cmd "npx -y @modelcontextprotocol/server-filesystem /tmp"
```

## Quick Start

Audit any stdio or Streamable HTTP MCP server for eager schema tax (`A`–`F`) and deferred BM25 `tool_search` recall with zero API keys:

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

Compare two runs into a zero-CDN dark/light diff report, generate adversarial stress cases, and gate CI on regressions:

```bash
mcpbench compare before.json after.json --report diff.html
mcpbench stress examples/ops-suite.json -o stress-suite.json
mcpbench diff base.json head.json --fail-on-regression --format markdown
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

## Before vs After Case Study

We forked the official Grade-F `@modelcontextprotocol/server-filesystem@2.4.0` server locally ([patch](benchmarks/case-study/server-filesystem-opt.patch)) and kept full path-sandbox and `--read-only` parity. We stripped non-input `outputSchema` bloat, removed deprecated `read_file`, merged `list_directory_with_sizes`, dropped duplicated `structuredContent` payloads, and compacted tree output. Live `k=3` evaluations across 12 cases (4 multi-step trajectories, 7 single-step tasks, 1 prompt-injection abstention) produced:

| Metric | Before (Stock v2.4.0) | After (Optimized) | Delta |
| :--- | ---: | ---: | ---: |
| Schema Grade & Eager Tax | F (31/100), 5,553 tok | A (100/100), 1,930 tok | -65.2% |
| Live Response Tax (Avg / p95) | 318.1 / 1,683 tok | 66.9 / 148 tok | -79.0% / -91.2% |
| Combined Token Tax | 6,102.4 tok/run | 2,045.5 tok/run | -66.5% |
| Deferred BM25 Recall@5 | 78.8% (2,108 tok) | 97.0% (767 tok) | +18.2pp |
| Small-Model Pass@1 / Pass^3 | 88.9% / 85.8% | 100.0% / 100.0% | +11.1pp / +14.2pp |
| Heavy-Model p50 Latency | 3,710 ms | 2,089 ms | -43.7% |
| Est. Cost per 10k Runs ($3/1M) | $183.07 | $61.36 | $121.71 saved |

Inspect the interactive trajectory diff report locally at [benchmarks/mcpbench-filesystem-before-after.html](benchmarks/mcpbench-filesystem-before-after.html) or live at [hugonis.me/benchmarks](https://hugonis.me/benchmarks/).

## 15-Server Token Tax Benchmark

Across 15 popular open-source MCP servers (248 tools across npm, PyPI, and Rust), eager schemas ranged from 52 to 59,085 tokens:

- **1,136× manifest spread**: `server-postgres` used 52 tokens (Grade A) while `cua-driver` consumed 59,085 tokens (46.2% of a 128K window, Grade F).
- **Typical 5-server coding stack**: `filesystem`, `git`, `playwright`, `github`, and `context7` together burn 20,733 tokens every turn before turn 1.
- **Cold-prefill latency cliff**: Growing a catalog from 26 to 100 real OSS tools slowed first-turn prefill by 5.2× to 7.4×.

Browse the full dataset in [benchmarks/2026-mcp-token-tax-report.html](benchmarks/2026-mcp-token-tax-report.html) and [benchmarks/README.md](benchmarks/README.md).

## Programmatic API & Tests

Requires Node.js 22+ from a local checkout or installed package:

```js
import { auditTools, evaluateToolSearch, runSuite, compareRuns } from "mcpbench";
```

Run the test suite:

```bash
npm test
```

## Paid 48h MCP Audit & PR

The CLI is 100% open-source with zero caps. For teams that want [Hugonis](https://hugonis.me/benchmarks/#audit-funnel) to handle optimization directly, we offer a flat **$249 48-hour MCP Audit & PR** billed via Polar.sh. You receive an interactive Before vs After HTML diff report and a drop-in optimization pull request keeping existing tests green, refunded if we miss 48 hours or show no measurable lift.

## License

[MIT](LICENSE). Pure open-source with zero caps on models, cases, trials, or servers.
