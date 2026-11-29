import test from "node:test";
import assert from "node:assert/strict";

import * as api from "../src/index.mjs";
import {
  validateJsonSchema,
  evaluateExpectArgs,
  evaluateCase,
  evaluateTrajectory,
  compareRuns,
  formatCompareTerminal,
  formatCompareMarkdown,
  generateCompareHtmlReport,
  diffRuns,
  formatDiffMarkdown,
  formatDiffTerminal,
  TIER_LIMITS,
  isValidLicenseKeyFormat,
  getLicenseFilePath,
  resolveLicense,
  checkTierLimits,
  StdioMcpClient,
  HttpMcpClient,
  parseSseJsonRpc,
  createMcpClient,
  MODEL_PRICING_PER_1M,
  DEFAULT_REFERENCE_INPUT_PRICE_PER_1M,
  DEFAULT_TIER_PRICING_PER_1M,
  inferModelTier,
  resolveModelPricing,
  computeCostPer10kRunsUsd,
  estimateCostUsd,
  estimateReferenceCostUsd,
  mcpToolsToOpenAI,
  mcpToolsToAnthropic,
  invokeModel,
  generateHtmlReport,
  DEFAULT_SYSTEM_PROMPT,
  DEFAULT_SINGLE_TURN_SYSTEM_PROMPT,
  resolveDefaultSystemPrompt,
  sanitizeBaseUrlForReport,
  runSuite,
  measureSchemaDepth,
  toolNameSimilarity,
  estimateTextTokens,
  estimatePayloadTokens,
  estimateToolTokens,
  auditTools,
  generateStressPack,
  TOOL_SEARCH_STUB,
  tokenizeText,
  buildToolSearchIndex,
  searchToolsBm25,
  searchToolsRegex,
  searchToolsHybrid,
  generateIntentsFromCatalog,
  extractIntentsFromCases,
  evaluateToolSearch,
  interpolateEnv,
  parseYamlLite,
  loadConfig,
} from "../src/index.mjs";

const EXPECTED_EXPORTS_BY_MODULE = {
  "../src/assertions.mjs": {
    validateJsonSchema: "function",
    evaluateExpectArgs: "function",
    evaluateCase: "function",
    evaluateTrajectory: "function",
  },
  "../src/compare.mjs": {
    compareRuns: "function",
    formatCompareTerminal: "function",
    formatCompareMarkdown: "function",
    generateCompareHtmlReport: "function",
  },
  "../src/diff.mjs": {
    diffRuns: "function",
    formatDiffMarkdown: "function",
    formatDiffTerminal: "function",
  },
  "../src/license.mjs": {
    TIER_LIMITS: "object",
    isValidLicenseKeyFormat: "function",
    getLicenseFilePath: "function",
    resolveLicense: "function",
    checkTierLimits: "function",
  },
  "../src/mcp-client.mjs": {
    StdioMcpClient: "function",
    HttpMcpClient: "function",
    parseSseJsonRpc: "function",
    createMcpClient: "function",
  },
  "../src/providers.mjs": {
    MODEL_PRICING_PER_1M: "object",
    DEFAULT_REFERENCE_INPUT_PRICE_PER_1M: "number",
    DEFAULT_TIER_PRICING_PER_1M: "object",
    inferModelTier: "function",
    resolveModelPricing: "function",
    computeCostPer10kRunsUsd: "function",
    estimateCostUsd: "function",
    estimateReferenceCostUsd: "function",
    mcpToolsToOpenAI: "function",
    mcpToolsToAnthropic: "function",
    invokeModel: "function",
  },
  "../src/report-html.mjs": {
    generateHtmlReport: "function",
  },
  "../src/runner.mjs": {
    DEFAULT_SYSTEM_PROMPT: "string",
    DEFAULT_SINGLE_TURN_SYSTEM_PROMPT: "string",
    resolveDefaultSystemPrompt: "function",
    sanitizeBaseUrlForReport: "function",
    runSuite: "function",
  },
  "../src/schema-audit.mjs": {
    measureSchemaDepth: "function",
    toolNameSimilarity: "function",
    estimateTextTokens: "function",
    estimatePayloadTokens: "function",
    estimateToolTokens: "function",
    auditTools: "function",
  },
  "../src/stress-pack.mjs": {
    generateStressPack: "function",
  },
  "../src/tool-search.mjs": {
    TOOL_SEARCH_STUB: "object",
    tokenizeText: "function",
    buildToolSearchIndex: "function",
    searchToolsBm25: "function",
    searchToolsRegex: "function",
    searchToolsHybrid: "function",
    generateIntentsFromCatalog: "function",
    extractIntentsFromCases: "function",
    evaluateToolSearch: "function",
  },
  "../src/yaml-lite.mjs": {
    interpolateEnv: "function",
    parseYamlLite: "function",
    loadConfig: "function",
  },
};

const SAMPLE_TOOLS = [
  {
    name: "service_status",
    description: "Inspect the current health and uptime of a running service.",
    inputSchema: {
      type: "object",
      required: ["service"],
      properties: {
        service: { type: "string", description: "Service identifier" },
      },
    },
  },
  {
    name: "service_restart",
    description: "Restart a service instance after checking its current status.",
    inputSchema: {
      type: "object",
      required: ["service", "force"],
      properties: {
        service: { type: "string", description: "Service identifier" },
        force: { type: "boolean", description: "Force immediate restart" },
      },
    },
  },
];

test("src/index.mjs exposes all expected named exports with live module identity", async () => {
  const expectedNames = [];

  for (const [modulePath, exportsSpec] of Object.entries(EXPECTED_EXPORTS_BY_MODULE)) {
    const submod = await import(modulePath);
    for (const [name, expectedType] of Object.entries(exportsSpec)) {
      expectedNames.push(name);
      assert.equal(
        typeof api[name],
        expectedType,
        `expected src/index.mjs export "${name}" to have type ${expectedType}`
      );
      assert.strictEqual(
        api[name],
        submod[name],
        `expected src/index.mjs export "${name}" to match ${modulePath}`
      );
    }
  }

  assert.deepEqual(
    Object.keys(api).sort(),
    expectedNames.sort(),
    "src/index.mjs export list drifted from public API manifest"
  );

  // Confirm static named imports bound identically to the namespace object
  const staticChecks = {
    validateJsonSchema,
    evaluateExpectArgs,
    evaluateCase,
    evaluateTrajectory,
    compareRuns,
    formatCompareTerminal,
    formatCompareMarkdown,
    generateCompareHtmlReport,
    diffRuns,
    formatDiffMarkdown,
    formatDiffTerminal,
    TIER_LIMITS,
    isValidLicenseKeyFormat,
    getLicenseFilePath,
    resolveLicense,
    checkTierLimits,
    StdioMcpClient,
    HttpMcpClient,
    parseSseJsonRpc,
    createMcpClient,
    MODEL_PRICING_PER_1M,
    DEFAULT_REFERENCE_INPUT_PRICE_PER_1M,
    DEFAULT_TIER_PRICING_PER_1M,
    inferModelTier,
    resolveModelPricing,
    computeCostPer10kRunsUsd,
    estimateCostUsd,
    estimateReferenceCostUsd,
    mcpToolsToOpenAI,
    mcpToolsToAnthropic,
    invokeModel,
    generateHtmlReport,
    DEFAULT_SYSTEM_PROMPT,
    DEFAULT_SINGLE_TURN_SYSTEM_PROMPT,
    resolveDefaultSystemPrompt,
    sanitizeBaseUrlForReport,
    runSuite,
    measureSchemaDepth,
    toolNameSimilarity,
    estimateTextTokens,
    estimatePayloadTokens,
    estimateToolTokens,
    auditTools,
    generateStressPack,
    TOOL_SEARCH_STUB,
    tokenizeText,
    buildToolSearchIndex,
    searchToolsBm25,
    searchToolsRegex,
    searchToolsHybrid,
    generateIntentsFromCatalog,
    extractIntentsFromCases,
    evaluateToolSearch,
    interpolateEnv,
    parseYamlLite,
    loadConfig,
  };
  for (const [name, binding] of Object.entries(staticChecks)) {
    assert.strictEqual(binding, api[name], `static named import "${name}" mismatch`);
  }
});

test("src/index.mjs behavioral smoke: pure re-exported helpers execute cleanly", () => {
  // assertions
  const validSchemaErrors = validateJsonSchema(
    { service: "billing" },
    SAMPLE_TOOLS[0].inputSchema
  );
  assert.deepEqual(validSchemaErrors, []);
  const invalidSchemaErrors = validateJsonSchema({}, SAMPLE_TOOLS[0].inputSchema);
  assert.ok(invalidSchemaErrors.length > 0, "missing required field must report schema errors");
  assert.deepEqual(evaluateExpectArgs({ service: "billing" }, { service: "billing" }), []);

  // schema-audit
  assert.ok(estimateTextTokens("mcpbench public entry smoke test") > 0);
  assert.ok(measureSchemaDepth(SAMPLE_TOOLS[0].inputSchema) >= 1);
  assert.ok(toolNameSimilarity("service_status", "service_restart") > 0);
  const audit = auditTools(SAMPLE_TOOLS);
  assert.equal(audit.toolCount, 2);
  assert.ok(audit.estimatedTokens > 0);
  assert.equal(audit.grade, "A");

  // tool-search
  assert.equal(TOOL_SEARCH_STUB.name, "tool_search");
  assert.ok(tokenizeText("restart billing service").length >= 2);
  const index = buildToolSearchIndex(SAMPLE_TOOLS);
  const bm25Hits = searchToolsBm25(index, "restart service", { topK: 2 });
  assert.equal(bm25Hits[0]?.tool?.name, "service_restart");
  const regexHits = searchToolsRegex(index, "status", { topK: 2 });
  assert.equal(regexHits[0]?.tool?.name, "service_status");
  const hybridHits = searchToolsHybrid(index, "restart service", { topK: 2 });
  assert.equal(hybridHits[0]?.tool?.name, "service_restart");

  // providers
  assert.equal(inferModelTier({ model: "gpt-4.1-mini" }), "small");
  assert.equal(inferModelTier({ model: "claude-opus-4" }), "heavy");
  assert.ok(resolveModelPricing("gpt-4o")?.input > 0);
  assert.equal(computeCostPer10kRunsUsd(1000, DEFAULT_REFERENCE_INPUT_PRICE_PER_1M), 30);
  assert.ok(
    estimateReferenceCostUsd({ model: "gpt-4.1-mini" }, { promptTokens: 1000, completionTokens: 200 }) > 0
  );
  assert.equal(mcpToolsToOpenAI(SAMPLE_TOOLS).length, 2);
  assert.equal(mcpToolsToAnthropic(SAMPLE_TOOLS).length, 2);

  // runner
  assert.equal(resolveDefaultSystemPrompt(false), DEFAULT_SINGLE_TURN_SYSTEM_PROMPT);
  assert.equal(resolveDefaultSystemPrompt(true), DEFAULT_SYSTEM_PROMPT);
  assert.equal(
    sanitizeBaseUrlForReport("http://user:secret@localhost:8010/v1/"),
    "http://localhost:8010/v1"
  );
  assert.equal(
    sanitizeBaseUrlForReport("https://api.example.com/v1/"),
    "https://api.example.com/v1"
  );
  assert.equal(sanitizeBaseUrlForReport("not-a-url"), "[custom-endpoint]");

  // license
  const license = resolveLicense();
  assert.equal(license.tier, "mit");
  assert.equal(license.valid, true);
  assert.equal(checkTierLimits({}, license).ok, true);
  assert.equal(isValidLicenseKeyFormat("demo-key"), true);
  assert.equal(isValidLicenseKeyFormat("   "), false);

  // stress-pack
  const stressSuite = generateStressPack(SAMPLE_TOOLS);
  assert.equal(stressSuite.name, "mcpbench-stress-pack");
  assert.ok(Array.isArray(stressSuite.cases) && stressSuite.cases.length >= 2);

  // yaml-lite
  assert.deepEqual(parseYamlLite("name: smoke\ntrials: 3\n"), { name: "smoke", trials: 3 });
  assert.equal(interpolateEnv("${MCPBENCH_SMOKE_VAR:-fallback}", {}), "fallback");
  assert.equal(
    interpolateEnv("${MCPBENCH_SMOKE_VAR:-fallback}", { MCPBENCH_SMOKE_VAR: "override" }),
    "override"
  );

  // mcp-client
  const rpc = parseSseJsonRpc('data: {"jsonrpc":"2.0","id":7,"result":{"ok":true}}\n\n', 7);
  assert.deepEqual(rpc, { jsonrpc: "2.0", id: 7, result: { ok: true } });
});
