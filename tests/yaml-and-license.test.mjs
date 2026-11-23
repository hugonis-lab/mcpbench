import test from "node:test";
import assert from "node:assert/strict";
import { parseYamlLite, interpolateEnv } from "../src/yaml-lite.mjs";
import { resolveLicense, isValidLicenseKeyFormat, checkTierLimits } from "../src/license.mjs";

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

test("license resolver supports free defaults, Polar/MCPB keys, and MCPBENCH_PRO=1", () => {
  assert.equal(isValidLicenseKeyFormat("MCPB-1A2B-3C4D-5E6F-7890"), true);
  assert.equal(isValidLicenseKeyFormat("550e8400-e29b-41d4-a716-446655440000"), true);
  assert.equal(isValidLicenseKeyFormat("not-a-valid-key"), false);

  const freeLic = resolveLicense({ env: {}, homeDir: "/nonexistent-home-mcpbench" });
  assert.equal(freeLic.tier, "free");
  assert.equal(freeLic.limits.maxModels, 2);

  const proEnv = resolveLicense({ env: { MCPBENCH_PRO: "1" }, homeDir: "/nonexistent-home-mcpbench" });
  assert.equal(proEnv.tier, "pro");
  assert.equal(proEnv.limits.maxModels, Infinity);

  const proKey = resolveLicense({ env: { MCPBENCH_LICENSE: "MCPB-ABCD-1234-EF56-7890" }, homeDir: "/nonexistent-home-mcpbench" });
  assert.equal(proKey.tier, "pro");

  const limitCheck = checkTierLimits({ models: [1, 2, 3], cases: [1] }, freeLic, { strict: true });
  assert.equal(limitCheck.ok, false);
  assert.ok(limitCheck.warnings[0].includes("free tier limit"));
});
