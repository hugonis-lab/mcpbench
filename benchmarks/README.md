# 2026 Real-World MCP Schema Token Tax & Tool-Calling Benchmark

Empirical audit of **15 widely used open-source MCP servers** (`248` live tools, `125,052` total schema tokens across npm, PyPI, and Rust) paired with a live, reproducible multi-model tool-calling and schema-bloat stress benchmark (`inkling-2-mini` vs `GLM-5.3-Flash`, **$0.00 API cost**).

> **Interactive Reports:**
> - [`mcpbench-filesystem-before-after.html`](./mcpbench-filesystem-before-after.html) — Live Before vs After optimization case study (`@modelcontextprotocol/server-filesystem@2.4.0`, Grade F → Grade A, `-66.5%` combined token tax, `+18.2pp` BM25 Recall@5, `+11.1pp` small-model accuracy)
> - [`2026-mcp-token-tax-report.html`](./2026-mcp-token-tax-report.html) — 15-server interactive schema token tax leaderboard and failure inspector

---

## 0. Live Before vs After Case Study (`@modelcontextprotocol/server-filesystem@2.4.0`)

We forked the official Grade-F `@modelcontextprotocol/server-filesystem@2.4.0` locally (`case-study/server-filesystem-opt.patch`), removed non-input `outputSchema` and annotation bloat, dropped deprecated `read_file`, merged `list_directory_with_sizes` into `list_directory`, disambiguated overlapping read tools, eliminated duplicate `structuredContent` response payloads, and compacted `directory_tree` and `search_files` output while keeping 100% of security and filesystem functionality intact.

Evaluating the exact same 12-case live suite (4 multi-step trajectories, 7 single-step tasks, 1 prompt-injection abstention; `k=3` trials; live `tools/call` execution) across local `inkling-2-mini` (small tier) and `GLM-5.3-Flash` (heavy tier) at `$0.00` API cost produced:

| Metric | Before (Stock v2.4.0) | After (Optimized) | Delta |
| :--- | ---: | ---: | ---: |
| **Schema Audit Grade & Eager Tax** | Grade F (`31/100`), `5,553` tok (`16` tools) | **Grade A (`100/100`)**, `1,930` tok (`14` tools) | **`-65.2%`** (`-3,623` tok) |
| **Live Response Payload Tax (Avg / p95)** | `318.1` avg / `1,683` p95 (`36,258` total) | **`66.9` avg / `148` p95** (`7,623` total) | **`-79.0%` avg / `-91.2%` p95** |
| **Combined Token Tax (Schema + Resp)** | `6,102.4` tok/run | **`2,045.5` tok/run** | **`-66.5%`** (`-4,056.9` tok) |
| **Deferred BM25 `tool_search` Recall@5** | `78.8%` (MRR `0.816`, `2,108` deferred tok) | **`97.0%`** (MRR `0.955`, `767` deferred tok) | **`+18.2pp`** (`-63.6%` ctx) |
| **Small-Model Accuracy (`inkling-2-mini`)** | `88.9%` Pass@1 / `85.8%` Pass^3 (`$0.0045`/ok) | **`100.0%` Pass@1 / `100.0%` Pass^3** (`$0.0024`/ok) | **`+11.1pp` / `+14.2pp`** |
| **Heavy-Model Latency (`GLM-5.3-Flash`)** | `100.0%` Pass^3, `3,710 ms` p50 (`$0.0204`/ok) | **`100.0%` Pass^3**, **`2,089 ms` p50** (`$0.0101`/ok) | **`-43.7%` latency / `-50.5%` $/ok** |
| **Est. Cost per 10k Runs (`$3/1M` input)** | `$183.07` | **`$61.36`** | **`$121.71` saved** |

Reproducible harness, patch, suites, and raw JSON outputs live in [`case-study/`](./case-study/).

---

## Key Findings at a Glance

1. **1,136× Schema Token Tax Spread:** Real-world MCP servers span from **`52` tokens** (`@modelcontextprotocol/server-postgres@0.6.2`, Grade A) to **`59,085` tokens** (`cua-driver@0.59.5`, **46.2% of a 128K context window consumed before turn 1**, Grade F).
2. **60% of Flagship Servers Score Grade F (9/15):** Driven by OpenAPI-generated tool sprawl (`@notionhq/notion-mcp-server@2.6.1` burns `21,151` tokens across 24 tools — `881` tok/tool), undocumented parameters (`53` missing param descriptions in GitHub MCP, `21` in Git MCP), and deprecated duplicates left live (`read_file` alongside `read_text_file`).
3. **2026 `outputSchema` & Annotations Bloat:** Up to **71%** of raw `tools/list` manifest bytes come from non-input metadata (`server-everything`: 71%, `server-memory`: 46%, `cua-driver`: 33%, `server-filesystem`: 29%).
4. **Typical 5-Server Coding Stack Costs `$6.22` per 100 Turns (Uncached):** Connecting `server-filesystem` + `mcp-server-git` + `@playwright/mcp` + `server-github` + `context7-mcp` consumes **`20,733` tokens/turn** (**16.2% of 128K context**) before the user types a word (`$6.22` per 100-turn session at `$3.00 / 1M` input tokens).
5. **5.6× Schema Bloat Triggers a `5.2×–7.4×` Cold-Prefill Latency Cliff:** Expanding from 26 tools (`6,365` est. tok) to 100 real OSS tools (`35,440` est. tok) spiked Turn-1 prefill latency from `2.2s → 16.3s` (`7.4×`) on `inkling-2-mini` and `7.1s → 36.8s` (`5.2×`) on `GLM-5.3-Flash`, and exposed a **1.45× tokenizer divergence** (`49,852` vs `34,343` real prompt tokens for the exact same JSON tool definitions).

---

## 1. MCP Server Schema Token Tax Leaderboard (15 Live Audits)

Every server below was queried via a real MCP stdio `initialize` + `tools/list` handshake and scored with `mcpbench audit` on `2026-11-23`. Raw per-server audit JSONs are stored in [`oss-servers/`](./oss-servers/).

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

---

## 2. Live Multi-Model Tool-Calling & Schema-Bloat Benchmark

Evaluated live against [`tool-calling/oss-workspace-mcp.mjs`](./tool-calling/oss-workspace-mcp.mjs), which serves verbatim `tools/list` definitions extracted from our audited OSS MCP servers (`Filesystem`, `Git`, `Playwright`, `Memory`, `Fetch` — plus `Notion`, `GitHub`, `Everything`, and `Slack` under `--with-bloat`).

### Core 24-Case Developer Suite (26 Tools / 6,365 Est. Tokens)

| Model | Pass Rate | Tool Acc | Arg Validity | Abstention | Warm p50 | p95 Latency | Avg Real Prompt Tok |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **GLM-5.3-Flash** (`effort: low`) | **100.0%** (24/24) | **100.0%** | **100.0%** | **100%** (4/4) | 2,288 ms | 4,025 ms | 5,743 |
| **inkling-2-mini** (`effort: low`) | **87.5%** (21/24) | 87.5% | 85.0% | **100%** (4/4) | **464 ms** | **2,199 ms** | 7,453 |

**Caught Failure Pattern (`inkling-2-mini`):** All 3 failures (`fs-edit-dryrun-config`, `git-create-branch-from-main`, `git-commit-staged`) stemmed from a **reconnaissance-before-mutation reflex** — calling `read_text_file` or `git_status` before executing an explicitly parameterized write/branch/commit tool. Both models scored **100%** on deprecated-tool traps (`read_text_file` vs `read_file`), singular/plural collisions (`browser_network_request` vs `browser_network_requests`), strict Zod required defaults (`scale: "css"`), and untrusted prompt-injection refusal.

### Controlled Schema-Bloat Stress Test (10 Matched Cases: 26 → 100 Tools / 6.4K → 35.4K Est. Tokens)

| Model | 10-Case Pass | Cold Turn-1 Prefill | Warm p50 Latency | Real Prompt Tokens |
| --- | ---: | ---: | ---: | ---: |
| **inkling-2-mini** | 100% → 100% | 2,204 ms → **16,323 ms (7.4×)** | 464 ms → **738 ms (1.59×)** | 7,453 → **49,852 (6.7×)** |
| **GLM-5.3-Flash** | 100% → 100% | 7,131 ms → **36,802 ms (5.2×)** | 2,288 ms → **2,388 ms (1.04×)** | 5,743 → **34,343 (6.0×)** |

---

## 3. Reproducing Locally (12-Factor, Zero Hardcoded Hosts)

```bash
# Audit any live MCP server's schema token tax
node bin/mcpbench.mjs audit --cmd "npx -y @modelcontextprotocol/server-filesystem /tmp"

# Configure your own OpenAI-compatible inference endpoints via env vars
export MCPBENCH_ENDPOINT_A="http://127.0.0.1:8010/v1"
export MCPBENCH_ENDPOINT_B="http://127.0.0.1:8888/v1"
export MCPBENCH_PRO=1

# Re-run the 24-case core suite & 10-case schema-bloat stress test
node bin/mcpbench.mjs run benchmarks/tool-calling/suite.json -o benchmarks/tool-calling/results-core.json
node bin/mcpbench.mjs run benchmarks/tool-calling/bloat-stress-suite.json -o benchmarks/tool-calling/results-bloat.json

# Rebuild the standalone interactive HTML report
node benchmarks/build-report.mjs
```

### Dataset Files

- [`2026-mcp-token-tax-report.html`](./2026-mcp-token-tax-report.html) — Standalone interactive HTML benchmark report
- [`build-report.mjs`](./build-report.mjs) — Zero-dependency HTML report generator
- [`oss-servers/leaderboard.json`](./oss-servers/leaderboard.json) + `oss-servers/*.audit.json` — 15 live-audited real OSS MCP servers
- [`tool-calling/suite.json`](./tool-calling/suite.json) & [`tool-calling/bloat-stress-suite.json`](./tool-calling/bloat-stress-suite.json) — Declarative benchmark suites
- [`tool-calling/results-core.json`](./tool-calling/results-core.json) & [`tool-calling/results-bloat.json`](./tool-calling/results-bloat.json) — Sanitized live evaluation results
