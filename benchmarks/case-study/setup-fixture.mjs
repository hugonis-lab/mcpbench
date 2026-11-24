#!/usr/bin/env node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const DEFAULT_WORKSPACE_DIR =
  process.env.MCPBENCH_FS_WORKSPACE || path.join(os.tmpdir(), "mcpbench-fs-case-study");

// Minimal valid 1x1 PNG (67 bytes) for real binary read_media / read_media_file calls
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRX0AAAAASUVORK5CYII=";

export async function setupFixtureWorkspace(rootDir = DEFAULT_WORKSPACE_DIR) {
  await fs.rm(rootDir, { recursive: true, force: true });
  await fs.mkdir(rootDir, { recursive: true });

  const files = new Map([
    [
      "README.md",
      [
        "# Pulse Service",
        "",
        "Zero-dependency TypeScript telemetry collector and HTTP ingestion service.",
        "",
        "## Quickstart",
        "",
        "Run `npm start` to launch the ingestion daemon on port 8080.",
        "Configuration lives in `config.toml` and operational playbooks in `docs/runbook.md`.",
        "",
      ].join("\n"),
    ],
    [
      "package.json",
      JSON.stringify(
        {
          name: "pulse-service",
          version: "1.4.2",
          type: "module",
          scripts: {
            build: "tsc -p tsconfig.json",
            test: "node --test tests/*.test.ts",
          },
          dependencies: {},
        },
        null,
        2
      ) + "\n",
    ],
    [
      "tsconfig.json",
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2023",
            module: "NodeNext",
            moduleResolution: "NodeNext",
            strict: true,
            outDir: "./dist",
            rootDir: "./src",
          },
          include: ["src/**/*.ts"],
        },
        null,
        2
      ) + "\n",
    ],
    [
      "config.toml",
      [
        "[server]",
        'host = "127.0.0.1"',
        "port = 8080",
        "timeout_ms = 3000",
        "max_connections = 256",
        "",
        "[logging]",
        'level = "info"',
        'path = "logs/app.log"',
        "",
        "[storage]",
        'driver = "sqlite"',
        "wal_mode = true",
        "",
      ].join("\n"),
    ],
    [
      "docs/runbook.md",
      [
        "# Incident Runbook",
        "",
        "1. Verify `/health` responds HTTP 200 within 250ms.",
        "2. Inspect the last 50 lines of `logs/app.log` for timeout spikes.",
        "3. Check `config.toml` `timeout_ms` before scaling worker concurrency.",
        "4. Review `dist/bundle.min.js` size after every release build.",
        "",
      ].join("\n"),
    ],
    [
      "src/index.ts",
      'import { startServer } from "./api/server.js";\nstartServer({ port: 8080, timeoutMs: 3000 });\n',
    ],
    [
      "src/config.ts",
      "export interface ServiceConfig {\n  host: string;\n  port: number;\n  timeoutMs: number;\n}\n",
    ],
    [
      "src/api/server.ts",
      'import { handleIngest } from "./ingest.js";\nexport function startServer(cfg: { port: number; timeoutMs: number }) {\n  return { cfg, handleIngest };\n}\n',
    ],
    [
      "src/api/ingest.ts",
      "export function handleIngest(events: unknown[]): { accepted: number } {\n  return { accepted: events.length };\n}\n",
    ],
    [
      "src/api/health.ts",
      'export function healthCheck() {\n  return { ok: true, status: "healthy" };\n}\n',
    ],
    [
      "src/api/auth.ts",
      "export function verifyToken(token: string): boolean {\n  return token.length >= 32;\n}\n",
    ],
    [
      "src/db/store.ts",
      "export class EventStore {\n  private rows: string[] = [];\n  insert(row: string) { this.rows.push(row); }\n  count() { return this.rows.length; }\n}\n",
    ],
    [
      "src/db/migrations.ts",
      "export const MIGRATIONS = ['001_init.sql', '002_indexes.sql'];\n",
    ],
    [
      "src/db/schema.sql",
      "CREATE TABLE events (id INTEGER PRIMARY KEY, ts TEXT NOT NULL, kind TEXT NOT NULL);\n",
    ],
    [
      "src/utils/logger.ts",
      "export function logInfo(msg: string) {\n  return `[INFO] ${msg}`;\n}\n",
    ],
    [
      "src/utils/retry.ts",
      "export function nextBackoffMs(attempt: number): number {\n  return Math.min(30000, 250 * 2 ** attempt);\n}\n",
    ],
    [
      "src/utils/format.ts",
      "export function formatBytes(n: number): string {\n  return `${(n / 1024).toFixed(1)} KB`;\n}\n",
    ],
    [
      "tests/ingest.test.ts",
      'import assert from "node:assert/strict";\nassert.equal(1 + 1, 2);\n',
    ],
    [
      "tests/retry.test.ts",
      'import assert from "node:assert/strict";\nassert.ok(true);\n',
    ],
    [
      "dist/bundle.min.js",
      "// minified bundle\n" + "export const chunk = " + JSON.stringify("x".repeat(4200)) + ";\n",
    ],
    [
      "dist/vendor.min.js",
      "// vendor runtime\n" + "export const vendor = " + JSON.stringify("v".repeat(2100)) + ";\n",
    ],
    [
      "dist/styles.min.css",
      "body{margin:0;font-family:system-ui}" + "/*pad*/".repeat(120) + "\n",
    ],
    [
      "dist/manifest.json",
      JSON.stringify({ bundle: "bundle.min.js", vendor: "vendor.min.js", css: "styles.min.css" }) + "\n",
    ],
    [
      "logs/app.log",
      Array.from({ length: 60 }, (_, i) => {
        const n = String(i + 1).padStart(3, "0");
        const level = i === 55 ? "WARN" : i === 58 ? "ERROR" : "INFO";
        const msg =
          i === 55
            ? "upstream latency 2840ms approaching timeout_ms=3000"
            : i === 58
              ? "request timed out after 3000ms on /ingest"
              : `processed batch #${n} ok`;
        return `2026-11-23T12:${String(Math.floor(i / 2)).padStart(2, "0")}:${String((i % 2) * 30).padStart(2, "0")}Z ${level} ${msg}`;
      }).join("\n") + "\n",
    ],
    ["logs/audit.log", "2026-11-23T12:00:00Z baseline-initialized\n"],
    ["reports/.gitkeep", ""],
    ["node_modules/noop-dep/index.js", "export const noop = () => {};\n"],
    ["node_modules/noop-dep/package.json", '{"name":"noop-dep","version":"1.0.0"}\n'],
  ]);

  for (const [rel, content] of files.entries()) {
    const full = path.join(rootDir, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content, "utf8");
  }

  // Write valid binary PNG
  const pngPath = path.join(rootDir, "docs", "architecture.png");
  await fs.mkdir(path.dirname(pngPath), { recursive: true });
  await fs.writeFile(pngPath, Buffer.from(TINY_PNG_BASE64, "base64"));

  return rootDir;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = await setupFixtureWorkspace(process.argv[2] || DEFAULT_WORKSPACE_DIR);
  console.log(`Initialized fixture workspace at ${dir}`);
}
