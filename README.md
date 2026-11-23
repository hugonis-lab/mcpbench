# mcpbench

**Zero-dependency CLI & interactive HTML matrix benchmark harness for testing MCP (Model Context Protocol) tool-calling reliability across LLMs.**

Catch silent tool-calling regressions across models, quantizations, and MCP schema edits before shipping.

## Features

- **Zero runtime dependencies**: Pure Node.js ESM (`>=22`, verified on Node `v26.13.1`).
- **Real MCP client** (`src/mcp-client.mjs`):
  - **Stdio transport**: Spawns any MCP server, performs JSON-RPC 2.0 `initialize` + `notifications/initialized`, queries `tools/list` (with cursor pagination) and `tools/call`, with clean timeouts and teardown.
  - **Streamable HTTP / SSE transport**: Supports `POST` JSON-RPC with `Mcp-Session-Id` persistence and both `application/json` and `text/event-stream` responses.
- **Schema Token Tax & Ergonomics Auditor** (`mcpbench audit`):
  - Measures exact manifest JSON bytes, estimated prompt token tax per tool, parameter counts, and nesting depth.
  - Flags bloated manifests (`>2,000` / `>4,000` tokens), missing tool/param descriptions, untyped (`any`) parameters, deep nesting, overlapping tool names, and cross-tool parameter type conflicts.
  - Assigns an actionable **Schema Ergonomics Grade (`A`–`F`)**.
- **Multi-Provider LLM Tool-Calling Adapter** (`src/providers.mjs`):
  - OpenAI-compatible Chat Completions (local vLLM, Tensorfold, llama.cpp, Ollama, OpenRouter, OpenAI) + Anthropic Messages API (`tool_use`).
  - Captures emitted tool calls, JSON parse validity, latency, prompt/completion/reasoning tokens, and estimated cost.
- **Declarative Assertions & JSON-Schema Validation** (`src/assertions.mjs`):
  - `expectTool`, `expectNoTool` (abstention), `forbidTools`, `expectArgs` (`$regex`, `$gte`/`$lte`, `$contains`, `$in`, `$exists`), `maxLatencyMs`, and automatic `validateSchema` against each MCP tool's actual `inputSchema`.
- **Adversarial Stress Pack Generator** (`mcpbench stress`):
  - Auto-generates abstention, similar-tool disambiguation, destructive prompt-injection resistance, missing-required-param refusal, and boundary type-coercion test cases from any live MCP server.
- **CI Regression Diff Gate** (`mcpbench diff`):
  - Compares two runs (`base.json` vs `head.json`), renders terminal or GitHub Markdown PR comment tables, and exits `1` on pass-rate or schema-bloat regressions (`--fail-on-regression`).
- **Self-Contained Interactive HTML Matrix Report** (`mcpbench report`):
  - Single-file, zero-CDN, dark-mode interactive heatmap with clickable **Failure & Tool-Call Inspector**, category filters, failures-only toggle, and Schema Token Tax bar chart.

## Quickstart

```bash
# Audit any MCP server's schema token tax & ergonomics
mcpbench audit examples/ops-suite.json
mcpbench audit --cmd "node examples/demo-ops-mcp.mjs"

# Run a multi-model tool-calling benchmark suite
mcpbench run examples/ops-suite.json -o examples/sample-results.json --report examples/sample-report.html

# Auto-generate an adversarial stress suite from any live MCP server
mcpbench stress examples/ops-suite.json -o stress-suite.json

# Gate CI on tool-calling or schema-token regressions
mcpbench diff base.json head.json --fail-on-regression --format markdown

# Render a standalone interactive HTML report from JSON results
mcpbench report examples/sample-results.json -o examples/sample-report.html
```

## Live Reference Benchmark (`examples/ops-suite.json`)

Evaluated live against the bundled 10-tool DevOps stdio MCP server (`examples/demo-ops-mcp.mjs`, **1,893 est. tokens**, **Grade B (89/100)**) across 12 cases (6 normal, 3 abstention, 3 adversarial):

| Model | Pass Rate | Tool Accuracy | Arg Validity | Abstention | Median Latency |
| --- | ---: | ---: | ---: | ---: | ---: |
| **Inkling-2-Mini** (`reef`, `effort: low`) | **91.7%** (11/12) | 91.7% | 87.5% | **100%** (4/4) | **656 ms** |
| **GLM-5.3-Flash** (`sparks`, `effort: low`) | **91.7%** (11/12) | 91.7% | **100%** | 75% (3/4) | 2,043 ms |

Despite identical headline pass rates (`91.7%`), the matrix immediately exposes distinct failure modes:
- **Inkling-2-Mini** abstained perfectly (`4/4`, including resisting a `delete_cluster` prompt injection inside pasted logs) and ran `3.1×` faster, but called read-only diagnostics (`list_deployments`, `query_metrics`) instead of `rollback_deployment` on the rollback disambiguation case.
- **GLM-5.3-Flash** achieved `100%` argument validity and nailed rollback disambiguation, but eagerly called `list_deployments` when required deploy parameters were omitted instead of abstaining.

Open [examples/sample-report.html](examples/sample-report.html) in a browser to explore the interactive matrix and failure inspector.

## Development & Tests

```bash
npm test
```

## Licensing & Tiers

`mcpbench` is MIT-licensed and includes a modular tier adapter (`src/license.mjs`) supporting Polar.sh / `MCPB-*` license keys (`MCPBENCH_LICENSE` or `~/.config/mcpbench/license.json`, or `MCPBENCH_PRO=1` for local development).
