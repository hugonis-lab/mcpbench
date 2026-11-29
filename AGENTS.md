# mcpbench Agent Contract

Zero-dependency Node.js (`>= 22`) ESM CLI and library that measures MCP eager schema token tax (`A`-`F`), deferred BM25/hybrid `tool_search` recall, `tools/call` response token overhead, and multi-step `Pass^k` reliability with standalone HTML diff reports and CI regression gates.

Repo-local invariants that are not obvious from reading a single file. Update this file in the same commit whenever an invariant changes.

## 1. Zero Runtime Dependencies

Keep `mcpbench` runnable on plain Node.js `>= 22.0.0` ESM built-ins (`node:test`, `fetch`) with zero external runtime or dev npm packages in [`package.json`](package.json).

**Why:** Zero npm dependencies keep `npx mcpbench` installs instantaneous, deterministic, and free of transitive supply-chain risk.

## 2. Public Export & Package Manifest Parity

Keep `package.json` `"exports"`, `"files"`, [`src/index.mjs`](src/index.mjs), and `tests/package-exports.test.mjs` updated whenever adding, moving, or renaming modules under `src/`, and confirm `npm run pack:check` passes cleanly.

**Why:** External ESM consumers and the published npm tarball depend on exact subpath exports and clean packaged file lists.

## 3. Offline-First HTML Reports & Hermetic Tests

- Reports emitted by `src/report-html.mjs` and `src/compare.mjs` must remain self-contained offline HTML with zero external CDN requests, APCA-checked dark/light contrast, and zero Unicode emojis.
- Every test in `tests/*.test.mjs`, `npm run smoke`, and `npm run bench:gate` must run strictly offline against loopback stubs with zero external API keys or network calls.

**Why:** CI and local pre-commit checks validate every audit, diff, stress, and report path deterministically without burning model quota.

## 4. Tier-0 Autonomy & Verification Status

- **Tier-0 (safe, reversible local execution):** Full `node --test` unit/integration suite, offline smoke and gate benchmarks, npm package manifest verification, CLI smoke check, and strict `repo-guard` hygiene audit run locally with zero network calls or credentials.
- **Externally gated:** Publishing to the npm registry (`npm publish`) and pushing to public GitHub remotes require explicit operator approval.

## 5. 12-Factor, Privacy & Zero-Emoji Hygiene

- Read local inference URLs, model IDs, and optional BYOK provider keys strictly from environment variables documented in [`.env.example`](.env.example).
- Never commit `.env` files, SQLite/DB artifacts, personal names, hardcoded user home directory paths, private hostnames, tailnet domains, private LAN IPs, or live API keys.
- Keep `bin/mcpbench.mjs` executable (`test -x bin/mcpbench.mjs`), keep CLI output, generated HTML reports, and docs free of Unicode emojis, and never bypass Git hooks with `--no-verify`.
- Record user-visible additions, scoring changes, and fixes under `## [Unreleased]` in [`CHANGELOG.md`](CHANGELOG.md), and follow [`CONTRIBUTING.md`](CONTRIBUTING.md).

**Why:** Enforces the portability and zero-leak checks mirrored in both Forgejo and GitHub Actions CI.

## Verification

Run the unit/integration suite, offline smoke and benchmark gate, package manifest check, CLI check, and strict hygiene audit (matching `.forgejo/workflows/ci.yml`, `.github/workflows/ci.yml`, and `CONTRIBUTING.md`):

```bash
npm test
npm run smoke
npm run bench:gate
npm run pack:check
node bin/mcpbench.mjs --help >/dev/null
repo-guard audit-repo --strict .
```
