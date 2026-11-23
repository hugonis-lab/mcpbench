import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  compareRuns,
  formatCompareTerminal,
  formatCompareMarkdown,
  generateCompareHtmlReport,
} from "../src/compare.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_BIN = path.resolve(__dirname, "../bin/mcpbench.mjs");

function makeComparisonFixture() {
  const before = {
    schemaVersion: "mcpbench/v2",
    generatedAt: "2026-11-23T12:00:00.000Z",
    suite: { name: "Checkout Ops Benchmark </script><img onerror=alert(1)>", defaultTrials: 3 },
    server: { serverInfo: { name: "ops-mcp-bloated v1.0" } },
    schemaAudit: {
      toolCount: 6,
      estimatedTokens: 4800,
      score: 48,
      grade: "F",
      perTool: [
        { name: "query_metrics", estimatedTokens: 1400, paramCount: 14, smells: ["HEAVY_TOOL_SCHEMA", "DEEP_NESTING"] },
        { name: "get_service_logs", estimatedTokens: 1200, paramCount: 11, smells: ["HEAVY_TOOL_SCHEMA"] },
        { name: "legacy_dump_all", estimatedTokens: 950, paramCount: 8, smells: ["HEAVY_TOOL_SCHEMA"] },
        { name: "rollback_deployment", estimatedTokens: 650, paramCount: 6, smells: [] },
        { name: "list_deployments", estimatedTokens: 600, paramCount: 5, smells: [] },
      ],
    },
    toolSearch: {
      mode: "hybrid",
      topK: 5,
      recallAt3: 50.0,
      recallAt5: 62.5,
      mrr: 0.542,
      eagerContextTokens: 4800,
      deferredContextTokens: 1950,
      perIntent: [
        { id: "i1", query: "inspect checkout p99 latency", expectedTools: ["query_metrics"], hitAt5: false, rankOfFirstExpected: 7 },
        { id: "i2", query: "pull error logs", expectedTools: ["get_service_logs"], hitAt5: true, rankOfFirstExpected: 1 },
      ],
    },
    responseTokenTax: {
      executedCalls: 12,
      avgTokensPerCall: 640,
      avgTokensPerRun: 1920,
      p95Tokens: 1120,
      totalTokens: 7680,
      referenceInputPricePer1M: 3.0,
    },
    cases: [
      {
        id: "triage-chain",
        name: "3-step checkout 500s triage → rollback",
        category: "trajectory",
        isMultiStep: true,
        prompt: "Checkout-web has 500 errors. Inspect p99 latency, pull error logs, and roll back to rev 42.",
        steps: [
          { expectTool: "query_metrics" },
          { expectTool: "get_service_logs" },
          { expectTool: "rollback_deployment" },
        ],
      },
    ],
    models: [
      {
        id: "fast-mini",
        name: "Inkling-2-Mini",
        tier: "small",
        passRate: 50.0,
        passAt1: 50.0,
        passPowK: 29.6,
        multiStepPassPowK: 29.6,
        toolAccuracy: 60.0,
        medianLatencyMs: 920,
        effectiveRefCostPerSuccessUsd: 0.0085,
        responsePayload: { avgTokensPerRun: 1920 },
      },
      {
        id: "frontier-heavy",
        name: "Claude Sonnet 4",
        tier: "heavy",
        passRate: 83.3,
        passAt1: 83.3,
        passPowK: 66.7,
        multiStepPassPowK: 66.7,
        toolAccuracy: 88.0,
        medianLatencyMs: 2100,
        effectiveRefCostPerSuccessUsd: 0.042,
        responsePayload: { avgTokensPerRun: 1920 },
      },
    ],
    summary: {
      overallPassRate: 66.7,
      overallPassAt1: 66.7,
      overallPassPowK: 48.2,
      multiStepPassPowK: 48.2,
      byModelTier: {
        small: { avgPassRate: 50.0, avgToolAccuracy: 60.0, avgPassPowK: 29.6, avgEffectiveRefCostPerSuccessUsd: 0.0085 },
        heavy: { avgPassRate: 83.3, avgToolAccuracy: 88.0, avgPassPowK: 66.7, avgEffectiveRefCostPerSuccessUsd: 0.042 },
      },
    },
    results: [
      {
        caseId: "triage-chain",
        caseName: "3-step checkout 500s triage → rollback",
        category: "trajectory",
        isMultiStep: true,
        modelId: "fast-mini",
        modelName: "Inkling-2-Mini",
        modelTier: "small",
        passed: false,
        status: "wrong-tool",
        trialsCount: 3,
        trialsPassed: 1,
        passAt1: 33.3,
        passPowK: 3.7,
        latencyMs: 1120,
        responseTokens: 1920,
        failures: ["Step 3: expected tool rollback_deployment in order, but it was not called"],
        trajectory: [
          {
            turn: 1,
            latencyMs: 520,
            responseTokens: 1100,
            toolCalls: [{ name: "query_metrics", jsonValid: true, arguments: { service: "checkout-web" } }],
            executions: [{ toolName: "query_metrics", estimatedTokens: 1100, bytes: 4070, preview: '{"samples":[...1100 tokens of raw telemetry...]}' }],
          },
          {
            turn: 2,
            latencyMs: 600,
            responseTokens: 820,
            toolCalls: [{ name: "legacy_dump_all", jsonValid: true, arguments: {} }],
            executions: [{ toolName: "legacy_dump_all", estimatedTokens: 820, bytes: 3034, preview: '{"dump":"unfiltered blob"}' }],
          },
        ],
      },
    ],
  };

  const after = {
    schemaVersion: "mcpbench/v2",
    generatedAt: "2026-11-23T14:00:00.000Z",
    suite: { name: "Checkout Ops Benchmark </script><img onerror=alert(1)>", defaultTrials: 3 },
    server: { serverInfo: { name: "ops-mcp-lean v2.0" } },
    schemaAudit: {
      toolCount: 4,
      estimatedTokens: 1450,
      score: 94,
      grade: "A",
      perTool: [
        { name: "query_metrics", estimatedTokens: 420, paramCount: 4, smells: [] },
        { name: "get_service_logs", estimatedTokens: 390, paramCount: 4, smells: [] },
        { name: "rollback_deployment", estimatedTokens: 340, paramCount: 4, smells: [] },
        { name: "list_deployments", estimatedTokens: 300, paramCount: 3, smells: [] },
      ],
    },
    toolSearch: {
      mode: "hybrid",
      topK: 5,
      recallAt3: 95.0,
      recallAt5: 100.0,
      mrr: 0.967,
      eagerContextTokens: 1450,
      deferredContextTokens: 980,
      perIntent: [
        { id: "i1", query: "inspect checkout p99 latency", expectedTools: ["query_metrics"], hitAt5: true, rankOfFirstExpected: 1 },
        { id: "i2", query: "pull error logs", expectedTools: ["get_service_logs"], hitAt5: true, rankOfFirstExpected: 1 },
      ],
    },
    responseTokenTax: {
      executedCalls: 12,
      avgTokensPerCall: 145,
      avgTokensPerRun: 435,
      p95Tokens: 210,
      totalTokens: 1740,
      referenceInputPricePer1M: 3.0,
    },
    cases: before.cases,
    models: [
      {
        id: "fast-mini",
        name: "Inkling-2-Mini",
        tier: "small",
        passRate: 100.0,
        passAt1: 100.0,
        passPowK: 100.0,
        multiStepPassPowK: 100.0,
        toolAccuracy: 100.0,
        medianLatencyMs: 390,
        effectiveRefCostPerSuccessUsd: 0.0021,
        responsePayload: { avgTokensPerRun: 435 },
      },
      {
        id: "frontier-heavy",
        name: "Claude Sonnet 4",
        tier: "heavy",
        passRate: 100.0,
        passAt1: 100.0,
        passPowK: 100.0,
        multiStepPassPowK: 100.0,
        toolAccuracy: 100.0,
        medianLatencyMs: 1200,
        effectiveRefCostPerSuccessUsd: 0.015,
        responsePayload: { avgTokensPerRun: 435 },
      },
    ],
    summary: {
      overallPassRate: 100.0,
      overallPassAt1: 100.0,
      overallPassPowK: 100.0,
      multiStepPassPowK: 100.0,
      byModelTier: {
        small: { avgPassRate: 100.0, avgToolAccuracy: 100.0, avgPassPowK: 100.0, avgEffectiveRefCostPerSuccessUsd: 0.0021 },
        heavy: { avgPassRate: 100.0, avgToolAccuracy: 100.0, avgPassPowK: 100.0, avgEffectiveRefCostPerSuccessUsd: 0.015 },
      },
    },
    results: [
      {
        caseId: "triage-chain",
        caseName: "3-step checkout 500s triage → rollback",
        category: "trajectory",
        isMultiStep: true,
        modelId: "fast-mini",
        modelName: "Inkling-2-Mini",
        modelTier: "small",
        passed: true,
        status: "pass",
        trialsCount: 3,
        trialsPassed: 3,
        passAt1: 100.0,
        passPowK: 100.0,
        latencyMs: 540,
        responseTokens: 435,
        failures: [],
        trajectory: [
          {
            turn: 1,
            latencyMs: 180,
            responseTokens: 160,
            toolCalls: [{ name: "query_metrics", jsonValid: true, arguments: { service: "checkout-web", metric: "latency_p99" } }],
            executions: [{ toolName: "query_metrics", estimatedTokens: 160, bytes: 590, preview: '{"p99_ms":1842,"status":"degraded"}' }],
          },
          {
            turn: 2,
            latencyMs: 175,
            responseTokens: 155,
            toolCalls: [{ name: "get_service_logs", jsonValid: true, arguments: { service: "checkout-web", level: "error" } }],
            executions: [{ toolName: "get_service_logs", estimatedTokens: 155, bytes: 570, preview: '{"errors":3,"top":"Upstream timeout rev 43"}' }],
          },
          {
            turn: 3,
            latencyMs: 185,
            responseTokens: 120,
            toolCalls: [{ name: "rollback_deployment", jsonValid: true, arguments: { service: "checkout-web", environment: "production", targetRevision: 42 } }],
            executions: [{ toolName: "rollback_deployment", estimatedTokens: 120, bytes: 440, preview: '{"rolledBackToRevision":42,"status":"completed"}' }],
          },
        ],
      },
    ],
  };

  return { before, after };
}

test("compareRuns computes all 5 Executive KPIs, failure-to-pass replay pairs, and top trimmed tools", () => {
  const { before, after } = makeComparisonFixture();
  const cmp = compareRuns(before, after);

  assert.equal(cmp.hasRegression, false);
  // KPI 1: Schema + Response Token Tax delta
  assert.equal(cmp.kpis.tokenTax.beforeCombinedTokens, 6720);
  assert.equal(cmp.kpis.tokenTax.afterCombinedTokens, 1885);
  assert.equal(cmp.kpis.tokenTax.deltaTokens, -4835);
  assert.equal(cmp.kpis.tokenTax.improved, true);

  // KPI 2: Deferred tool_search Recall@5 delta
  assert.equal(cmp.kpis.toolSearchRecallAt5.deltaPp, 37.5);
  assert.equal(cmp.toolSearchDiff.newlyDiscoverableIntents.length, 1);

  // KPI 3: Multi-Step Pass^k delta
  assert.equal(cmp.kpis.multiStepPassPowK.deltaPp, 51.8);

  // KPI 4: Small-Model Accuracy delta
  assert.equal(cmp.kpis.smallModelAccuracy.deltaPp, 50.0);

  // KPI 5: Est. $/10k runs saved
  assert.equal(cmp.kpis.costSavedPer10kRuns.savedUsd, 145.05);

  // Failure-to-Pass replay & Top Trimmed Tools
  assert.equal(cmp.counts.fixed, 1);
  assert.equal(cmp.cases[0].transition, "fixed");
  assert.equal(cmp.schemaDiff.topTrimmedTools[0].name, "query_metrics");
  assert.equal(cmp.schemaDiff.topTrimmedTools[0].tokenDelta, -980);
  assert.equal(cmp.schemaDiff.removedCount, 1);

  const term = formatCompareTerminal(cmp, { color: false });
  assert.ok(term.includes("Schema+Resp Token Tax"));
  assert.ok(term.includes("$145.05 saved"));

  const md = formatCompareMarkdown(cmp);
  assert.ok(md.includes("### Top Trimmed Tools"));
  assert.ok(md.includes("query_metrics"));
});

test("generateCompareHtmlReport produces zero-CDN dark/light interactive HTML with XSS-safe script embedding", () => {
  const { before, after } = makeComparisonFixture();
  const cmp = compareRuns(before, after);
  const html = generateCompareHtmlReport(cmp);

  assert.ok(html.startsWith("<!DOCTYPE html>"));
  assert.ok(html.includes('data-theme="dark"'));
  assert.ok(html.includes('[data-theme="light"]'));
  assert.ok(html.includes('id="theme-toggle"'));
  assert.ok(html.includes("Before vs After Trajectory &amp; Tool-Call Replay Inspector"));
  assert.ok(html.includes("Schema Diff — Top Trimmed Tools"));
  assert.ok(html.includes("Deferred tool_search (BM25 + Regex)"));
  assert.ok(!/https?:\/\/[^\s"'<>]+(cdn|fonts\.googleapis|unpkg|jsdelivr)/i.test(html));
  assert.ok(!html.includes("Checkout Ops Benchmark </script>"));
  assert.ok(html.includes("Checkout Ops Benchmark \\u003c/script\\u003e"));
});

test("CLI `mcpbench compare before.json after.json --report diff.html` writes report and enforces regression gate", async () => {
  const { before, after } = makeComparisonFixture();
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "mcpbench-compare-"));
  try {
    const beforePath = path.join(tmpDir, "before.json");
    const afterPath = path.join(tmpDir, "after.json");
    const reportPath = path.join(tmpDir, "diff.html");
    const outJsonPath = path.join(tmpDir, "diff.json");

    await writeFile(beforePath, JSON.stringify(before), "utf8");
    await writeFile(afterPath, JSON.stringify(after), "utf8");

    const okRes = await execFileAsync("node", [
      CLI_BIN,
      "compare",
      beforePath,
      afterPath,
      "--report",
      reportPath,
      "-o",
      outJsonPath,
      "--fail-on-regression",
    ]);
    assert.ok(okRes.stdout.includes("Wrote Executive Diff HTML"));

    const html = await readFile(reportPath, "utf8");
    assert.ok(html.includes("ops-mcp-bloated v1.0 → ops-mcp-lean v2.0"));
    const diffJson = JSON.parse(await readFile(outJsonPath, "utf8"));
    assert.equal(diffJson.counts.fixed, 1);

    // Reverse comparison (after -> before) triggers regression exit code 1
    let exitCode = 0;
    try {
      await execFileAsync("node", [CLI_BIN, "compare", afterPath, beforePath, "--fail-on-regression"]);
    } catch (err) {
      exitCode = err.code;
    }
    assert.equal(exitCode, 1);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
