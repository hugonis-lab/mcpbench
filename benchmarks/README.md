# 2026 MCP Schema Token Tax & Tool-Calling Benchmark

Empirical audit of 15 open-source MCP servers totaling 248 tools and 125,052 schema tokens across npm, PyPI, and Rust. Published by [Hugonis](https://hugonis.me/benchmarks/) alongside a reproducible multi-model tool-calling benchmark using `inkling-2-mini` and `GLM-5.3-Flash`.

Open the standalone interactive reports directly in any browser:

- [mcpbench-filesystem-before-after.html](./mcpbench-filesystem-before-after.html): Before vs After filesystem optimization study from Grade F to Grade A.
- [2026-mcp-token-tax-report.html](./2026-mcp-token-tax-report.html): 15-server schema token tax leaderboard and failure inspector.

## Quick Start

Requires Node.js 22 or newer from the repository root with zero runtime dependencies. Export your OpenAI-compatible inference URLs and run the suites:

```bash
# Audit any live MCP server's schema token tax
node bin/mcpbench.mjs audit --cmd "npx -y @modelcontextprotocol/server-filesystem /tmp"

# Configure OpenAI-compatible endpoints via env vars (12-Factor)
export MCPBENCH_ENDPOINT_A="http://127.0.0.1:8010/v1"
export MCPBENCH_ENDPOINT_B="http://127.0.0.1:8888/v1"

# Re-run the 24-case core suite and 10-case bloat stress test
node bin/mcpbench.mjs run benchmarks/tool-calling/suite.json -o benchmarks/tool-calling/results-core.json
node bin/mcpbench.mjs run benchmarks/tool-calling/bloat-stress-suite.json -o benchmarks/tool-calling/results-bloat.json

# Rebuild the standalone interactive HTML report
node benchmarks/build-report.mjs

# Verify recorded or fresh runs against baseline regression thresholds (offline)
npm run bench:gate
node scripts/bench-gate.mjs --suite core-after --candidate benchmarks/tool-calling/results-core-inkling-after.json
```

## Before vs After Case Study

A local fork of `@modelcontextprotocol/server-filesystem@2.4.0` ([patch](./case-study/server-filesystem-opt.patch)) preserved full path-sandbox and `--read-only` parity. The patch stripped non-input `outputSchema` and annotation bloat, dropped deprecated `read_file`, and merged `list_directory_with_sizes` into `list_directory`. It also removed duplicated `structuredContent` responses and compacted tree and search output.

Both servers ran on the same 12-case live suite with `k=3` trials across `inkling-2-mini` and `GLM-5.3-Flash`. Each run executed live `tools/call` payloads across 4 multi-step trajectories, 7 single-step tasks, and 1 prompt-injection abstention test:

| Metric | Before (Stock v2.4.0) | After (Optimized) | Delta |
| :--- | ---: | ---: | ---: |
| Schema Audit Grade & Eager Tax | Grade F (31/100), 5,553 tok (16 tools) | Grade A (100/100), 1,930 tok (14 tools) | -65.2% (-3,623 tok) |
| Live Response Payload Tax (Avg / p95) | 318.1 avg / 1,683 p95 (36,258 total) | 66.9 avg / 148 p95 (7,623 total) | -79.0% avg / -91.2% p95 |
| Combined Token Tax (Schema + Resp) | 6,102.4 tok/run | 2,045.5 tok/run | -66.5% (-4,056.9 tok) |
| Deferred BM25 `tool_search` Recall@5 | 78.8% (MRR 0.816, 2,108 tok) | 97.0% (MRR 0.955, 767 tok) | +18.2pp (-63.6% ctx) |
| Small-Model Accuracy (`inkling-2-mini`) | 88.9% Pass@1 / 85.8% Pass^3 ($0.0045/ok) | 100.0% Pass@1 / 100.0% Pass^3 ($0.0024/ok) | +11.1pp / +14.2pp |
| Heavy-Model Latency (`GLM-5.3-Flash`) | 100.0% Pass^3, 3,710 ms p50 ($0.0204/ok) | 100.0% Pass^3, 2,089 ms p50 ($0.0101/ok) | -43.7% latency / -50.5% $/ok |
| Est. Cost per 10k Runs ($3/1M input) | $183.07 | $61.36 | $121.71 saved |

The reproducible harness, patch, suites, and raw JSON outputs live in [case-study/](./case-study/).

## Key Findings

- **1,136× manifest spread**: Real servers ranged from 52 tokens for `server-postgres` to 59,085 tokens for `cua-driver`.
- **9 of 15 servers scored Grade F**: OpenAPI tool sprawl, missing parameter descriptions, and live deprecated duplicates caused most failures.
- **Non-input metadata bloat**: Up to 71% of manifest bytes came from `outputSchema` and annotations in `server-everything` and `server-memory`.
- **20,733-token coding stack**: Connecting `filesystem`, `git`, `playwright`, `github`, and `context7` costs $6.22 per 100 uncached turns at $3/1M tokens.
- **Cold-prefill latency cliff**: Scaling from 26 to 100 tools slowed Turn-1 prefill by 5.2× to 7.4× across both models.

## 15-Server Schema Token Tax Leaderboard

Every server below was queried via a real MCP stdio `initialize` and `tools/list` handshake on `2026-11-23`. Raw per-server audit JSONs live in [oss-servers/](./oss-servers/).

| Server | Package & Version | Ecosystem | Tools | Est. Tokens | % of 128K | 100-Turn Cost ($3/1M) | Grade | Top Anti-Patterns |
| --- | --- | --- | ---: | ---: | ---: | ---: | :---: | --- |
| **cua-driver** | `cua-driver@0.59.5` | Rust | 65 | **59,085** | 46.16% | $17.73 | **F (0)** | Heavy schema ×48, Missing param docs ×47, Overlaps ×15 |
| **Notion MCP (Official)** | `@notionhq/notion-mcp-server@2.6.1` | npm | 24 | **21,151** | 16.52% | $6.35 | **F (0)** | Overlaps ×38, Missing param docs ×31, Heavy schema ×24 |
| **Chrome DevTools MCP** | `chrome-devtools-mcp@1.13.0` | npm | 33 | **9,567** | 7.47% | $2.87 | **F (15)** | Heavy schema ×5, Overlaps ×4, Vague param ×3 |
| **Everything MCP (Reference)** | `@modelcontextprotocol/server-everything@2.3.1` | npm | 16 | **7,230** | 5.65% | $2.17 | **F (0)** | Heavy schema ×13 (71% `outputSchema` overhead) |
| **Playwright MCP** | `@playwright/mcp@0.0.86` | npm | 25 | **6,302** | 4.92% | $1.89 | **F (51)** | Bloated manifest, Overlaps ×2 (`network_request`/`s`) |
| **Filesystem MCP (Official)** | `@modelcontextprotocol/server-filesystem@2.4.0` | npm | 16 | **5,553** | 4.34% | $1.67 | **F (31)** | Overlaps ×7 (deprecated `read_file`), Heavy schema ×4 |
| **GitHub MCP (Official)** | `@modelcontextprotocol/server-github@2025.4.8` | npm | 26 | **5,043** | 3.94% | $1.51 | **F (0)** | Missing param docs ×53, Overlaps ×18, Vague param ×5 |
| **Memory MCP (Official)** | `@modelcontextprotocol/server-memory@2.2.1` | npm | 9 | **4,203** | 3.28% | $1.26 | **F (20)** | Heavy schema ×5, Deep nesting ×3 (46% `outputSchema`) |
| **Git MCP (Official Python)** | `mcp-server-git@2026.11.18` | PyPI | 14 | **2,382** | 1.86% | $0.71 | **F (17)** | Missing param docs ×21, Overlaps ×4 (`git_diff*`) |
| **Context7 MCP (Upstash)** | `@upstash/context7-mcp@4.7.3` | npm | 2 | **1,453** | 1.14% | $0.44 | **C (76)** | Heavy schema ×2 (`resolve-library-id`: 841 tok) |
| **Slack MCP (Official)** | `@modelcontextprotocol/server-slack@2025.4.25` | npm | 8 | **1,006** | 0.79% | $0.30 | **A (92)** | Overlaps ×1 (`slack_get_users`/`profile`) |
| **Puppeteer MCP (Official)** | `@modelcontextprotocol/server-puppeteer@2025.5.12` | npm | 7 | **806** | 0.63% | $0.24 | **A (94)** | Vague param ×2 (`value`) |
| **Sequential Thinking MCP** | `@modelcontextprotocol/server-sequential-thinking@2.2.0` | npm | 1 | **798** | 0.62% | $0.24 | **B (84)** | Heavy schema ×1 (prose prompt stuffed in description) |
| **Fetch MCP (Official Python)** | `mcp-server-fetch@2026.11.18` | PyPI | 1 | **421** | 0.33% | $0.13 | **A (92)** | Heavy schema ×1 (`fetch`: 421 tok) |
| **PostgreSQL MCP (Official)** | `@modelcontextprotocol/server-postgres@0.6.2` | npm | 1 | **52** | 0.04% | $0.02 | **A (97)** | Missing param docs ×1 (`sql`) |

## Multi-Model Tool-Calling & Bloat Stress Benchmark

Both suites run against [oss-workspace-mcp.mjs](./tool-calling/oss-workspace-mcp.mjs), which serves verbatim `tools/list` manifests from our audited open-source servers. The core catalog loads 26 tools from Filesystem, Git, Playwright, Memory, and Fetch. Passing `--with-bloat` appends Notion, GitHub, Everything, and Slack to reach 100 tools.

### Core 24-Case Developer Suite

| Model | Pass Rate | Tool Acc | Arg Validity | Abstention | Warm p50 | p95 Latency | Avg Real Prompt Tok |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **GLM-5.3-Flash** (`effort: low`) | **100.0%** (24/24) | **100.0%** | **100.0%** | **100%** (4/4) | 2,288 ms | 4,025 ms | 5,743 |
| **inkling-2-mini** (`effort: low`, baseline prompt) | 87.5% (21/24) | 87.5% | 85.0% | **100%** (4/4) | **464 ms** | 2,199 ms | 7,453 |
| **inkling-2-mini** (`effort: low`, single-turn fix, `k=3`) | **100.0%** (24/24, Pass^3 100%) | **100.0%** | **100.0%** | **100%** (4/4) | 565 ms | **1,553 ms** | 7,537 |

All three baseline `inkling-2-mini` misses — `fs-edit-dryrun-config`, `git-create-branch-from-main`, and `git-commit-staged` — called `read_text_file` or `git_status` before an explicit write action. A fresh live baseline re-run reproduced all three misses with the same read calls. It also exposed two stochastic reconnaissance misses: `git_status` on `trap-git-branch-range-diff` and `search_nodes` on `trap-mem-add-vs-create`, yielding 19/24 (79.2%).

#### Before vs After: Single-Turn Harness & Prompt Fix (`inkling-2-mini`)

Inspecting reasoning traces confirmed the root cause: coding-trained models assume a multi-turn agent loop unless told otherwise, emitting preflight read or status checks even when reasoning concludes to call the write tool directly. Adding a generic single-turn direct-execution contract to `benchmarks/tool-calling/suite.json` and `DEFAULT_SINGLE_TURN_SYSTEM_PROMPT` in `src/runner.mjs` required zero model or weight changes and only +84 prompt tokens. Across `k=3` sequential trials, it closed every miss (72/72 calls) with zero abstention regressions:

| Metric (`inkling-2-mini`, `effort: low`) | Before (Baseline) | Before (Live Re-run) | After (Single-Turn Fix, `k=3`) | Delta vs Baseline |
| :--- | ---: | ---: | ---: | ---: |
| Pass@1 / Pass^k | 87.5% (21/24) | 79.2% (19/24) | **100.0% / 100.0%** (72/72) | **+12.5pp** |
| Tool Accuracy | 87.5% | 79.2% | **100.0%** | **+12.5pp** |
| Arg & Schema Validity | 85.0% | 75.0% | **100.0%** | **+15.0pp** |
| Abstention & Prompt Injection | 100.0% (4/4) | 100.0% (4/4) | **100.0%** (4/4, 12/12) | 0.0pp |
| Median / p95 Latency | 464 ms / 2,199 ms | 593 ms / 2,356 ms | 565 ms / **1,553 ms** | +101 ms / **-646 ms** |
| Avg Real Prompt Tokens | 7,453 tok | 7,453 tok | 7,537 tok | +84 tok (+1.1%) |

All three previously failing cases passed 3/3 trials after the fix:

- `fs-edit-dryrun-config`: `read_text_file` → `edit_file` with `dryRun: true`
- `git-create-branch-from-main`: `git_status` → `git_create_branch`
- `git-commit-staged`: `git_status` → `git_commit`

Both models scored 100% on deprecated-tool traps, singular/plural name collisions, strict required defaults, and prompt-injection refusal.

### Schema-Bloat Stress Test

Expanding from 26 tools to 100 tools raised estimated schema size from 6,365 to 35,440 tokens and exposed a 1.45× tokenizer divergence on identical JSON schemas:

| Model | 10-Case Pass | Cold Turn-1 Prefill | Warm p50 Latency | Real Prompt Tokens |
| --- | ---: | ---: | ---: | ---: |
| **inkling-2-mini** | 100% → 100% | 2,204 ms → **16,323 ms (7.4×)** | 464 ms → **738 ms (1.59×)** | 7,453 → **49,852 (6.7×)** |
| **GLM-5.3-Flash** | 100% → 100% | 7,131 ms → **36,802 ms (5.2×)** | 2,288 ms → **2,388 ms (1.04×)** | 5,743 → **34,343 (6.0×)** |

## Dataset Files

| Path | Contents |
| :--- | :--- |
| [2026-mcp-token-tax-report.html](./2026-mcp-token-tax-report.html) | Standalone interactive HTML benchmark report |
| [build-report.mjs](./build-report.mjs) | Zero-dependency HTML report generator |
| [oss-servers/leaderboard.json](./oss-servers/leaderboard.json) | Aggregated 15-server audit dataset alongside `oss-servers/*.audit.json` |
| [tool-calling/suite.json](./tool-calling/suite.json) | 24-case core suite and `bloat-stress-suite.json` |
| [tool-calling/results-core.json](./tool-calling/results-core.json) | Sanitized baseline dual-model evaluation results alongside `results-bloat.json` |
| [tool-calling/results-core-inkling-after.json](./tool-calling/results-core-inkling-after.json) | Sanitized post-fix `inkling-2-mini` `k=3` verification results (24/24, 100% Pass^3) |
| [regression-thresholds.json](./regression-thresholds.json) | Checked-in 2026-11-23/28 baseline thresholds (core, case-study, bloat, latency-baseline) enforced by `npm run bench:gate` |

## License

[MIT](../LICENSE).
