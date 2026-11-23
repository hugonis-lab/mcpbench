import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

test("package.json declares npm-ready bin, files, exports, engines, and MIT license", async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(ROOT, "package.json"), "utf8"));

  assert.equal(pkg.name, "mcpbench");
  assert.equal(pkg.type, "module");
  assert.equal(pkg.license, "MIT");
  assert.equal(pkg.bin?.mcpbench, "./bin/mcpbench.mjs");
  assert.equal(pkg.main, "./src/index.mjs");
  assert.ok(pkg.engines?.node?.includes("22"), "requires Node.js >=22");

  assert.ok(Array.isArray(pkg.files), "files whitelist must be an array");
  for (const required of ["bin/", "src/", "README.md", "LICENSE"]) {
    assert.ok(pkg.files.includes(required), `files must include ${required}`);
  }
  assert.ok(!pkg.files.includes("tests/"), "files must not ship tests/");
  assert.ok(!pkg.files.includes("benchmarks/"), "files must not ship heavy benchmarks/");

  assert.ok(pkg.exports && typeof pkg.exports === "object", "exports map must exist");
  assert.equal(pkg.exports["."], "./src/index.mjs");
  assert.equal(pkg.exports["./package.json"], "./package.json");

  for (const [subpath, target] of Object.entries(pkg.exports)) {
    const resolved = path.join(ROOT, target);
    const stat = await fs.stat(resolved);
    assert.ok(stat.isFile(), `export target for ${subpath} must exist (${target})`);
  }

  const licenseText = await fs.readFile(path.join(ROOT, "LICENSE"), "utf8");
  assert.ok(licenseText.includes("MIT License"));

  const binPath = path.join(ROOT, pkg.bin.mcpbench);
  const binSrc = await fs.readFile(binPath, "utf8");
  assert.ok(binSrc.startsWith("#!/usr/bin/env node\n"), "CLI bin must start with node shebang");
  const binStat = await fs.stat(binPath);
  assert.ok((binStat.mode & 0o111) !== 0, "CLI bin must be executable");
});

test("root ESM entrypoint re-exports core programmatic API", async () => {
  const api = await import("../src/index.mjs");
  for (const fn of [
    "auditTools",
    "estimateToolTokens",
    "estimatePayloadTokens",
    "evaluateToolSearch",
    "buildToolSearchIndex",
    "searchToolsBm25",
    "runSuite",
    "compareRuns",
    "generateCompareHtmlReport",
    "diffRuns",
    "generateHtmlReport",
    "generateStressPack",
    "createMcpClient",
    "evaluateCase",
    "evaluateTrajectory",
    "loadConfig",
    "resolveLicense",
  ]) {
    assert.equal(typeof api[fn], "function", `missing export: ${fn}`);
  }
});
