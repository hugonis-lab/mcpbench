#!/usr/bin/env node
/**
 * Offline benchmark regression threshold gate for mcpbench (zero-dependency).
 *
 * Compares recorded or fresh candidate benchmark runs against the checked-in
 * 2026-11-23/28 baselines in benchmarks/regression-thresholds.json and exits 1
 * if any pass-rate, latency, throughput, or token-tax metric degrades beyond tolerance:
 *   - Pass rate / accuracy / recall / schema score: max 5% drop (default)
 *   - Median, p95, and average latency (and throughput drop): max 5% regression (default)
 *   - Schema, response, prompt, and combined token tax: max 10% growth (default)
 *
 * Usage:
 *   npm run bench:gate
 *   node scripts/bench-gate.mjs --suite core-after --candidate path/to/fresh-run.json
 *   node scripts/bench-gate.mjs --suite bloat,latency-baseline --json
 *   node scripts/bench-gate.mjs --json
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "..");
export const DEFAULT_THRESHOLDS_PATH = path.join(
  REPO_ROOT,
  "benchmarks",
  "regression-thresholds.json"
);
export const DEFAULT_SUITES = Object.freeze([
  "core-before",
  "core-after",
  "case-study-before",
  "case-study-after",
  "bloat",
  "latency-baseline",
]);

function round(val, decimals = 1) {
  return Number(Number(val).toFixed(decimals));
}

function isFiniteNumber(val) {
  return typeof val === "number" && Number.isFinite(val);
}

function parseOptionalNumber(raw, label) {
  if (raw === undefined || raw === null || raw === "") return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`Invalid numeric value for ${label}: ${raw}`);
  }
  return num;
}

export function extractSuiteMetrics(report) {
  if (!report || typeof report !== "object") {
    throw new Error("Benchmark report must be a JSON object");
  }

  if (
    report.schemaVersion === "mcpbench-latency-baseline/v1" ||
    (report.artifacts && typeof report.artifacts === "object" && !Array.isArray(report.models))
  ) {
    const models = {};
    for (const [artifactKey, artifact] of Object.entries(report.artifacts || {})) {
      if (!artifact || typeof artifact !== "object") continue;
      for (const [modelId, m] of Object.entries(artifact.models || {})) {
        if (!m || typeof m !== "object") continue;
        const key = `${artifactKey}/${modelId}`;
        const medianLatencyMs = isFiniteNumber(m.medianLatencyMs)
          ? m.medianLatencyMs
          : (isFiniteNumber(m.afterMedianLatencyMs) ? m.afterMedianLatencyMs : null);
        const p95LatencyMs = isFiniteNumber(m.p95LatencyMs)
          ? m.p95LatencyMs
          : (isFiniteNumber(m.afterP95LatencyMs) ? m.afterP95LatencyMs : null);
        const avgLatencyMs = isFiniteNumber(m.meanLatencyMs)
          ? m.meanLatencyMs
          : (isFiniteNumber(m.afterMeanLatencyMs) ? m.afterMeanLatencyMs : null);
        const throughputPerSec = isFiniteNumber(m.throughputTrialsPerSec)
          ? m.throughputTrialsPerSec
          : (isFiniteNumber(m.throughputCasesPerSec)
            ? m.throughputCasesPerSec
            : (isFiniteNumber(m.afterThroughputTrialsPerSec)
              ? m.afterThroughputTrialsPerSec
              : (isFiniteNumber(m.afterThroughputCasesPerSec) ? m.afterThroughputCasesPerSec : null)));
        const completionTokPerSec = isFiniteNumber(m.completionTokPerSec)
          ? m.completionTokPerSec
          : null;

        models[key] = {
          passRate: null,
          passAt1: null,
          passPowK: null,
          toolAccuracy: null,
          argValidity: null,
          abstentionRate: null,
          medianLatencyMs,
          p95LatencyMs,
          avgLatencyMs,
          avgPromptTokens: null,
          throughputPerSec,
          completionTokPerSec,
        };
      }
    }

    const harness = {};
    for (const [targetId, h] of Object.entries(report.harness || {})) {
      if (!h || typeof h !== "object") continue;
      harness[targetId] = {
        measuredWallMs: isFiniteNumber(h.measuredWallMs) ? h.measuredWallMs : null,
        budgetWallMs: isFiniteNumber(h.budgetWallMs) ? h.budgetWallMs : null,
        minThroughputTrialsPerSec: isFiniteNumber(h.minThroughputTrialsPerSec)
          ? h.minThroughputTrialsPerSec
          : null,
        maxLoopbackModelMedianMs: isFiniteNumber(h.maxLoopbackModelMedianMs)
          ? h.maxLoopbackModelMedianMs
          : null,
      };
    }

    return {
      schemaAudit: null,
      toolSearch: null,
      responseTokenTax: null,
      models,
      harness,
      caseCount: null,
    };
  }

  const models = {};
  for (const m of report.models || []) {
    const rows = (report.results || []).filter((r) => r.modelId === m.id);
    const trialLatencies = [];
    for (const r of rows) {
      if (Array.isArray(r.trials) && r.trials.length > 0) {
        for (const tr of r.trials) {
          if (isFiniteNumber(tr.latencyMs) && tr.latencyMs > 0) {
            trialLatencies.push(tr.latencyMs);
          }
        }
      } else if (isFiniteNumber(r.latencyMs) && r.latencyMs > 0) {
        trialLatencies.push(r.latencyMs);
      }
    }

    const totalLatencyMs = trialLatencies.reduce((s, v) => s + v, 0);
    const avgLatencyMs =
      trialLatencies.length > 0
        ? round(totalLatencyMs / trialLatencies.length, 1)
        : null;
    const throughputPerSec =
      trialLatencies.length > 0 && totalLatencyMs > 0
        ? round(trialLatencies.length / (totalLatencyMs / 1000), 3)
        : null;
    const completionTokPerSec =
      isFiniteNumber(m.totalCompletionTokens) && totalLatencyMs > 0
        ? round(m.totalCompletionTokens / (totalLatencyMs / 1000), 1)
        : null;

    const trialCount = isFiniteNumber(m.totalTrials) && m.totalTrials > 0
      ? m.totalTrials
      : trialLatencies.length || m.total || 0;
    const avgPromptTokens =
      isFiniteNumber(m.totalPromptTokens) && trialCount > 0
        ? round(m.totalPromptTokens / trialCount, 1)
        : null;

    models[m.id] = {
      passRate: isFiniteNumber(m.passRate) ? m.passRate : null,
      passAt1: isFiniteNumber(m.passAt1) ? m.passAt1 : (isFiniteNumber(m.passRate) ? m.passRate : null),
      passPowK: isFiniteNumber(m.passPowK) ? m.passPowK : (isFiniteNumber(m.passRate) ? m.passRate : null),
      toolAccuracy: isFiniteNumber(m.toolAccuracy) ? m.toolAccuracy : null,
      argValidity: isFiniteNumber(m.argValidity) ? m.argValidity : null,
      abstentionRate: isFiniteNumber(m.abstentionRate) ? m.abstentionRate : null,
      medianLatencyMs: isFiniteNumber(m.medianLatencyMs) ? m.medianLatencyMs : null,
      p95LatencyMs: isFiniteNumber(m.p95LatencyMs) ? m.p95LatencyMs : null,
      avgLatencyMs,
      avgPromptTokens,
      throughputPerSec,
      completionTokPerSec,
    };
  }

  const schemaAudit = report.schemaAudit
    ? {
        score: isFiniteNumber(report.schemaAudit.score) ? report.schemaAudit.score : null,
        grade: typeof report.schemaAudit.grade === "string" ? report.schemaAudit.grade : null,
        toolCount: isFiniteNumber(report.schemaAudit.toolCount) ? report.schemaAudit.toolCount : null,
        estimatedTokens: isFiniteNumber(report.schemaAudit.estimatedTokens)
          ? report.schemaAudit.estimatedTokens
          : null,
      }
    : null;

  const toolSearch = report.toolSearch
    ? {
        recallAt5: isFiniteNumber(report.toolSearch.recallAt5) ? report.toolSearch.recallAt5 : null,
        deferredContextTokens: isFiniteNumber(report.toolSearch.deferredContextTokens)
          ? report.toolSearch.deferredContextTokens
          : null,
      }
    : null;

  const rtt = report.responseTokenTax;
  const responseTokenTax = rtt
    ? {
        avgTokensPerCall: isFiniteNumber(rtt.avgTokensPerCall) ? rtt.avgTokensPerCall : null,
        p95Tokens: isFiniteNumber(rtt.p95Tokens)
          ? rtt.p95Tokens
          : (isFiniteNumber(rtt.p95TokensPerCall) ? rtt.p95TokensPerCall : null),
        avgTokensPerRun: isFiniteNumber(rtt.avgTokensPerRun) ? rtt.avgTokensPerRun : null,
        combinedContextTokensPerRun: isFiniteNumber(rtt.combinedContextTokensPerRun)
          ? rtt.combinedContextTokensPerRun
          : null,
      }
    : null;

  const caseCount = isFiniteNumber(report.suite?.caseCount)
    ? report.suite.caseCount
    : (Array.isArray(report.cases) ? report.cases.length : null);

  return {
    schemaAudit,
    toolSearch,
    responseTokenTax,
    models,
    harness: null,
    caseCount,
  };
}

function makeCheck({ suite, metric, category, actual, baseline, limit, direction, unit, passed, reason }) {
  return { suite, metric, category, actual, baseline, limit, direction, unit, passed, reason: reason || null };
}

function checkMinBound({ suite, metric, category, actual, baseline, dropTolerancePct, unit, decimals = 2 }) {
  const minAllowed = round(baseline * (1 - dropTolerancePct / 100), decimals);
  if (!isFiniteNumber(actual)) {
    return makeCheck({
      suite,
      metric,
      category,
      actual: null,
      baseline,
      limit: minAllowed,
      direction: "min",
      unit,
      passed: false,
      reason: `${suite} ${metric}: missing numeric metric (baseline ${baseline}${unit})`,
    });
  }
  const passed = actual >= minAllowed;
  const deltaPct = baseline > 0 ? round(((actual - baseline) / baseline) * 100, 1) : 0;
  return makeCheck({
    suite,
    metric,
    category,
    actual,
    baseline,
    limit: minAllowed,
    direction: "min",
    unit,
    passed,
    reason: passed
      ? null
      : `${suite} ${metric}: ${actual}${unit} dropped below floor ${minAllowed}${unit} (baseline ${baseline}${unit}, ${deltaPct}%, max -${dropTolerancePct}%)`,
  });
}

function checkMaxBound({ suite, metric, category, actual, baseline, growthTolerancePct, unit, requirePositive = false }) {
  const maxAllowed = round(baseline * (1 + growthTolerancePct / 100), 1);
  if (!isFiniteNumber(actual) || (requirePositive && actual <= 0) || actual < 0) {
    return makeCheck({
      suite,
      metric,
      category,
      actual: isFiniteNumber(actual) ? actual : null,
      baseline,
      limit: maxAllowed,
      direction: "max",
      unit,
      passed: false,
      reason: `${suite} ${metric}: invalid or missing metric ${actual} (baseline ${baseline}${unit})`,
    });
  }
  const passed = actual <= maxAllowed;
  const deltaPct = baseline > 0 ? round(((actual - baseline) / baseline) * 100, 1) : 0;
  return makeCheck({
    suite,
    metric,
    category,
    actual,
    baseline,
    limit: maxAllowed,
    direction: "max",
    unit,
    passed,
    reason: passed
      ? null
      : `${suite} ${metric}: ${actual}${unit} exceeded ceiling ${maxAllowed}${unit} (baseline ${baseline}${unit}, +${deltaPct}%, max +${growthTolerancePct}%)`,
  });
}

export function evaluateSuiteAgainstBaseline(suiteId, report, spec, tolerances, options = {}) {
  const metrics = extractSuiteMetrics(report);
  const checks = [];

  if (isFiniteNumber(spec.expectedCases)) {
    checks.push(
      checkMinBound({
        suite: suiteId,
        metric: "suite.caseCount",
        category: "structure",
        actual: metrics.caseCount,
        baseline: spec.expectedCases,
        dropTolerancePct: 0,
        unit: " cases",
        decimals: 0,
      })
    );
    if (options.suiteDefinition !== undefined) {
      const defCaseCount = Array.isArray(options.suiteDefinition?.cases)
        ? options.suiteDefinition.cases.length
        : null;
      checks.push(
        checkMinBound({
          suite: suiteId,
          metric: "suiteFile.caseCount",
          category: "structure",
          actual: defCaseCount,
          baseline: spec.expectedCases,
          dropTolerancePct: 0,
          unit: " cases",
          decimals: 0,
        })
      );
    }
  }

  if (spec.schemaAudit) {
    if (isFiniteNumber(spec.schemaAudit.minToolCount)) {
      checks.push(
        checkMinBound({
          suite: suiteId,
          metric: "schemaAudit.toolCount",
          category: "structure",
          actual: metrics.schemaAudit?.toolCount,
          baseline: spec.schemaAudit.minToolCount,
          dropTolerancePct: 0,
          unit: " tools",
          decimals: 0,
        })
      );
    }
    if (isFiniteNumber(spec.schemaAudit.estimatedTokens)) {
      checks.push(
        checkMaxBound({
          suite: suiteId,
          metric: "schemaAudit.estimatedTokens",
          category: "token-tax",
          actual: metrics.schemaAudit?.estimatedTokens,
          baseline: spec.schemaAudit.estimatedTokens,
          growthTolerancePct: tolerances.tokenTaxGrowthPct,
          unit: " tok",
          requirePositive: true,
        })
      );
    }
    if (isFiniteNumber(spec.schemaAudit.score)) {
      checks.push(
        checkMinBound({
          suite: suiteId,
          metric: "schemaAudit.score",
          category: "pass-rate",
          actual: metrics.schemaAudit?.score,
          baseline: spec.schemaAudit.score,
          dropTolerancePct: tolerances.passRateDropPct,
          unit: "/100",
        })
      );
    }
  }

  if (spec.toolSearch) {
    if (isFiniteNumber(spec.toolSearch.recallAt5)) {
      checks.push(
        checkMinBound({
          suite: suiteId,
          metric: "toolSearch.recallAt5",
          category: "pass-rate",
          actual: metrics.toolSearch?.recallAt5,
          baseline: spec.toolSearch.recallAt5,
          dropTolerancePct: tolerances.passRateDropPct,
          unit: "%",
        })
      );
    }
    if (isFiniteNumber(spec.toolSearch.deferredContextTokens)) {
      checks.push(
        checkMaxBound({
          suite: suiteId,
          metric: "toolSearch.deferredContextTokens",
          category: "token-tax",
          actual: metrics.toolSearch?.deferredContextTokens,
          baseline: spec.toolSearch.deferredContextTokens,
          growthTolerancePct: tolerances.tokenTaxGrowthPct,
          unit: " tok",
          requirePositive: true,
        })
      );
    }
  }

  if (spec.responseTokenTax) {
    for (const field of [
      "avgTokensPerCall",
      "p95Tokens",
      "avgTokensPerRun",
      "combinedContextTokensPerRun",
    ]) {
      if (isFiniteNumber(spec.responseTokenTax[field])) {
        checks.push(
          checkMaxBound({
            suite: suiteId,
            metric: `responseTokenTax.${field}`,
            category: "token-tax",
            actual: metrics.responseTokenTax?.[field],
            baseline: spec.responseTokenTax[field],
            growthTolerancePct: tolerances.tokenTaxGrowthPct,
            unit: " tok",
            requirePositive: true,
          })
        );
      }
    }
  }

  for (const [modelId, modelSpec] of Object.entries(spec.models || {})) {
    const actualModel = metrics.models[modelId];
    if (!actualModel) {
      checks.push(
        makeCheck({
          suite: suiteId,
          metric: `models.${modelId}`,
          category: "structure",
          actual: null,
          baseline: modelId,
          limit: modelId,
          direction: "present",
          unit: "",
          passed: false,
          reason: `${suiteId}: required model "${modelId}" missing from benchmark report`,
        })
      );
      continue;
    }

    for (const rateField of [
      "passRate",
      "passAt1",
      "passPowK",
      "toolAccuracy",
      "argValidity",
      "abstentionRate",
    ]) {
      if (isFiniteNumber(modelSpec[rateField])) {
        checks.push(
          checkMinBound({
            suite: suiteId,
            metric: `models.${modelId}.${rateField}`,
            category: "pass-rate",
            actual: actualModel[rateField],
            baseline: modelSpec[rateField],
            dropTolerancePct: tolerances.passRateDropPct,
            unit: "%",
          })
        );
      }
    }

    for (const latencyField of ["medianLatencyMs", "p95LatencyMs", "avgLatencyMs"]) {
      if (isFiniteNumber(modelSpec[latencyField])) {
        checks.push(
          checkMaxBound({
            suite: suiteId,
            metric: `models.${modelId}.${latencyField}`,
            category: "latency",
            actual: actualModel[latencyField],
            baseline: modelSpec[latencyField],
            growthTolerancePct: tolerances.latencyGrowthPct,
            unit: "ms",
            requirePositive: true,
          })
        );
      }
    }

    if (isFiniteNumber(modelSpec.avgPromptTokens)) {
      checks.push(
        checkMaxBound({
          suite: suiteId,
          metric: `models.${modelId}.avgPromptTokens`,
          category: "token-tax",
          actual: actualModel.avgPromptTokens,
          baseline: modelSpec.avgPromptTokens,
          growthTolerancePct: tolerances.tokenTaxGrowthPct,
          unit: " tok",
          requirePositive: true,
        })
      );
    }

    if (isFiniteNumber(modelSpec.throughputPerSec)) {
      checks.push(
        checkMinBound({
          suite: suiteId,
          metric: `models.${modelId}.throughputPerSec`,
          category: "throughput",
          actual: actualModel.throughputPerSec,
          baseline: modelSpec.throughputPerSec,
          dropTolerancePct: tolerances.latencyGrowthPct,
          unit: " evals/s",
          decimals: 3,
        })
      );
    }

    if (isFiniteNumber(modelSpec.completionTokPerSec)) {
      checks.push(
        checkMinBound({
          suite: suiteId,
          metric: `models.${modelId}.completionTokPerSec`,
          category: "throughput",
          actual: actualModel.completionTokPerSec,
          baseline: modelSpec.completionTokPerSec,
          dropTolerancePct: tolerances.latencyGrowthPct,
          unit: " tok/s",
          decimals: 1,
        })
      );
    }
  }

  for (const [targetId, targetSpec] of Object.entries(spec.harness || {})) {
    const actualHarness = metrics.harness?.[targetId];
    if (!actualHarness) {
      checks.push(
        makeCheck({
          suite: suiteId,
          metric: `harness.${targetId}`,
          category: "structure",
          actual: null,
          baseline: targetId,
          limit: targetId,
          direction: "present",
          unit: "",
          passed: false,
          reason: `${suiteId}: required harness target "${targetId}" missing from latency baseline`,
        })
      );
      continue;
    }

    for (const msField of ["measuredWallMs", "budgetWallMs", "maxLoopbackModelMedianMs"]) {
      if (isFiniteNumber(targetSpec[msField])) {
        checks.push(
          checkMaxBound({
            suite: suiteId,
            metric: `harness.${targetId}.${msField}`,
            category: "latency",
            actual: actualHarness[msField],
            baseline: targetSpec[msField],
            growthTolerancePct: tolerances.latencyGrowthPct,
            unit: "ms",
            requirePositive: true,
          })
        );
      }
    }

    if (isFiniteNumber(targetSpec.minThroughputTrialsPerSec)) {
      checks.push(
        checkMinBound({
          suite: suiteId,
          metric: `harness.${targetId}.minThroughputTrialsPerSec`,
          category: "throughput",
          actual: actualHarness.minThroughputTrialsPerSec,
          baseline: targetSpec.minThroughputTrialsPerSec,
          dropTolerancePct: tolerances.latencyGrowthPct,
          unit: " trials/s",
          decimals: 1,
        })
      );
    }
  }

  return { metrics, checks };
}

export function evaluateBeforeAfterDeltas(suiteId, beforeMetrics, afterMetrics, spec, tolerances) {
  const checks = [];

  if (spec.deltasVsBefore) {
    for (const [modelId, deltaSpec] of Object.entries(spec.deltasVsBefore)) {
      const bm = beforeMetrics.models[modelId];
      const am = afterMetrics.models[modelId];
      if (!bm || !am) continue;

      if (isFiniteNumber(deltaSpec.passRateGainPp)) {
        const actualGain =
          isFiniteNumber(am.passRate) && isFiniteNumber(bm.passRate)
            ? round(am.passRate - bm.passRate, 1)
            : null;
        checks.push(
          checkMinBound({
            suite: suiteId,
            metric: `delta.${modelId}.passRateGainPp`,
            category: "pass-rate",
            actual: actualGain,
            baseline: deltaSpec.passRateGainPp,
            dropTolerancePct: tolerances.passRateDropPct,
            unit: "pp",
          })
        );
      }

      if (isFiniteNumber(deltaSpec.maxP95DeltaMs)) {
        const actualDelta =
          isFiniteNumber(am.p95LatencyMs) && isFiniteNumber(bm.p95LatencyMs)
            ? round(am.p95LatencyMs - bm.p95LatencyMs, 1)
            : null;
        const passed = isFiniteNumber(actualDelta) && actualDelta <= deltaSpec.maxP95DeltaMs;
        checks.push(
          makeCheck({
            suite: suiteId,
            metric: `delta.${modelId}.p95LatencyDeltaMs`,
            category: "latency",
            actual: actualDelta,
            baseline: deltaSpec.maxP95DeltaMs,
            limit: deltaSpec.maxP95DeltaMs,
            direction: "max",
            unit: "ms",
            passed,
            reason: passed
              ? null
              : `${suiteId} delta.${modelId}.p95LatencyDeltaMs: ${actualDelta}ms exceeded ceiling ${deltaSpec.maxP95DeltaMs}ms vs before (${bm.p95LatencyMs}ms -> ${am.p95LatencyMs}ms)`,
          })
        );
      }
    }
  }

  if (spec.reductionsVsBefore) {
    const pairs = [
      ["schemaTokensPct", beforeMetrics.schemaAudit?.estimatedTokens, afterMetrics.schemaAudit?.estimatedTokens],
      ["responseAvgTokensPct", beforeMetrics.responseTokenTax?.avgTokensPerCall, afterMetrics.responseTokenTax?.avgTokensPerCall],
      ["responseP95TokensPct", beforeMetrics.responseTokenTax?.p95Tokens, afterMetrics.responseTokenTax?.p95Tokens],
      ["combinedTokenTaxPct", beforeMetrics.responseTokenTax?.combinedContextTokensPerRun, afterMetrics.responseTokenTax?.combinedContextTokensPerRun],
      ["deferredContextTokensPct", beforeMetrics.toolSearch?.deferredContextTokens, afterMetrics.toolSearch?.deferredContextTokens],
    ];

    for (const [key, beforeVal, afterVal] of pairs) {
      if (!isFiniteNumber(spec.reductionsVsBefore[key])) continue;
      const actualReductionPct =
        isFiniteNumber(beforeVal) && beforeVal > 0 && isFiniteNumber(afterVal)
          ? round(((beforeVal - afterVal) / beforeVal) * 100, 1)
          : null;
      checks.push(
        checkMinBound({
          suite: suiteId,
          metric: `reduction.${key}`,
          category: "token-tax",
          actual: actualReductionPct,
          baseline: spec.reductionsVsBefore[key],
          dropTolerancePct: tolerances.tokenTaxGrowthPct,
          unit: "%",
        })
      );
    }
  }

  return checks;
}

export async function evaluateBenchmarkGate({
  thresholdsPath = DEFAULT_THRESHOLDS_PATH,
  repoRoot = REPO_ROOT,
  suiteIds = null,
  overrides = {},
  tolerancesOverride = {},
  reportsOverride = null,
} = {}) {
  const thresholds = JSON.parse(await fs.readFile(thresholdsPath, "utf8"));
  const tolerances = {
    passRateDropPct: tolerancesOverride.passRateDropPct ?? thresholds.tolerances.passRateDropPct,
    latencyGrowthPct: tolerancesOverride.latencyGrowthPct ?? thresholds.tolerances.latencyGrowthPct,
    tokenTaxGrowthPct: tolerancesOverride.tokenTaxGrowthPct ?? thresholds.tolerances.tokenTaxGrowthPct,
  };

  const availableSuites = Object.keys(thresholds.suites || {});
  const isDefaultThresholds = path.resolve(thresholdsPath) === path.resolve(DEFAULT_THRESHOLDS_PATH);
  if (isDefaultThresholds) {
    const missingDefaults = DEFAULT_SUITES.filter((id) => !thresholds.suites?.[id]);
    if (missingDefaults.length > 0) {
      throw new Error(
        `Default regression thresholds missing required suite(s): ${missingDefaults.join(", ")}`
      );
    }
  }
  const defaultOrder = isDefaultThresholds
    ? [...DEFAULT_SUITES, ...availableSuites.filter((id) => !DEFAULT_SUITES.includes(id))]
    : availableSuites;
  const selectedSuites = suiteIds && suiteIds.length > 0 ? suiteIds : defaultOrder;

  for (const id of selectedSuites) {
    if (!thresholds.suites[id]) {
      throw new Error(`Unknown benchmark suite "${id}". Available: ${availableSuites.join(", ")}`);
    }
  }

  // Ensure any beforeSuite required for delta/reduction checks is also loaded
  const loadIds = new Set(selectedSuites);
  for (const id of selectedSuites) {
    const beforeId = thresholds.suites[id].beforeSuite;
    if (beforeId && thresholds.suites[beforeId]) {
      loadIds.add(beforeId);
    }
  }

  const loadedReports = {};
  const loadedFiles = {};
  for (const id of loadIds) {
    if (reportsOverride && reportsOverride[id]) {
      loadedReports[id] = reportsOverride[id];
      loadedFiles[id] = "<in-memory>";
      continue;
    }
    const targetPath = overrides[id]
      ? path.resolve(overrides[id])
      : path.resolve(repoRoot, thresholds.suites[id].file);
    loadedFiles[id] = targetPath;
    loadedReports[id] = JSON.parse(await fs.readFile(targetPath, "utf8"));
  }

  const loadedSuiteDefs = {};
  for (const id of selectedSuites) {
    const spec = thresholds.suites[id];
    if (spec.suiteFile) {
      const suitePath = path.resolve(repoRoot, spec.suiteFile);
      loadedSuiteDefs[id] = JSON.parse(await fs.readFile(suitePath, "utf8"));
    }
  }

  const extractedBySuite = {};
  for (const id of loadIds) {
    extractedBySuite[id] = extractSuiteMetrics(loadedReports[id]);
  }

  const allChecks = [];
  const suiteSummaries = [];

  for (const id of selectedSuites) {
    const spec = thresholds.suites[id];
    const evalOpts = spec.suiteFile ? { suiteDefinition: loadedSuiteDefs[id] } : {};
    const { checks } = evaluateSuiteAgainstBaseline(id, loadedReports[id], spec, tolerances, evalOpts);
    const deltaChecks = spec.beforeSuite
      ? evaluateBeforeAfterDeltas(
          id,
          extractedBySuite[spec.beforeSuite],
          extractedBySuite[id],
          spec,
          tolerances
        )
      : [];
    const combined = [...checks, ...deltaChecks];
    allChecks.push(...combined);
    const failures = combined.filter((c) => !c.passed);
    suiteSummaries.push({
      id,
      label: spec.label,
      recordedDate: spec.recordedDate || thresholds.recordedDate,
      file: loadedFiles[id],
      totalChecks: combined.length,
      passedChecks: combined.length - failures.length,
      failedChecks: failures.length,
      ok: failures.length === 0,
    });
  }

  const failures = allChecks.filter((c) => !c.passed);
  return {
    schemaVersion: "mcpbench-gate-result/v1",
    ok: failures.length === 0,
    recordedDate: thresholds.recordedDate,
    tolerances,
    totalChecks: allChecks.length,
    passedChecks: allChecks.length - failures.length,
    failedChecks: failures.length,
    suites: suiteSummaries,
    failures: failures.map((f) => ({
      suite: f.suite,
      metric: f.metric,
      category: f.category,
      actual: f.actual,
      baseline: f.baseline,
      limit: f.limit,
      reason: f.reason,
    })),
    checks: allChecks,
  };
}

export function formatGateReport(result) {
  const status = result.ok ? "PASS" : "FAIL";
  const tol = result.tolerances;
  const lines = [
    `mcpbench benchmark regression gate ${status} (${result.passedChecks}/${result.totalChecks} checks, baseline ${result.recordedDate})`,
    `  Tolerances : pass-rate <= -${tol.passRateDropPct}% | latency <= +${tol.latencyGrowthPct}% | token-tax <= +${tol.tokenTaxGrowthPct}%`,
  ];
  for (const s of result.suites) {
    const badge = s.ok ? "PASS" : "FAIL";
    lines.push(`  [${badge}] ${s.id} (${s.passedChecks}/${s.totalChecks}) — ${s.label}`);
  }
  if (result.failures.length > 0) {
    lines.push("  Regressions:");
    for (const f of result.failures) {
      lines.push(`    - ${f.reason}`);
    }
  }
  return lines.join("\n");
}

export function parseGateArgs(argv, env = process.env) {
  const opts = {
    thresholdsPath: DEFAULT_THRESHOLDS_PATH,
    suiteIds: [],
    overrides: {},
    candidate: null,
    json: false,
    help: false,
    tolerancesOverride: {},
  };

  const envPass = parseOptionalNumber(
    env.MCPBENCH_GATE_MAX_PASS_DROP_PCT,
    "MCPBENCH_GATE_MAX_PASS_DROP_PCT"
  );
  const envLat = parseOptionalNumber(
    env.MCPBENCH_GATE_MAX_LATENCY_GROWTH_PCT,
    "MCPBENCH_GATE_MAX_LATENCY_GROWTH_PCT"
  );
  const envTok = parseOptionalNumber(
    env.MCPBENCH_GATE_MAX_TOKEN_GROWTH_PCT,
    "MCPBENCH_GATE_MAX_TOKEN_GROWTH_PCT"
  );
  if (envPass !== null) opts.tolerancesOverride.passRateDropPct = envPass;
  if (envLat !== null) opts.tolerancesOverride.latencyGrowthPct = envLat;
  if (envTok !== null) opts.tolerancesOverride.tokenTaxGrowthPct = envTok;

  const takeValue = (flag, i) => {
    const val = argv[i + 1];
    if (val === undefined || val.startsWith("-")) {
      throw new Error(`Missing value for ${flag}`);
    }
    return val;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--thresholds") {
      opts.thresholdsPath = path.resolve(takeValue(arg, i));
      i++;
    } else if (arg === "--suite") {
      const raw = takeValue(arg, i);
      i++;
      const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
      if (parts.length === 0) {
        throw new Error("Missing value for --suite");
      }
      for (const part of parts) {
        if (!opts.suiteIds.includes(part)) {
          opts.suiteIds.push(part);
        }
      }
    } else if (arg === "--candidate") {
      opts.candidate = takeValue(arg, i);
      i++;
    } else if (arg.startsWith("--") && DEFAULT_SUITES.includes(arg.slice(2))) {
      opts.overrides[arg.slice(2)] = takeValue(arg, i);
      i++;
    } else if (arg === "--max-pass-drop-pct") {
      opts.tolerancesOverride.passRateDropPct = parseOptionalNumber(takeValue(arg, i), arg);
      i++;
    } else if (arg === "--max-latency-growth-pct") {
      opts.tolerancesOverride.latencyGrowthPct = parseOptionalNumber(takeValue(arg, i), arg);
      i++;
    } else if (arg === "--max-token-growth-pct") {
      opts.tolerancesOverride.tokenTaxGrowthPct = parseOptionalNumber(takeValue(arg, i), arg);
      i++;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (opts.thresholdsPath === DEFAULT_THRESHOLDS_PATH) {
    for (const id of opts.suiteIds) {
      if (!DEFAULT_SUITES.includes(id)) {
        throw new Error(`Unknown benchmark suite "${id}". Available: ${DEFAULT_SUITES.join(", ")}`);
      }
    }
  }

  if (opts.candidate) {
    if (opts.suiteIds.length > 1) {
      throw new Error("--candidate can only be combined with a single --suite");
    }
    const targetSuite = opts.suiteIds[0] || "core-after";
    if (opts.suiteIds.length === 0) opts.suiteIds.push(targetSuite);
    opts.overrides[targetSuite] = opts.candidate;
  }

  return opts;
}

const HELP_TEXT = [
  "Usage: node scripts/bench-gate.mjs [options]",
  "",
  "Offline regression threshold gate comparing recorded or fresh benchmark runs",
  "against the 2026-11-23/28 baselines in benchmarks/regression-thresholds.json.",
  "",
  "Options:",
  `  --suite <id[,id...]>         Limit gate to suite(s): ${DEFAULT_SUITES.join(", ")}`,
  "  --candidate <file>           Evaluate a fresh candidate JSON against the selected --suite (default: core-after)",
  "  --core-before <file>         Override core-before JSON path",
  "  --core-after <file>          Override core-after JSON path",
  "  --case-study-before <file>   Override case-study-before JSON path",
  "  --case-study-after <file>    Override case-study-after JSON path",
  "  --bloat <file>               Override bloat stress JSON path",
  "  --latency-baseline <file>    Override latency-baseline JSON path",
  "  --thresholds <file>          Custom regression-thresholds JSON path",
  "  --max-pass-drop-pct <n>      Max allowed pass-rate/accuracy/recall drop % (default: 5)",
  "  --max-latency-growth-pct <n> Max allowed latency growth / throughput drop % (default: 5)",
  "  --max-token-growth-pct <n>   Max allowed schema/response/combined token-tax growth % (default: 10)",
  "  --json                       Print structured JSON result",
  "  -h, --help                   Show this help message",
].join("\n");

async function main() {
  const opts = parseGateArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(HELP_TEXT);
    return;
  }

  const result = await evaluateBenchmarkGate({
    thresholdsPath: opts.thresholdsPath,
    suiteIds: opts.suiteIds.length > 0 ? opts.suiteIds : null,
    overrides: opts.overrides,
    tolerancesOverride: opts.tolerancesOverride,
  });

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(formatGateReport(result));
  }

  if (!result.ok) {
    process.exitCode = 1;
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  main().catch((err) => {
    console.error(`mcpbench bench:gate ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}
