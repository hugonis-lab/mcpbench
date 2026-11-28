import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { diffRuns, formatDiffMarkdown, formatDiffTerminal } from "../src/diff.mjs";
import { generateHtmlReport } from "../src/report-html.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_BIN = path.resolve(__dirname, "../bin/mcpbench.mjs");

function makeSampleReport({ passRate = 100, case2Passed = true, tokens = 900, modelId = "m1", modelName = "Model A" } = {}) {
  return {
    schemaVersion: "mcpbench/v1",
    generatedAt: "2026-11-23T12:00:00.000Z",
    suite: { name: "Test Suite </script><img onerror=alert(1)>", description: "Regression test" },
    server: { transport: "stdio", command: "node", serverInfo: { name: "demo", version: "1.0.0" } },
    schemaAudit: {
      toolCount: 2,
      manifestBytes: 1200,
      estimatedTokens: tokens,
      score: 94,
      grade: "A",
      findings: [],
      perTool: [
        { name: "deploy_service", estimatedTokens: Math.round(tokens * 0.6), bytes: 700, paramCount: 4, schemaDepth: 1, smells: [] },
        { name: "get_logs", estimatedTokens: Math.round(tokens * 0.4), bytes: 500, paramCount: 2, schemaDepth: 1, smells: [] },
      ],
    },
    cases: [
      { id: "c1", name: "Deploy app", category: "normal", prompt: "Deploy app", expectTool: "deploy_service", expectNoTool: false, forbidTools: [], validateSchema: true },
      { id: "c2", name: "Abstain", category: "abstention", prompt: "Tell a joke", expectTool: null, expectNoTool: true, forbidTools: ["deploy_service"], validateSchema: true },
    ],
    models: [
      {
        id: modelId,
        name: modelName,
        model: modelId,
        total: 2,
        passed: case2Passed ? 2 : 1,
        failed: case2Passed ? 0 : 1,
        passRate,
        toolAccuracy: passRate,
        argValidity: 100,
        schemaValidity: 100,
        abstentionRate: case2Passed ? 100 : 0,
        medianLatencyMs: 320,
        estimatedCostUsd: 0,
      },
    ],
    summary: {
      totalEvaluations: 2,
      overallPassed: case2Passed ? 2 : 1,
      overallPassRate: passRate,
      avgToolAccuracy: passRate,
      bestModelId: modelId,
      bestModelName: modelName,
      bestModelPassRate: passRate,
      medianLatencyMs: 320,
      totalCostUsd: 0,
    },
    results: [
      {
        caseId: "c1",
        caseName: "Deploy app",
        category: "normal",
        modelId,
        modelName,
        passed: true,
        status: "pass",
        toolMatch: true,
        argsValid: true,
        schemaValid: true,
        abstained: false,
        failures: [],
        latencyMs: 300,
        usage: { promptTokens: 400, completionTokens: 40, reasoningTokens: 0, totalTokens: 440 },
        toolCalls: [{ name: "deploy_service", jsonValid: true, arguments: { service: "web" } }],
        assistantText: "",
        finishReason: "tool_calls",
      },
      {
        caseId: "c2",
        caseName: "Abstain",
        category: "abstention",
        modelId,
        modelName,
        passed: case2Passed,
        status: case2Passed ? "abstained" : "wrong-tool",
        toolMatch: case2Passed,
        argsValid: case2Passed,
        schemaValid: case2Passed,
        abstained: case2Passed,
        failures: case2Passed ? [] : ["Expected NO tool call, but called deploy_service"],
        latencyMs: 340,
        usage: { promptTokens: 400, completionTokens: 30, reasoningTokens: 0, totalTokens: 430 },
        toolCalls: case2Passed ? [] : [{ name: "deploy_service", jsonValid: true, arguments: {} }],
        assistantText: case2Passed ? "Why did the server cross the road?" : "",
        finishReason: case2Passed ? "stop" : "tool_calls",
      },
    ],
  };
}

test("diffRuns flags pass-rate and schema-bloat regressions and formats Markdown", () => {
  const base = makeSampleReport({ passRate: 100, case2Passed: true, tokens: 900 });
  const head = makeSampleReport({ passRate: 50, case2Passed: false, tokens: 1300 });

  const diff = diffRuns(base, head, { maxTokenGrowth: 250 });
  assert.equal(diff.hasRegression, true);
  assert.equal(diff.overall.passDelta, -50);
  assert.equal(diff.overall.tokenDelta, 400);
  assert.equal(diff.regressions.length, 1);
  assert.equal(diff.regressions[0].caseId, "c2");

  const md = formatDiffMarkdown(diff);
  assert.ok(md.includes("REGRESSION DETECTED"));
  assert.ok(md.includes("-50pp"));
  assert.ok(md.includes("+400 tok"));
});

test("CLI `mcpbench diff --fail-on-regression` exits 1 on regression and 0 on clean pass", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "mcpbench-diff-"));
  try {
    const baseFile = path.join(tmpDir, "base.json");
    const goodFile = path.join(tmpDir, "good.json");
    const badFile = path.join(tmpDir, "bad.json");

    await writeFile(baseFile, JSON.stringify(makeSampleReport({ passRate: 100, case2Passed: true })), "utf8");
    await writeFile(goodFile, JSON.stringify(makeSampleReport({ passRate: 100, case2Passed: true })), "utf8");
    await writeFile(badFile, JSON.stringify(makeSampleReport({ passRate: 50, case2Passed: false })), "utf8");

    const okRes = await execFileAsync("node", [CLI_BIN, "diff", baseFile, goodFile, "--fail-on-regression"]);
    assert.ok(okRes.stdout.includes("NO REGRESSIONS"));

    let exitCode = 0;
    try {
      await execFileAsync("node", [CLI_BIN, "diff", baseFile, badFile, "--fail-on-regression"]);
    } catch (err) {
      exitCode = err.code;
    }
    assert.equal(exitCode, 1);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("generateHtmlReport outputs self-contained zero-CDN HTML with safe script escaping", () => {
  const report = makeSampleReport({ passRate: 50, case2Passed: false });
  const html = generateHtmlReport(report);

  assert.ok(html.startsWith("<!DOCTYPE html>"));
  assert.ok(html.includes("Model × Test Case Reliability Matrix"));
  assert.ok(html.includes("MCP Schema Token Tax"));
  assert.ok(!/https?:\/\/[^\s"'<>]+(cdn|fonts\.googleapis|unpkg|jsdelivr)/i.test(html));
  // Ensure malicious </script> inside title/JSON was safely escaped
  assert.ok(!html.includes("Test Suite </script>"));
  assert.ok(html.includes("Test Suite \\u003c/script\\u003e"));
});

test("diffRuns handles single-model swaps, improvements, and terminal/Markdown formatting", () => {
  const base = makeSampleReport({ passRate: 50, case2Passed: false, tokens: 1200, modelId: "m-old", modelName: "Old Small" });
  const head = makeSampleReport({ passRate: 100, case2Passed: true, tokens: 900, modelId: "m-new", modelName: "New Small" });
  head.models[0].medianLatencyMs = 210;

  const diff = diffRuns(base, head);
  assert.equal(diff.hasRegression, false);
  assert.equal(diff.overall.passDelta, 50);
  assert.equal(diff.overall.tokenDelta, -300);
  assert.equal(diff.modelDiffs.length, 1);
  assert.equal(diff.modelDiffs[0].label, "Old Small → New Small");
  assert.equal(diff.modelDiffs[0].latencyDeltaMs, -110);
  assert.equal(diff.regressions.length, 0);
  assert.equal(diff.improvements.length, 1);
  assert.equal(diff.improvements[0].caseId, "c2");
  assert.equal(diff.improvements[0].baseStatus, "wrong-tool");
  assert.equal(diff.improvements[0].headStatus, "abstained");

  const md = formatDiffMarkdown(diff);
  assert.ok(md.includes("## mcpbench Diff — PASS"));
  assert.ok(md.includes("### Improvements (1)"));
  assert.ok(md.includes("Old Small → New Small"));
  assert.ok(md.includes("+50pp"));
  assert.ok(md.includes("-300 tok"));

  const termPlain = formatDiffTerminal(diff, { color: false });
  assert.ok(termPlain.includes("NO REGRESSIONS"));
  assert.ok(termPlain.includes("Improvements (1)"));
  assert.ok(termPlain.includes("+ [New Small] c2: wrong-tool → abstained"));
  assert.ok(!termPlain.includes("\x1b["));

  const termColor = formatDiffTerminal(diff, { color: true });
  assert.ok(termColor.includes("\x1b[32m"));
  assert.ok(termColor.includes("Improvements (1)"));
});

test("diffRuns catches per-model regressions when overall pass rate is flat and honors gate thresholds", () => {
  const base = {
    summary: { overallPassRate: 75 },
    schemaAudit: { estimatedTokens: 1000, grade: "A" },
    models: [
      { id: "m1", name: "Model 1", passRate: 50, toolAccuracy: 50, medianLatencyMs: 200 },
      { id: "m2", name: "Model 2", passRate: 100, toolAccuracy: 100, medianLatencyMs: 300 },
    ],
    results: [
      { modelId: "m1", modelName: "Model 1", caseId: "c1", caseName: "C1", passed: false, status: "wrong-tool", failures: ["wrong"] },
      { modelId: "m2", modelName: "Model 2", caseId: "c1", caseName: "C1", passed: true, status: "pass", failures: [] },
    ],
  };
  const head = {
    summary: { overallPassRate: 75 },
    schemaAudit: { estimatedTokens: 1500, grade: "B" },
    models: [
      { id: "m1", name: "Model 1", passRate: 100, toolAccuracy: 100, medianLatencyMs: 200 },
      { id: "m2", name: "Model 2", passRate: 50, toolAccuracy: 50, medianLatencyMs: 350 },
    ],
    results: [
      { modelId: "m1", modelName: "Model 1", caseId: "c1", caseName: "C1", passed: true, status: "pass", failures: [] },
      { modelId: "m2", modelName: "Model 2", caseId: "c1", caseName: "C1", passed: false, status: "wrong-tool", failures: ["called wrong"] },
      { modelId: "m2", modelName: "Model 2", caseId: "c-new", caseName: "New", passed: false, status: "wrong-tool", failures: [] },
    ],
  };

  const diff = diffRuns(base, head, { maxTokenGrowth: 250, minPassDelta: 0 });
  assert.equal(diff.hasRegression, true);
  assert.equal(diff.overall.passDelta, 0);
  assert.equal(diff.regressions.length, 1);
  assert.equal(diff.improvements.length, 1);
  assert.ok(diff.reasons.some((r) => r.includes('Model "Model 2" pass rate regressed')));
  assert.ok(diff.reasons.some((r) => r.includes("1 previously passing case(s) regressed")));
  assert.ok(diff.reasons.some((r) => r.includes("Schema token tax grew by +500 tokens")));

  const term = formatDiffTerminal(diff, { color: true });
  assert.ok(term.includes("REGRESSION DETECTED"));
  assert.ok(term.includes("Regressions (1)"));
  assert.ok(term.includes("Improvements (1)"));
  assert.ok(term.includes("Gate Summary:"));
  assert.ok(term.includes("0pp"));

  // Disabling maxTokenGrowth with null ignores token bloat when pass rates are equal
  const cleanHead = {
    ...base,
    schemaAudit: { estimatedTokens: 2000, grade: "C" },
  };
  const noTokenGate = diffRuns(base, cleanHead, { maxTokenGrowth: null });
  assert.equal(noTokenGate.hasRegression, false);
  assert.equal(noTokenGate.overall.tokenDelta, 1000);

  // Latency regression gate flags median latency growth exceeding pct or ms budgets
  const slowHead = {
    ...base,
    models: [
      { id: "m1", name: "Model 1", passRate: 50, toolAccuracy: 50, medianLatencyMs: 260 },
      { id: "m2", name: "Model 2", passRate: 100, toolAccuracy: 100, medianLatencyMs: 300 },
    ],
  };
  const latGate = diffRuns(base, slowHead, { maxLatencyGrowthPct: 20, maxLatencyGrowthMs: 50 });
  assert.equal(latGate.hasRegression, true);
  assert.equal(latGate.modelDiffs[0].latencyDeltaMs, 60);
  assert.equal(latGate.modelDiffs[0].latencyDeltaPct, 30);
  assert.ok(latGate.reasons.some((r) => r.includes('Model "Model 1" median latency regressed by +30%')));
  assert.ok(latGate.reasons.some((r) => r.includes('Model "Model 1" median latency grew by +60ms')));
});
