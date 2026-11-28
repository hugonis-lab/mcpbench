# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :---: |
| `0.2.x` / `main` | Yes |
| `< 0.2.0` | No |

## Threat Model

`mcpbench` is a local-first CLI for auditing MCP servers and benchmarking tool calls. It connects to user-specified MCP servers and optional LLM endpoints.

- **MCP execution boundary (`src/mcp-client.mjs`)**: `audit` and `run` launch stdio commands or call Streamable HTTP MCP servers given by the operator. Treat third-party suites and remote tool responses as untrusted input.
- **HTML reports (`src/report-html.mjs`, `src/compare.mjs`)**: Generated reports embed tool names, schemas, prompts, and tool outputs inside self-contained HTML files. All dynamic fields must be strictly escaped to prevent XSS.
- **Provider credentials (`src/providers.mjs`)**: Optional API keys (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`) load from environment variables. Keys must never appear in stdout, result JSON, or HTML reports.

## What Counts as a Security Issue

Report issues privately when they involve any of the following:

- **Stored XSS in HTML reports**: Crafted MCP schemas, server names, or tool outputs breaking out of HTML or script blocks in generated reports.
- **Command or argument injection**: Untrusted MCP tool replies or suite fields causing unexpected shell execution in `mcp-client.mjs` or `runner.mjs`.
- **Credential exposure**: Provider API keys, auth headers, or bearer tokens written to result JSON, diff Markdown, HTML reports, or error logs.
- **Parser denial of service**: Prototype pollution in `src/yaml-lite.mjs` or runaway CPU and memory use on crafted schemas or JSON-RPC streams.

## Reporting a Vulnerability

Do **not** open a public issue or pull request with exploit payloads or real API keys.

- **Upstream repository (GitHub)**: Send a private report via [GitHub Private Vulnerability Reporting](https://github.com/hugonis-lab/mcpbench/security/advisories/new).
- **Self-hosted Forgejo mirrors**: Contact the maintainers privately instead of opening a public issue. Maintainers coordinate fixes before public disclosure.

Include these details in your report:

1. The affected command or module (`src/report-html.mjs`, `src/mcp-client.mjs`, `src/yaml-lite.mjs`, or another file).
2. Minimal reproduction steps using synthetic schemas or fixtures (`example.com`, `127.0.0.1`, fake keys — never live secrets).
3. Observed vs. expected output, along with your Node.js version and OS.

## Disclosure Process

- Maintainers aim to reply to private reports within 3 business days.
- Confirmed bugs get regression tests in `tests/` and an entry in [`CHANGELOG.md`](CHANGELOG.md).
- Keep details private until a fix ships or a disclosure date is agreed upon.

## Operational Hygiene Reminders

- Keep `.env` files and provider API keys outside Git with `0600` permissions.
- Inspect third-party benchmark suites before running them with `--cmd` stdio servers or hosted providers.
- Never bypass Git hygiene hooks with `git commit --no-verify` or `git push --no-verify`.
