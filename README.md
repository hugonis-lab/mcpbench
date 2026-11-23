# mcpbench

Measure real-usage MCP reliability, deferred tool discoverability, and end-to-end token cost before you ship.

`mcpbench` connects to stdio or Streamable HTTP MCP servers to audit schema and live `tools/call` response token tax. It also scores BM25 + regex deferred tool search, runs multi-step trajectories across models, and exports standalone dark/light executive diff reports.

## Installation

Requires Node.js 22 or newer with zero runtime npm dependencies.

```bash
chmod +x bin/mcpbench.mjs
ln -sf "$PWD/bin/mcpbench.mjs" "$HOME/.local/bin/mcpbench"
```

## Quick Start

Audit an MCP server's eager schema cost and deferred `tool_search` discoverability:

```bash
mcpbench audit --cmd "node examples/demo-ops-mcp.mjs"
```

Run a multi-model benchmark suite (with live `tools/call` payload measurement and `k` trials for `Pass^k`):

```bash
mcpbench run examples/ops-suite.json \
  --trials 3 \
  -o examples/sample-results.json \
  --report examples/sample-report.html
```

Compare two runs and build a zero-CDN interactive Before vs After executive diff report:

```bash
mcpbench compare before.json after.json --report diff.html
```

Generate an adversarial stress suite from any live server and gate CI on regressions:

```bash
mcpbench stress examples/ops-suite.json -o stress-suite.json
mcpbench diff base.json head.json --fail-on-regression --format markdown
```

## What It Does

| Command | Purpose |
| :--- | :--- |
| `mcpbench audit` | Scores schema token tax (`A`–`F`), nesting depth, and deferred `tool_search` Recall@3, Recall@5, and MRR |
| `mcpbench run` | Runs single-step assertions and 3–5+ step trajectories, measuring live `tools/call` response tokens, `Pass@1`, `Pass^k`, and `$/Success` |
| `mcpbench compare` | Compares Before vs After runs into a zero-CDN dark/light HTML executive diff report with trajectory replay and top trimmed tools |
| `mcpbench stress` | Auto-generates abstention, similar-tool disambiguation, and prompt-injection test cases from live schemas |
| `mcpbench diff` | Formats terminal or Markdown PR tables and exits `1` on pass-rate or schema-bloat regressions |
| `mcpbench report` | Builds a standalone interactive HTML matrix report with a clickable tool-call inspector |

## Empirical Benchmark Highlights

We audited 15 popular open-source MCP servers (248 tools across npm, PyPI, and Rust) and ran live head-to-head tool-calling benchmarks:

- **1,136× token spread**: Tool manifests ranged from `52` tokens (`server-postgres`, Grade A) up to `59,085` tokens (46% of a 128K context window before turn 1, Grade F).
- **Typical 5-server coding stack**: `filesystem`, `git`, `playwright`, `github`, and `context7` together cost `20,733` tokens every turn.
- **Schema-bloat latency tax**: Growing a manifest from 26 to 100 tools multiplied cold first-turn prefill latency by `5.2×` to `7.4×`.

Explore the full dataset and interactive explorer:
- [benchmarks/2026-mcp-token-tax-report.html](benchmarks/2026-mcp-token-tax-report.html) — Standalone interactive leaderboard and failure inspector
- [benchmarks/README.md](benchmarks/README.md) — Full tables, methodology, and reproduction steps

## Development & Tests

```bash
npm test
```

## License

MIT. 100% open-source with no artificial caps on models, cases, trials, or servers.
