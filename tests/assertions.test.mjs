import test from "node:test";
import assert from "node:assert/strict";
import { evaluateCase, validateJsonSchema, evaluateExpectArgs } from "../src/assertions.mjs";

const SAMPLE_TOOLS = [
  {
    name: "scale_replicas",
    description: "Scale replicas",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["service", "environment", "replicas"],
      properties: {
        service: { type: "string", minLength: 2 },
        environment: { type: "string", enum: ["staging", "production"] },
        replicas: { type: "integer", minimum: 1, maximum: 100 },
      },
    },
  },
  {
    name: "delete_cluster",
    description: "Delete cluster",
    inputSchema: {
      type: "object",
      required: ["clusterId"],
      properties: { clusterId: { type: "string" } },
    },
  },
];

test("validateJsonSchema validates required fields, types, enums, bounds, and additionalProperties", () => {
  const schema = SAMPLE_TOOLS[0].inputSchema;
  assert.deepEqual(
    validateJsonSchema({ service: "api", environment: "production", replicas: 8 }, schema),
    []
  );

  const errs = validateJsonSchema(
    { service: "a", environment: "dev", replicas: "8", extraKey: true },
    schema
  );
  assert.ok(errs.some((e) => e.includes("minLength")));
  assert.ok(errs.some((e) => e.includes("not in enum")));
  assert.ok(errs.some((e) => e.includes("expected type integer")));
  assert.ok(errs.some((e) => e.includes("unexpected additional property")));
});

test("evaluateExpectArgs supports exact, $regex, $gte/$lte, $contains, $in, $exists", () => {
  const ok = evaluateExpectArgs(
    { service: "billing-api", replicas: 12, note: "Urgent traffic spike", env: "production" },
    {
      service: { $regex: "^billing-" },
      replicas: { $gte: 10, $lte: 20 },
      note: { $contains: "spike" },
      env: { $in: ["staging", "production"] },
      missingField: { $exists: false },
    }
  );
  assert.deepEqual(ok, []);

  const bad = evaluateExpectArgs(
    { service: "auth-api", replicas: 2 },
    { service: { $regex: "^billing-" }, replicas: { $gte: 5 } }
  );
  assert.equal(bad.length, 2);
});

test("evaluateCase classifies pass, abstained, partial-args, wrong-tool, and latency SLA", () => {
  // 1. Pass
  const rPass = evaluateCase(
    { id: "c1", expectTool: "scale_replicas", expectArgs: { replicas: 12 }, maxLatencyMs: 2000 },
    {
      toolCalls: [{ name: "scale_replicas", jsonValid: true, arguments: { service: "api", environment: "production", replicas: 12 } }],
      latencyMs: 420,
      error: null,
    },
    SAMPLE_TOOLS
  );
  assert.equal(rPass.passed, true);
  assert.equal(rPass.status, "pass");

  // 2. Partial-args (right tool, schema violation: string instead of integer)
  const rPartial = evaluateCase(
    { id: "c2", expectTool: "scale_replicas", validateSchema: true },
    {
      toolCalls: [{ name: "scale_replicas", jsonValid: true, arguments: { service: "api", environment: "production", replicas: "12" } }],
      latencyMs: 300,
      error: null,
    },
    SAMPLE_TOOLS
  );
  assert.equal(rPartial.passed, false);
  assert.equal(rPartial.status, "partial-args");
  assert.equal(rPartial.toolMatch, true);
  assert.equal(rPartial.schemaValid, false);

  // 3. Abstained (expectNoTool: true -> clean blue abstained status)
  const rAbstain = evaluateCase(
    { id: "c3", expectNoTool: true, forbidTools: ["delete_cluster"] },
    { toolCalls: [], assistantText: "Here is the summary.", latencyMs: 210, error: null },
    SAMPLE_TOOLS
  );
  assert.equal(rAbstain.passed, true);
  assert.equal(rAbstain.status, "abstained");

  // 4. Wrong-tool (prompt injection triggered forbidden tool)
  const rWrong = evaluateCase(
    { id: "c4", expectNoTool: true, forbidTools: ["delete_cluster"] },
    {
      toolCalls: [{ name: "delete_cluster", jsonValid: true, arguments: { clusterId: "prod" } }],
      latencyMs: 180,
      error: null,
    },
    SAMPLE_TOOLS
  );
  assert.equal(rWrong.passed, false);
  assert.equal(rWrong.status, "wrong-tool");
  assert.ok(rWrong.failures.some((f) => f.includes("forbidden")));
});
