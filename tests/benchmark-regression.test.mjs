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
const CASE_STUDY_DIR = path.resolve(__dirname, "../benchmarks/case-study");
const LATENCY_BASELINE_PATH = path.join(TOOL_CALLING_DIR, "latency-baseline.json");

const EXPECTED_FIXED_CASES = [
  "fs-edit-dryrun-config",
  "git-commit-staged",
  "git-create-branch-from-main",
];

async function loadJson(filePath) {
  return JSON.parse(await readFile(filePath, "utf8"));
}

function computeModelLatencyStats(report, modelId) {
  const model = (report.models || []).find((m) => m.id === modelId);
  assert.ok(model, `missing model ${modelId} in report`);

  const rows = (report.results || []).filter((r) => r.modelId === modelId);
  assert.ok(rows.length > 0, `missing result rows for model ${modelId}`);

  const trialLatencies = [];
  for (const r of rows) {
    assert.ok(
      typeof r.latencyMs === "number" && Number.isFinite(r.latencyMs) && r.latencyMs > 0,
      `case ${r.caseId} for ${modelId} must record positive latencyMs`
    );
    if (Array.isArray(r.trials) && r.trials.length > 0) {
      for (const tr of r.trials) {
        assert.ok(
          typeof tr.latencyMs === "number" && Number.isFinite(tr.latencyMs) && tr.latencyMs > 0,
          `trial ${tr.trial} of ${r.caseId} for ${modelId} must record positive latencyMs`
        );
        trialLatencies.push(tr.latencyMs);
      }
    } else {
      trialLatencies.push(r.latencyMs);
    }
  }

  const totalLatencyMs = trialLatencies.reduce((sum, v) => sum + v, 0);
  const meanLatencyMs = Number((totalLatencyMs / trialLatencies.length).toFixed(1));
  const throughputPerSec = Number((trialLatencies.length / (totalLatencyMs / 1000)).toFixed(3));
  const completionTokPerSec = Number(
    ((model.totalCompletionTokens || 0) / (totalLatencyMs / 1000)).toFixed(1)
  );

  return {
    medianLatencyMs: model.medianLatencyMs,
    p95LatencyMs: model.p95LatencyMs,
    meanLatencyMs,
    throughputPerSec,
    completionTokPerSec,
    sampleCount: trialLatencies.length,
  };
}

function assertLatencyBudget(stats, baselineModel, tolerancePct, label) {
  const maxFactor = 1 + tolerancePct / 100;
  const minFactor = 1 - tolerancePct / 100;

  const maxMedianMs = Math.round(baselineModel.medianLatencyMs * maxFactor);
  const maxP95Ms = Math.round(baselineModel.p95LatencyMs * maxFactor);
  const maxMeanMs = Number((baselineModel.meanLatencyMs * maxFactor).toFixed(1));
  const baseThroughput = baselineModel.throughputTrialsPerSec ?? baselineModel.throughputCasesPerSec;
  const minThroughput = Number((baseThroughput * minFactor).toFixed(3));

  assert.ok(
    stats.medianLatencyMs > 0 && stats.medianLatencyMs <= maxMedianMs,
    `${label}: medianLatencyMs ${stats.medianLatencyMs}ms exceeded budget ${maxMedianMs}ms (baseline ${baselineModel.medianLatencyMs}ms + ${tolerancePct}%)`
  );
  assert.ok(
    stats.p95LatencyMs > 0 && stats.p95LatencyMs <= maxP95Ms,
    `${label}: p95LatencyMs ${stats.p95LatencyMs}ms exceeded budget ${maxP95Ms}ms (baseline ${baselineModel.p95LatencyMs}ms + ${tolerancePct}%)`
  );
  assert.ok(
    stats.meanLatencyMs > 0 && stats.meanLatencyMs <= maxMeanMs,
    `${label}: meanLatencyMs ${stats.meanLatencyMs}ms exceeded budget ${maxMeanMs}ms (baseline ${baselineModel.meanLatencyMs}ms + ${tolerancePct}%)`
  );
  assert.ok(
    stats.throughputPerSec >= minThroughput,
    `${label}: throughput ${stats.throughputPerSec} evals/s dropped below budget ${minThroughput} evals/s (baseline ${baseThroughput} - ${tolerancePct}%)`
  );

  if (typeof baselineModel.completionTokPerSec === "number") {
    const minTokPerSec = Number((baselineModel.completionTokPerSec * minFactor).toFixed(1));
    assert.ok(
      stats.completionTokPerSec >= minTokPerSec,
      `${label}: completion throughput ${stats.completionTokPerSec} tok/s dropped below budget ${minTokPerSec} tok/s (baseline ${baselineModel.completionTokPerSec} - ${tolerancePct}%)`
    );
  }
}

test("committed benchmark artifacts pin 87.5% -> 100.0% Pass@1 / Pass^3, 100% Recall@5, and latency/throughput budgets", async () => {
  const [suite, schemasCore, before, after, baseline] = await Promise.all([
    loadJson(path.join(TOOL_CALLING_DIR, "suite.json")),
    loadJson(path.join(TOOL_CALLING_DIR, "schemas-core.json")),
    loadJson(path.join(TOOL_CALLING_DIR, "results-core.json")),
    loadJson(path.join(TOOL_CALLING_DIR, "results-core-inkling-after.json")),
    loadJson(LATENCY_BASELINE_PATH),
  ]);

  const tolPct = baseline.artifactTolerancePct;
  const deltaBudget = baseline.artifacts.resultsCoreInklingAfter.deltaVsBefore["inkling-2-mini"];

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

  // 2b. Checked-in latency & throughput regression budgets across results-core and results-core-inkling-after
  for (const [modelId, modelBudget] of Object.entries(baseline.artifacts.resultsCore.models)) {
    const stats = computeModelLatencyStats(before, modelId);
    assertLatencyBudget(stats, modelBudget, tolPct, `results-core/${modelId}`);
  }
  const afterInklingStats = computeModelLatencyStats(after, "inkling-2-mini");
  const beforeInklingStats = computeModelLatencyStats(before, "inkling-2-mini");
  assertLatencyBudget(
    afterInklingStats,
    baseline.artifacts.resultsCoreInklingAfter.models["inkling-2-mini"],
    tolPct,
    "results-core-inkling-after/inkling-2-mini"
  );
  assert.ok(
    afterInklingStats.p95LatencyMs - beforeInklingStats.p95LatencyMs <= deltaBudget.maxP95DeltaMs,
    `inkling-2-mini p95 latency regressed (${beforeInklingStats.p95LatencyMs}ms -> ${afterInklingStats.p95LatencyMs}ms)`
  );

  // 3. diffRuns pins 87.5% -> 100.0% (+12.5pp), exact 3 fixes, and median latency within budget
  const diff = diffRuns(before, after, {
    maxLatencyGrowthPct: deltaBudget.maxMedianGrowthPct,
    maxLatencyGrowthMs: deltaBudget.maxMedianGrowthMs,
  });
  assert.equal(diff.hasRegression, false);
  assert.equal(diff.regressions.length, 0);
  assert.equal(diff.modelDiffs.length, 1);
  assert.equal(diff.modelDiffs[0].label, "inkling-2-mini");
  assert.equal(diff.modelDiffs[0].basePassRate, 87.5);
  assert.equal(diff.modelDiffs[0].headPassRate, 100);
  assert.equal(diff.modelDiffs[0].passDelta, 12.5);
  assert.equal(diff.modelDiffs[0].baseLatencyMs, 464);
  assert.equal(diff.modelDiffs[0].headLatencyMs, 565);
  assert.equal(diff.modelDiffs[0].latencyDeltaMs, 101);
  assert.equal(diff.modelDiffs[0].latencyDeltaPct, 21.8);
  assert.deepEqual(
    diff.improvements.map((i) => i.caseId).sort(),
    EXPECTED_FIXED_CASES
  );

  // 4. compareRuns pins Pass@1, Pass^3, Recall@5, latency delta, and failure-to-pass replay pairs
  const cmp = compareRuns(before, after, {
    maxLatencyGrowthPct: deltaBudget.maxMedianGrowthPct,
    maxLatencyGrowthMs: deltaBudget.maxMedianGrowthMs,
  });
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
  assert.equal(cmp.models[0].beforeLatencyMs, 464);
  assert.equal(cmp.models[0].afterLatencyMs, 565);
  assert.equal(cmp.models[0].latencyDeltaMs, 101);
  assert.equal(cmp.models[0].latencyDeltaPct, 21.8);
  assert.deepEqual(
    cmp.cases.filter((c) => c.transition === "fixed").map((c) => c.caseId).sort(),
    EXPECTED_FIXED_CASES
  );

  // Reverse comparison must trip accuracy regression gates in both diffRuns and compareRuns
  const revDiff = diffRuns(after, before);
  assert.equal(revDiff.hasRegression, true);
  assert.equal(revDiff.regressions.length, 3);

  const revCmp = compareRuns(after, before);
  assert.equal(revCmp.hasRegression, true);
  assert.equal(revCmp.counts.regressed, 3);

  // Synthetic latency spike with 100% accuracy MUST trip latency regression gates in diffRuns & compareRuns
  const slowAfter = structuredClone(after);
  slowAfter.models[0].medianLatencyMs = Math.round(beforeInklingStats.medianLatencyMs * 1.4); // +40% slowdown (650ms)
  const slowDiff = diffRuns(before, slowAfter, {
    maxLatencyGrowthPct: deltaBudget.maxMedianGrowthPct,
    maxLatencyGrowthMs: deltaBudget.maxMedianGrowthMs,
  });
  assert.equal(slowDiff.hasRegression, true);
  assert.ok(slowDiff.reasons.some((r) => /median latency regressed by \+40\.1%/i.test(r)));
  assert.ok(slowDiff.reasons.some((r) => /median latency grew by \+186ms/i.test(r)));

  const slowCmp = compareRuns(before, slowAfter, {
    maxLatencyGrowthPct: deltaBudget.maxMedianGrowthPct,
    maxLatencyGrowthMs: deltaBudget.maxMedianGrowthMs,
  });
  assert.equal(slowCmp.hasRegression, true);
  assert.ok(slowCmp.reasons.some((r) => /median latency regressed by \+40\.1%/i.test(r)));
  assert.ok(slowCmp.reasons.some((r) => /median latency grew by \+186ms/i.test(r)));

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

test("committed filesystem case-study artifacts pin optimization latency reduction and throughput budgets", async () => {
  const [before, after, baseline] = await Promise.all([
    loadJson(path.join(CASE_STUDY_DIR, "results-before.json")),
    loadJson(path.join(CASE_STUDY_DIR, "results-after.json")),
    loadJson(LATENCY_BASELINE_PATH),
  ]);

  const tolPct = baseline.artifactTolerancePct;
  const csModels = baseline.artifacts.caseStudy.models;

  for (const [modelId, spec] of Object.entries(csModels)) {
    const beforeStats = computeModelLatencyStats(before, modelId);
    const afterStats = computeModelLatencyStats(after, modelId);

    assert.equal(beforeStats.medianLatencyMs, spec.beforeMedianLatencyMs);
    assertLatencyBudget(
      afterStats,
      {
        medianLatencyMs: spec.afterMedianLatencyMs,
        p95LatencyMs: spec.afterP95LatencyMs,
        meanLatencyMs: spec.afterMeanLatencyMs,
        throughputTrialsPerSec: spec.afterThroughputTrialsPerSec,
      },
      tolPct,
      `case-study-after/${modelId}`
    );

    if (typeof spec.minMedianReductionPct === "number") {
      const reductionPct = Number(
        (((beforeStats.medianLatencyMs - afterStats.medianLatencyMs) / beforeStats.medianLatencyMs) * 100).toFixed(1)
      );
      assert.ok(
        reductionPct >= spec.minMedianReductionPct,
        `case-study/${modelId}: median latency reduction ${reductionPct}% fell below ${spec.minMedianReductionPct}% floor`
      );
    }
  }

  // Case study Before -> After must pass strict +10% median latency growth gate across both models
  const cmp = compareRuns(before, after, {
    maxLatencyGrowthPct: csModels["inkling-2-mini"].maxMedianGrowthPct,
  });
  assert.equal(cmp.hasRegression, false);
  const heavyDiff = cmp.models.find((m) => m.id === "glm-5.3-flash");
  assert.ok(heavyDiff && heavyDiff.latencyDeltaMs < -1500 && heavyDiff.latencyDeltaPct <= -40);
});

test("live runSuite replay on benchmarks/tool-calling/suite.json pins Pass@1, Pass^3, recorded latency, and wall-clock throughput", async () => {
  const [suite, beforeArtifact, afterArtifact, baseline] = await Promise.all([
    loadJson(path.join(TOOL_CALLING_DIR, "suite.json")),
    loadJson(path.join(TOOL_CALLING_DIR, "results-core.json")),
    loadJson(path.join(TOOL_CALLING_DIR, "results-core-inkling-after.json")),
    loadJson(LATENCY_BASELINE_PATH),
  ]);

  const deltaBudget = baseline.artifacts.resultsCoreInklingAfter.deltaVsBefore["inkling-2-mini"];
  const replaySpec = baseline.harness.replaySuite;
  const promptToCaseId = new Map(suite.cases.map((tc) => [tc.prompt, tc.id]));
  const beforeByCase = new Map(
    beforeArtifact.results
      .filter((r) => r.modelId === "inkling-2-mini")
      .map((r) => [r.caseId, r])
  );
  const afterByCase = new Map(afterArtifact.results.map((r) => [r.caseId, r]));

  const makeReplayInvoke = (byCase, seenSystemPrompts = null) => {
    const callCounts = new Map();
    return async (_model, { prompt, systemPrompt }) => {
      if (seenSystemPrompts) seenSystemPrompts.add(systemPrompt);
      const caseId = promptToCaseId.get(prompt);
      const rec = byCase.get(caseId);
      assert.ok(rec, `missing recorded fixture for case ${caseId}`);
      const trialIdx = callCounts.get(caseId) || 0;
      callCounts.set(caseId, trialIdx + 1);
      const recordedTrial = Array.isArray(rec.trials) ? rec.trials[trialIdx] : null;
      const latencyMs = recordedTrial?.latencyMs ?? rec.latencyMs ?? 50;
      return {
        toolCalls: (rec.toolCalls || []).map((tc, i) => ({
          id: tc.id || `replay_${caseId}_${i}`,
          name: tc.name,
          arguments: tc.arguments || {},
          jsonValid: tc.jsonValid !== false,
        })),
        assistantText: rec.assistantText || "",
        latencyMs,
        usage: { promptTokens: 6400, completionTokens: 40, reasoningTokens: 0, totalTokens: 6440 },
        estimatedCostUsd: 0,
        finishReason: (rec.toolCalls || []).length > 0 ? "tool_calls" : "stop",
        error: null,
      };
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

  const replayStartedAt = performance.now();

  // Pre-fix baseline replay (read-before-write misses on 3 cases -> 21/24 = 87.5%)
  const beforeRun = await runSuite(
    { ...baseSuite, systemPrompt: suite.systemPrompt },
    { baseDir: TOOL_CALLING_DIR, invokeFn: makeReplayInvoke(beforeByCase) }
  );
  assert.equal(beforeRun.schemaAudit.toolCount, 26);
  assert.equal(beforeRun.summary.overallPassed, 21);
  assert.equal(beforeRun.models[0].passAt1, 87.5);
  assert.equal(beforeRun.models[0].passPowK, 87.5);
  assert.equal(beforeRun.models[0].medianLatencyMs, 464);
  assert.equal(beforeRun.models[0].p95LatencyMs, 2199);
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

  const replayElapsedMs = Math.round(performance.now() - replayStartedAt);

  assert.deepEqual([...seenPrompts], [DEFAULT_SINGLE_TURN_SYSTEM_PROMPT]);
  assert.equal(afterRun.summary.overallPassed, 24);
  assert.equal(afterRun.summary.overallPassRate, 100);
  assert.equal(afterRun.summary.overallPassAt1, 100);
  assert.equal(afterRun.summary.overallPassPowK, 100);
  assert.equal(afterRun.models[0].passAt1, 100);
  assert.equal(afterRun.models[0].passPowK, 100);
  assert.equal(afterRun.models[0].schemaValidity, 100);
  assert.equal(afterRun.models[0].medianLatencyMs, 565);
  assert.equal(afterRun.models[0].p95LatencyMs, 1553);

  // Wall-clock harness latency & throughput regression gate (2 x 72 = 144 live stdio MCP trials)
  const defaultReplayMaxMs = Math.round(replaySpec.budgetWallMs * (1 + replaySpec.tolerancePct / 100));
  const envReplayMaxMs = Number(process.env.MCPBENCH_REPLAY_MAX_MS);
  const effectiveReplayMaxMs =
    Number.isFinite(envReplayMaxMs) && envReplayMaxMs > 0 ? Math.round(envReplayMaxMs) : defaultReplayMaxMs;
  const replayThroughputTrialsPerSec = Number(
    (replaySpec.totalTrials / (Math.max(1, replayElapsedMs) / 1000)).toFixed(1)
  );

  assert.ok(
    replayElapsedMs <= effectiveReplayMaxMs,
    `live 144-trial runSuite replay took ${replayElapsedMs}ms, exceeding budget ${effectiveReplayMaxMs}ms (baseline ${replaySpec.measuredWallMs}ms, budget ${replaySpec.budgetWallMs}ms + ${replaySpec.tolerancePct}% tolerance)`
  );
  if (!(Number.isFinite(envReplayMaxMs) && envReplayMaxMs > 0)) {
    assert.ok(
      replayThroughputTrialsPerSec >= replaySpec.minThroughputTrialsPerSec,
      `live runSuite replay throughput ${replayThroughputTrialsPerSec} trials/s dropped below ${replaySpec.minThroughputTrialsPerSec} trials/s floor`
    );
  }

  // End-to-end eval engine verification via diffRuns and compareRuns on live replay reports
  const diff = diffRuns(beforeRun, afterRun, {
    maxLatencyGrowthPct: deltaBudget.maxMedianGrowthPct,
    maxLatencyGrowthMs: deltaBudget.maxMedianGrowthMs,
  });
  assert.equal(diff.hasRegression, false);
  assert.equal(diff.overall.passDelta, 12.5);
  assert.equal(diff.modelDiffs[0].latencyDeltaMs, 101);
  assert.equal(diff.modelDiffs[0].latencyDeltaPct, 21.8);
  assert.deepEqual(
    diff.improvements.map((i) => i.caseId).sort(),
    EXPECTED_FIXED_CASES
  );

  const cmp = compareRuns(beforeRun, afterRun, {
    maxLatencyGrowthPct: deltaBudget.maxMedianGrowthPct,
    maxLatencyGrowthMs: deltaBudget.maxMedianGrowthMs,
  });
  assert.equal(cmp.hasRegression, false);
  assert.equal(cmp.counts.totalPairs, 24);
  assert.equal(cmp.counts.fixed, 3);
  assert.equal(cmp.counts.regressed, 0);
  assert.equal(cmp.kpis.multiStepPassPowK.before, 87.5);
  assert.equal(cmp.kpis.multiStepPassPowK.after, 100);
  assert.equal(cmp.kpis.multiStepPassPowK.deltaPp, 12.5);
  assert.equal(cmp.kpis.multiStepPassPowK.trialsK, 3);
  assert.equal(cmp.kpis.toolSearchRecallAt5.after, 100);
  assert.equal(cmp.models[0].latencyDeltaMs, 101);
  assert.equal(cmp.models[0].latencyDeltaPct, 21.8);
});
