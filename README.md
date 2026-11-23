# mcpbench

Measure MCP tool-calling reliability and schema token bloat across LLMs before you ship.

`mcpbench` connects to real stdio or Streamable HTTP MCP servers, audits how many prompt tokens their tool schemas consume, runs declarative tool-calling assertions across models, and generates standalone interactive HTML heatmaps.

## Installation

Requires Node.js 22 or newer with zero runtime npm dependencies.

```bash
chmod +x bin/mcpbench.mjs
ln -sf "$PWD/bin/mcpbench.mjs" "$HOME/.local/bin/mcpbench"
```

## Quick Start

Audit an MCP server's prompt token cost and schema quality:

```bash
mcpbench audit --cmd "node examples/demo-ops-mcp.mjs"
```

Run a multi-model benchmark suite and emit a standalone HTML report:

```bash
mcpbench run examples/ops-suite.json \
  -o examples/sample-results.json \
  --report examples/sample-report.html
```

Generate an adversarial stress suite from any live server and gate CI on regressions:

```bash
mcpbench stress examples/ops-suite.json -o stress-suite.json
mcpbench diff base.json head.json --fail-on-regression --format markdown
```

## What It Does

| Command | Purpose |
| :--- | :--- |
| `mcpbench audit` | Counts manifest bytes, estimated prompt tokens, nesting depth, and untyped params; assigns an `A`–`F` grade |
| `mcpbench run` | Tests OpenAI-compatible and Anthropic models against declarative assertions (`expectTool`, `expectNoTool`, `expectArgs`, JSON-Schema validation) |
| `mcpbench stress` | Auto-generates abstention, similar-tool disambiguation, and prompt-injection test cases from live schemas |
| `mcpbench diff` | Compares two result files, formats terminal or Markdown PR tables, and exits `1` on regressions |
| `mcpbench report` | Builds a zero-CDN interactive HTML heatmap with a clickable tool-call failure inspector |

## Empirical Benchmark Highlights

We audited 15 popular open-source MCP servers (248 tools across npm, PyPI, and Rust) and ran live head-to-head tool-calling benchmarks:

- **1,136× token spread**: Tool manifests ranged from `52` tokens (`server-postgres`, Grade A) up to `59,085` tokens (46% of a 128K context window before turn 1, Grade F).
- **Typical 5-server coding stack**: `filesystem`, `git`, `playwright`, `github`, and `context7` together cost `20,733` tokens every turn.
- **Schema-bloat latency tax**: Growing a manifest from 26 to 100 tools multiplied cold first-turn prefill latency by `5.2×` to `7.4×`.

Explore the full dataset and interactive explorer:
- [benchmarks/2026-mcp-token-tax-report.html](benchmarks/2026-mcp-token-tax-report.html) — Standalone interactive leaderboard and failure inspector
- [benchmarks/README.md](benchmarks/README.md) — Full tables, methodology, and reproduction steps

## Bundled DevOps Reference Suite

The included 10-tool DevOps server (`examples/demo-ops-mcp.mjs`, Grade B, 1,893 est. tokens) ships with 12 normal, abstention, and adversarial test cases. Open [examples/sample-report.html](examples/sample-report.html) to inspect sample results locally:

| Model | Pass Rate | Tool Accuracy | Arg Validity | Abstention | Median Latency |
| :--- | ---: | ---: | ---: | ---: | ---: |
| **Inkling-2-Mini** (`low`) | **91.7%** (11/12) | 91.7% | 87.5% | **100%** (4/4) | **656 ms** |
| **GLM-5.3-Flash** (`low`) | **91.7%** (11/12) | 91.7% | **100%** | 75% (3/4) | 2,043 ms |

## Development & Tests

```bash
npm test
```

## License

MIT. Includes an optional tier adapter in `src/license.mjs` supporting `MCPBENCH_LICENSE`, `~/.config/mcpbench/license.json`, or `MCPBENCH_PRO=1` for local development.
