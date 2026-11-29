# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Initial zero-dependency 12-Factor `mcpbench` CLI, matrix runner, and HTML benchmark report.
- MCP Schema Token Tax and multi-model tool-calling benchmark suite.
- Upgraded `v0.2.0` evaluation engine, npm package metadata, MIT `LICENSE`, and smoke benchmark.
- Live Before/After filesystem MCP case study with diff card layout.
- Forgejo Actions CI workflow with strict `repo-guard` audit, unit tests, and `npm pack` check.
- GitHub Actions CI workflow (`.github/workflows/ci.yml`) mirroring Node 22/24 `node --test`, smoke benchmark, `npm pack` manifest, CLI, and portability/hygiene gates on every push and pull request.
- Root open-source community and security policies (`CONTRIBUTING.md`, `SECURITY.md`, and `CODE_OF_CONDUCT.md`).
- Root repository agent contract (`AGENTS.md`) capturing invariants, Tier-0 status, verification commands, and strict `repo-guard` hygiene rules.

### Changed
- Hardened 12-Factor configuration and polished documentation through `copydesk` / `readme-gate`.

### Fixed
- Updated report styling to pass 4-tier `ui-gate` APCA contrast, 44px Fitts targets, and 3+2 bento KPI grid checks.
- Added single-turn direct-execution default system prompt (`DEFAULT_SINGLE_TURN_SYSTEM_PROMPT` / `resolveDefaultSystemPrompt`) in `src/runner.mjs` and updated `benchmarks/tool-calling/suite.json` to close all three `inkling-2-mini` read-before-write misses (`87.5%` → `100.0%` Pass@1 / `100.0%` Pass^3 across 24 cases).
