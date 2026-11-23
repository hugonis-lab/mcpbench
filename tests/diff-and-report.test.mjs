import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { diffRuns, formatDiffMarkdown } from "../src/diff.mjs";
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
