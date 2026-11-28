import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { diffRuns } from "../src/diff.mjs";
import { compareRuns } from "../src/compare.mjs";
import { evaluateToolSearch } from "../src/tool-search.mjs";
import { runSuite, DEFAULT_SINGLE_TURN_SYSTEM_PROMPT } from "../src/runner.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOOL_CALLING_DIR = path.resolve(__dirname, "../benchmarks/tool-calling");

const EXPECTED_FIXED_CASES = [
  "fs-edit-dryrun-config",
  "git-commit-staged",
  "git-create-branch-from-main",
];

async function loadJson(filePath) {
  return JSON.parse(await readFile(filePath, "utf8"));
}

test("committed benchmark artifacts pin 87.5% -> 100.0% Pass@1 / Pass^3 across 24 cases and 100% Recall@5", async () => {
  const [suite, schemasCore, before, after] = await Promise.all([
    loadJson(path.join(TOOL_CALLING_DIR, "suite.json")),
    loadJson(path.join(TOOL_CALLING_DIR, "schemas-core.json")),
    loadJson(path.join(TOOL_CALLING_DIR, "results-core.json")),
    loadJson(path.join(TOOL_CALLING_DIR, "results-core-inkling-after.json")),
  ]);

  // 1. Suite contract: 24 cases + explicit single-turn direct-execution guidance
  assert.equal(suite.cases.length, 24);
  assert.match(suite.systemPrompt, /single-turn direct execution/i);
  assert.match(DEFAULT_SINGLE_TURN_SYSTEM_PROMPT, /single-turn/i);

  // 2. Recorded post-fix artifact pins 24/24 (100.0% Pass@1, 100.0% Pass^3, k=3)
  assert.equal(after.schemaVersion, "mcpbench/v2");
  assert.equal(after.results.length, 24);
  assert.equal(after.summary.overallPassed, 24);
  assert.equal(after.summary.overallPassRate, 100);
  assert.equal(after.summary.overallPassAt1, 100);
  assert.equal(after.summary.overallPassPowK, 100);
  assert.equal(after.models[0].id, "inkling-2-mini");
  assert.equal(after.models[0].passAt1, 100);
  assert.equal(after.models[0].passPowK, 100);
  for (const r of after.results) {
    assert.equal(r.passed, true, `case ${r.caseId} must pass in after artifact`);
    assert.equal(r.trialsCount, 3, `case ${r.caseId} must have k=3 trials`);
    assert.equal(r.trialsPassed, 3, `case ${r.caseId} must pass 3/3 trials`);
    assert.equal(r.passAt1, 100);
    assert.equal(r.passPowK, 100);
  }

  // 3. diffRuns pins 87.5% -> 100.0% (+12.5pp) and exact 3 read-before-write fixes
  const diff = diffRuns(before, after);
  assert.equal(diff.hasRegression, false);
  assert.equal(diff.regressions.length, 0);
  assert.equal(diff.modelDiffs.length, 1);
  assert.equal(diff.modelDiffs[0].label, "inkling-2-mini");
  assert.equal(diff.modelDiffs[0].basePassRate, 87.5);
  assert.equal(diff.modelDiffs[0].headPassRate, 100);
  assert.equal(diff.modelDiffs[0].passDelta, 12.5);
  assert.deepEqual(
    diff.improvements.map((i) => i.caseId).sort(),
    EXPECTED_FIXED_CASES
  );

  // 4. compareRuns pins Pass@1, Pass^3, Recall@5, and failure-to-pass replay pairs
  const cmp = compareRuns(before, after);
  assert.equal(cmp.hasRegression, false);
  assert.equal(cmp.counts.totalPairs, 24);
  assert.equal(cmp.counts.fixed, 3);
  assert.equal(cmp.counts.regressed, 0);
  assert.equal(cmp.kpis.multiStepPassPowK.after, 100);
  assert.equal(cmp.kpis.multiStepPassPowK.afterPassAt1, 100);
  assert.equal(cmp.kpis.multiStepPassPowK.trialsK, 3);
  assert.equal(cmp.kpis.toolSearchRecallAt5.before, 100);
  assert.equal(cmp.kpis.toolSearchRecallAt5.after, 100);
  assert.equal(cmp.models[0].beforePassAt1, 87.5);
  assert.equal(cmp.models[0].afterPassAt1, 100);
  assert.equal(cmp.models[0].passAt1Delta, 12.5);
  assert.equal(cmp.models[0].beforePassPowK, 87.5);
  assert.equal(cmp.models[0].afterPassPowK, 100);
  assert.deepEqual(
    cmp.cases.filter((c) => c.transition === "fixed").map((c) => c.caseId).sort(),
    EXPECTED_FIXED_CASES
  );

  // Reverse comparison must trip regression gates in both diffRuns and compareRuns
  const revDiff = diffRuns(after, before);
  assert.equal(revDiff.hasRegression, true);
  assert.equal(revDiff.regressions.length, 3);

  const revCmp = compareRuns(after, before);
  assert.equal(revCmp.hasRegression, true);
  assert.equal(revCmp.counts.regressed, 3);

  // 5. Deferred BM25 / Hybrid Tool Search over the 26 verbatim OSS schemas achieves 100% Recall@5
  const bm25Eval = evaluateToolSearch(schemasCore.tools, null, {
    topK: 5,
    mode: "bm25",
    cases: suite.cases,
  });
  assert.equal(bm25Eval.intentSource, "cases");
  assert.equal(bm25Eval.intentCount, 20); // 24 cases minus 4 expectNoTool cases
  assert.equal(bm25Eval.toolCount, 26);
  assert.equal(bm25Eval.recallAt5, 100);
  assert.ok(bm25Eval.mrr >= 0.9);
  assert.equal(bm25Eval.eagerContextTokens, 6365);
  assert.ok(bm25Eval.contextReductionPct >= 75);
});

test("live runSuite replay on benchmarks/tool-calling/suite.json pins 87.5% -> 100.0% Pass@1 / Pass^3 (k=3)", async () => {
  const [suite, beforeArtifact, afterArtifact] = await Promise.all([
    loadJson(path.join(TOOL_CALLING_DIR, "suite.json")),
    loadJson(path.join(TOOL_CALLING_DIR, "results-core.json")),
    loadJson(path.join(TOOL_CALLING_DIR, "results-core-inkling-after.json")),
  ]);

  const promptToCaseId = new Map(suite.cases.map((tc) => [tc.prompt, tc.id]));
  const beforeByCase = new Map(
    beforeArtifact.results
      .filter((r) => r.modelId === "inkling-2-mini")
      .map((r) => [r.caseId, r])
  );
  const afterByCase = new Map(afterArtifact.results.map((r) => [r.caseId, r]));

  const makeReplayInvoke = (byCase, seenSystemPrompts = null) => async (_model, { prompt, systemPrompt }) => {
    if (seenSystemPrompts) seenSystemPrompts.add(systemPrompt);
    const caseId = promptToCaseId.get(prompt);
    const rec = byCase.get(caseId);
    assert.ok(rec, `missing recorded fixture for case ${caseId}`);
    return {
      toolCalls: (rec.toolCalls || []).map((tc, i) => ({
        id: tc.id || `replay_${caseId}_${i}`,
        name: tc.name,
        arguments: tc.arguments || {},
        jsonValid: tc.jsonValid !== false,
      })),
      assistantText: rec.assistantText || "",
      latencyMs: 50,
      usage: { promptTokens: 6400, completionTokens: 40, reasoningTokens: 0, totalTokens: 6440 },
      estimatedCostUsd: 0,
      finishReason: (rec.toolCalls || []).length > 0 ? "tool_calls" : "stop",
      error: null,
    };
  };

  const baseSuite = {
    name: suite.name,
    server: suite.server,
    trials: 3,
    executeTools: true,
    models: [{ id: "inkling-2-mini", name: "inkling-2-mini", tier: "small", model: "inkling-2-mini" }],
    cases: suite.cases,
  };

  // Pre-fix baseline replay (read-before-write misses on 3 cases -> 21/24 = 87.5%)
  const beforeRun = await runSuite(
    { ...baseSuite, systemPrompt: suite.systemPrompt },
    { baseDir: TOOL_CALLING_DIR, invokeFn: makeReplayInvoke(beforeByCase) }
  );
  assert.equal(beforeRun.schemaAudit.toolCount, 26);
  assert.equal(beforeRun.summary.overallPassed, 21);
  assert.equal(beforeRun.models[0].passAt1, 87.5);
  assert.equal(beforeRun.models[0].passPowK, 87.5);
  assert.deepEqual(
    beforeRun.results.filter((r) => !r.passed).map((r) => r.caseId).sort(),
    EXPECTED_FIXED_CASES
  );

  // Post-fix replay omitting suite.systemPrompt so runner defaults to DEFAULT_SINGLE_TURN_SYSTEM_PROMPT
  const seenPrompts = new Set();
  const afterRun = await runSuite(baseSuite, {
    baseDir: TOOL_CALLING_DIR,
    invokeFn: makeReplayInvoke(afterByCase, seenPrompts),
  });
  assert.deepEqual([...seenPrompts], [DEFAULT_SINGLE_TURN_SYSTEM_PROMPT]);
  assert.equal(afterRun.summary.overallPassed, 24);
  assert.equal(afterRun.summary.overallPassRate, 100);
  assert.equal(afterRun.summary.overallPassAt1, 100);
  assert.equal(afterRun.summary.overallPassPowK, 100);
  assert.equal(afterRun.models[0].passAt1, 100);
  assert.equal(afterRun.models[0].passPowK, 100);
  assert.equal(afterRun.models[0].schemaValidity, 100);

  // End-to-end eval engine verification via diffRuns and compareRuns on live replay reports
  const diff = diffRuns(beforeRun, afterRun);
  assert.equal(diff.hasRegression, false);
  assert.equal(diff.overall.passDelta, 12.5);
  assert.deepEqual(
    diff.improvements.map((i) => i.caseId).sort(),
    EXPECTED_FIXED_CASES
  );

  const cmp = compareRuns(beforeRun, afterRun);
  assert.equal(cmp.hasRegression, false);
  assert.equal(cmp.counts.totalPairs, 24);
  assert.equal(cmp.counts.fixed, 3);
  assert.equal(cmp.counts.regressed, 0);
  assert.equal(cmp.kpis.multiStepPassPowK.before, 87.5);
  assert.equal(cmp.kpis.multiStepPassPowK.after, 100);
  assert.equal(cmp.kpis.multiStepPassPowK.deltaPp, 12.5);
  assert.equal(cmp.kpis.multiStepPassPowK.trialsK, 3);
  assert.equal(cmp.kpis.toolSearchRecallAt5.after, 100);
});
