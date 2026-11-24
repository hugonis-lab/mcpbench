import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseYamlLite, interpolateEnv } from "../src/yaml-lite.mjs";
import { resolveLicense, checkTierLimits, getLicenseFilePath, TIER_LIMITS } from "../src/license.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_BIN = path.resolve(__dirname, "../bin/mcpbench.mjs");

test("parseYamlLite parses nested maps, lists of objects, inline JSON, booleans, and comments", () => {
  const yaml = `
# Sample mcpbench.yaml
name: Ops YAML Suite
server:
  transport: stdio
  command: node
  args: ["./demo-ops-mcp.mjs"]
models:
  - id: local-vllm
    model: inkling-2-mini
    temperature: 1.0
    reasoningEffort: low
cases:
  - id: c1
    expectTool: deploy_service
    forbidTools: ["delete_cluster"]
    validateSchema: true
`;
  const parsed = parseYamlLite(yaml);
  assert.equal(parsed.name, "Ops YAML Suite");
  assert.equal(parsed.server.command, "node");
  assert.deepEqual(parsed.server.args, ["./demo-ops-mcp.mjs"]);
  assert.equal(parsed.models.length, 1);
  assert.equal(parsed.models[0].temperature, 1);
  assert.equal(parsed.cases[0].validateSchema, true);
  assert.deepEqual(parsed.cases[0].forbidTools, ["delete_cluster"]);
});

test("interpolateEnv replaces variables and supports defaults", () => {
  const out = interpolateEnv(
    { url: "${BASE_URL:-http://127.0.0.1:8010/v1}", key: "${MY_KEY}" },
    { MY_KEY: "example-placeholder-key" }
  );
  assert.equal(out.url, "http://127.0.0.1:8010/v1");
  assert.equal(out.key, "example-placeholder-key");
});

test("MIT open-source CLI has zero artificial model, case, or server caps", async () => {
  const lic = resolveLicense({ env: {}, homeDir: "/nonexistent-home-mcpbench" });
  assert.equal(lic.tier, "mit");
  assert.equal(lic.license, "MIT");
  assert.equal(lic.valid, true);
  assert.equal(lic.limits.maxModels, Infinity);
  assert.equal(lic.limits.maxCases, Infinity);
  assert.equal(lic.limits.maxServers, Infinity);
  assert.equal(lic.limits.features.unlimitedMatrix, true);
  assert.equal(TIER_LIMITS.free.maxModels, Infinity);
  assert.equal(TIER_LIMITS.free.maxCases, Infinity);

  const bigSuite = {
    models: Array.from({ length: 50 }, (_, i) => ({ id: `m-${i}` })),
    cases: Array.from({ length: 500 }, (_, i) => ({ id: `c-${i}` })),
  };
  const limitCheck = checkTierLimits(bigSuite, lic, { strict: true });
  assert.equal(limitCheck.ok, true);
  assert.deepEqual(limitCheck.warnings, []);

  const cli = await execFileAsync("node", [CLI_BIN, "license"]);
  assert.ok(cli.stdout.includes("MIT"));
  assert.ok(cli.stdout.includes("unlimited models"));
  assert.ok(!cli.stdout.includes("free tier limit"));
});

test("getLicenseFilePath honors XDG_CONFIG_HOME with portable $HOME/.config fallback", () => {
  const xdgPath = getLicenseFilePath(null, { XDG_CONFIG_HOME: "/var/tmp/custom-xdg" });
  assert.equal(xdgPath, path.join("/var/tmp/custom-xdg", "mcpbench", "license.json"));

  const fallbackPath = getLicenseFilePath("/var/tmp/sample-home", { XDG_CONFIG_HOME: "/var/tmp/ignored" });
  assert.equal(fallbackPath, path.join("/var/tmp/sample-home", ".config", "mcpbench", "license.json"));
});
