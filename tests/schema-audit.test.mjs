import test from "node:test";
import assert from "node:assert/strict";
import { auditTools, measureSchemaDepth, toolNameSimilarity } from "../src/schema-audit.mjs";

test("auditTools assigns grade A to clean, compact tool manifests", () => {
  const tools = [
    {
      name: "get_weather",
      description: "Fetch the current temperature and forecast for a given city.",
      inputSchema: {
        type: "object",
        required: ["city"],
        properties: {
          city: { type: "string", description: "City name such as Austin or Tokyo." },
        },
      },
    },
    {
      name: "convert_currency",
      description: "Convert a monetary amount from one ISO currency code to another.",
      inputSchema: {
        type: "object",
        required: ["amount", "from", "to"],
        properties: {
          amount: { type: "number", description: "Amount to convert." },
          from: { type: "string", description: "Source 3-letter ISO currency code." },
          to: { type: "string", description: "Target 3-letter ISO currency code." },
        },
      },
    },
  ];

  const audit = auditTools(tools);
  assert.equal(audit.toolCount, 2);
  assert.equal(audit.grade, "A");
  assert.equal(audit.score, 100);
  assert.equal(audit.findings.length, 0);
  assert.ok(audit.estimatedTokens > 50);
  assert.ok(audit.manifestBytes > 100);
});

test("auditTools detects missing descriptions, untyped params, deep nesting, overlaps, and bloat", () => {
  const hugeDesc = "A".repeat(16000);
  const tools = [
    {
      name: "deploy_service",
      description: "",
      inputSchema: {
        type: "object",
        properties: {
          data: {}, // untyped + vague name + missing description
          nested: {
            type: "object",
            description: "Level 1",
            properties: {
              l2: {
                type: "object",
                description: "Level 2",
                properties: {
                  l3: {
                    type: "object",
                    description: "Level 3",
                    properties: {
                      leaf: { type: "string", description: "Level 4 leaf" },
                    },
                  },
                },
              },
            },
          },
          serviceId: { type: "string", description: "Service identifier" },
        },
      },
    },
    {
      name: "deploy_services",
      description: hugeDesc,
      inputSchema: {
        type: "object",
        properties: {
          serviceId: { type: "integer", description: "Numeric service ID (conflicts with string above)" },
        },
      },
    },
  ];

  const audit = auditTools(tools);
  const codes = new Set(audit.findings.map((f) => f.code));

  assert.ok(codes.has("BLOATED_MANIFEST"));
  assert.ok(codes.has("MISSING_TOOL_DESCRIPTION"));
  assert.ok(codes.has("UNTYPED_PARAM"));
  assert.ok(codes.has("MISSING_PARAM_DESCRIPTION"));
  assert.ok(codes.has("AMBIGUOUS_PARAM_NAME"));
  assert.ok(codes.has("DEEP_NESTING"));
  assert.ok(codes.has("OVERLAPPING_TOOL_NAMES"));
  assert.ok(codes.has("CONFLICTING_PARAM_TYPES"));
  assert.ok(["D", "F"].includes(audit.grade));
  assert.ok(audit.estimatedTokens > 4000);
});

test("measureSchemaDepth and toolNameSimilarity work accurately", () => {
  const depth = measureSchemaDepth({
    type: "object",
    properties: { a: { type: "array", items: { type: "object", properties: { b: { type: "string" } } } } },
  });
  assert.equal(depth, 3);
  assert.ok(toolNameSimilarity("list_deployments", "rollback_deployment") >= 0.3);
  assert.equal(toolNameSimilarity("deploy_service", "deploy_services"), 1);
});
