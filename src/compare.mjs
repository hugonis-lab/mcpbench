import { evaluateToolSearch } from "./tool-search.mjs";
import {
  inferModelTier,
  computeCostPer10kRunsUsd,
  DEFAULT_REFERENCE_INPUT_PRICE_PER_1M,
} from "./providers.mjs";

function round(val, decimals = 1) {
  if (val === null || val === undefined || Number.isNaN(val)) return 0;
  return Number(Number(val).toFixed(decimals));
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJsonForScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function resolveToolSearch(report) {
  if (report?.toolSearch && typeof report.toolSearch.recallAt5 === "number") {
    return report.toolSearch;
  }
  if (Array.isArray(report?.tools) && report.tools.length > 0) {
    return evaluateToolSearch(report.tools, null, {
      topK: 5,
      mode: "hybrid",
      cases: report.cases || null,
    });
  }
  return {
    mode: "hybrid",
    topK: 5,
    recallAt3: 0,
    recallAt5: 0,
    mrr: 0,
    eagerContextTokens: report?.schemaAudit?.estimatedTokens ?? 0,
    deferredContextTokens: report?.schemaAudit?.estimatedTokens ?? 0,
    contextTokensSaved: 0,
    contextReductionPct: 0,
    missedIntents: [],
    perIntent: [],
  };
}

function resolveResponseTokensPerRun(report) {
  if (report?.responseTokenTax && typeof report.responseTokenTax.avgTokensPerRun === "number") {
    return report.responseTokenTax.avgTokensPerRun;
  }
  const vals = (report?.results || [])
    .map((r) => r.responseTokens)
    .filter((v) => typeof v === "number" && v >= 0);
  if (vals.length === 0) return 0;
  return round(vals.reduce((s, v) => s + v, 0) / vals.length, 1);
}

function resolveMultiStepPassPowK(report) {
  if (typeof report?.summary?.multiStepPassPowK === "number") {
    return {
      value: report.summary.multiStepPassPowK,
      isMultiStep: true,
    };
  }
  const msResults = (report?.results || []).filter((r) => r.isMultiStep);
  if (msResults.length > 0) {
    const avg = msResults.reduce((s, r) => s + (r.passPowK ?? (r.passed ? 100 : 0)), 0) / msResults.length;
    return { value: round(avg, 1), isMultiStep: true };
  }
  if (typeof report?.summary?.overallPassPowK === "number") {
    return { value: report.summary.overallPassPowK, isMultiStep: false };
  }
  return { value: report?.summary?.overallPassRate ?? 0, isMultiStep: false };
}

function resolvePassAt1(report) {
  if (typeof report?.summary?.overallPassAt1 === "number") return report.summary.overallPassAt1;
  return report?.summary?.overallPassRate ?? 0;
}

function resolveTierAccuracy(report, targetTier) {
  const pre = report?.summary?.byModelTier?.[targetTier];
  if (pre && typeof pre.avgPassRate === "number") {
    return {
      passRate: pre.avgPassRate,
      toolAccuracy: pre.avgToolAccuracy,
      passPowK: pre.avgPassPowK,
      effectiveRefCostPerSuccessUsd: pre.avgEffectiveRefCostPerSuccessUsd,
      modelNames: (report.models || [])
        .filter((m) => (m.tier || inferModelTier(m)) === targetTier)
        .map((m) => m.name),
      explicit: true,
    };
  }
  const models = (report?.models || []).map((m) => ({ ...m, _tier: m.tier || inferModelTier(m) }));
  const matching = models.filter((m) => m._tier === targetTier);
  if (matching.length > 0) {
    const avgPass = round(matching.reduce((s, m) => s + (m.passRate ?? 0), 0) / matching.length, 1);
    const avgTool = round(matching.reduce((s, m) => s + (m.toolAccuracy ?? 0), 0) / matching.length, 1);
    const avgPowK = round(matching.reduce((s, m) => s + (m.passPowK ?? m.passRate ?? 0), 0) / matching.length, 1);
    return {
      passRate: avgPass,
      toolAccuracy: avgTool,
      passPowK: avgPowK,
      effectiveRefCostPerSuccessUsd: null,
      modelNames: matching.map((m) => m.name),
      explicit: true,
    };
  }
  // Fallback when suite has no explicitly small/heavy split: pick fastest model as small proxy
  if (models.length > 0) {
    const sorted = [...models].sort((a, b) => (a.medianLatencyMs || 0) - (b.medianLatencyMs || 0));
    const picked = targetTier === "small" ? sorted[0] : sorted[sorted.length - 1];
    return {
      passRate: picked.passRate ?? 0,
      toolAccuracy: picked.toolAccuracy ?? 0,
      passPowK: picked.passPowK ?? picked.passRate ?? 0,
      effectiveRefCostPerSuccessUsd: picked.effectiveRefCostPerSuccessUsd ?? null,
      modelNames: [picked.name],
      explicit: false,
    };
  }
  return {
    passRate: 0,
    toolAccuracy: 0,
    passPowK: 0,
    effectiveRefCostPerSuccessUsd: null,
    modelNames: [],
    explicit: false,
  };
}

function buildSchemaDiff(before, after) {
  const bAudit = before?.schemaAudit || {};
  const aAudit = after?.schemaAudit || {};

  const bTools = new Map((bAudit.perTool || []).map((t) => [t.name, t]));
  const aTools = new Map((aAudit.perTool || []).map((t) => [t.name, t]));
  const allNames = [...new Set([...bTools.keys(), ...aTools.keys()])];

  const trimmedTools = [];
  const bloatedTools = [];
  const removedTools = [];
  const addedTools = [];
  const unchangedTools = [];

  for (const name of allNames) {
    const bt = bTools.get(name) || null;
    const at = aTools.get(name) || null;
    if (bt && !at) {
      removedTools.push({
        name,
        change: "removed",
        beforeTokens: bt.estimatedTokens || 0,
        afterTokens: 0,
        tokenDelta: -(bt.estimatedTokens || 0),
        pctSaved: 100,
        beforeParams: bt.paramCount || 0,
        afterParams: 0,
        smellsResolved: bt.smells || [],
      });
    } else if (!bt && at) {
      addedTools.push({
        name,
        change: "added",
        beforeTokens: 0,
        afterTokens: at.estimatedTokens || 0,
        tokenDelta: at.estimatedTokens || 0,
        pctSaved: 0,
        beforeParams: 0,
        afterParams: at.paramCount || 0,
        smellsResolved: [],
      });
    } else {
      const bTok = bt.estimatedTokens || 0;
      const aTok = at.estimatedTokens || 0;
      const delta = aTok - bTok;
      const bSmells = new Set(bt.smells || []);
      const aSmells = new Set(at.smells || []);
      const smellsResolved = [...bSmells].filter((s) => !aSmells.has(s));
      const row = {
        name,
        change: delta < 0 ? "trimmed" : delta > 0 ? "bloated" : "unchanged",
        beforeTokens: bTok,
        afterTokens: aTok,
        tokenDelta: delta,
        pctSaved: bTok > 0 ? round(((bTok - aTok) / bTok) * 100, 1) : 0,
        beforeParams: bt.paramCount || 0,
        afterParams: at.paramCount || 0,
        smellsResolved,
      };
      if (delta < 0) trimmedTools.push(row);
      else if (delta > 0) bloatedTools.push(row);
      else unchangedTools.push(row);
    }
  }

  trimmedTools.sort((a, b) => a.tokenDelta - b.tokenDelta);
  removedTools.sort((a, b) => a.tokenDelta - b.tokenDelta);
  bloatedTools.sort((a, b) => b.tokenDelta - a.tokenDelta);

  const topTrimmedTools = [...trimmedTools, ...removedTools]
    .sort((a, b) => a.tokenDelta - b.tokenDelta)
    .slice(0, 10);

  const beforeTokens = bAudit.estimatedTokens ?? 0;
  const afterTokens = aAudit.estimatedTokens ?? 0;
  const tokenDelta = afterTokens - beforeTokens;
  const tokenDeltaPct = beforeTokens > 0 ? round((tokenDelta / beforeTokens) * 100, 1) : 0;

  return {
    beforeToolCount: bAudit.toolCount ?? bTools.size,
    afterToolCount: aAudit.toolCount ?? aTools.size,
    beforeTokens,
    afterTokens,
    tokenDelta,
    tokenDeltaPct,
    beforeGrade: bAudit.grade || "?",
    afterGrade: aAudit.grade || "?",
    beforeScore: bAudit.score ?? 0,
    afterScore: aAudit.score ?? 0,
    trimmedCount: trimmedTools.length,
    removedCount: removedTools.length,
    addedCount: addedTools.length,
    bloatedCount: bloatedTools.length,
    topTrimmedTools,
    trimmedTools,
    removedTools,
    addedTools,
    bloatedTools,
  };
}

function buildCaseRecordSummary(r) {
  if (!r) return null;
  const trajectory =
    Array.isArray(r.trajectory) && r.trajectory.length > 0
      ? r.trajectory
      : [
          {
            turn: 1,
            toolCalls: r.toolCalls || [],
            executions: r.toolExecutions || [],
            assistantText: r.assistantText || "",
            latencyMs: r.latencyMs || 0,
            usage: r.usage || { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
            responseTokens: r.responseTokens || 0,
            finishReason: r.finishReason || null,
            error: r.error || null,
          },
        ];

  return {
    passed: Boolean(r.passed),
    status: r.status || (r.passed ? "pass" : "wrong-tool"),
    passAt1: r.passAt1 ?? (r.passed ? 100 : 0),
    passPowK: r.passPowK ?? (r.passed ? 100 : 0),
    trialsCount: r.trialsCount ?? 1,
    trialsPassed: r.trialsPassed ?? (r.passed ? 1 : 0),
    stepsMatched: r.stepsMatched ?? (r.passed ? 1 : 0),
    stepsTotal: r.stepsTotal ?? (r.isMultiStep ? (r.stepResults?.length || 0) : 1),
    stepResults: r.stepResults || [],
    latencyMs: r.latencyMs || 0,
    responseTokens: r.responseTokens || 0,
    usage: r.usage || { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    estimatedCostUsd: r.estimatedCostUsd || 0,
    failures: r.failures || [],
    toolCalls: r.toolCalls || [],
    trajectory,
    assistantText: r.assistantText || "",
  };
}

/**
 * Compute comprehensive executive Before vs After comparison between two mcpbench JSON runs.
 */
export function compareRuns(
  before,
  after,
  {
    referenceInputPricePer1M = null,
    maxTokenGrowth = 250,
    minPassDelta = 0,
    maxLatencyGrowthPct = null,
    maxLatencyGrowthMs = null,
  } = {}
) {
  const refRate = Number(
    referenceInputPricePer1M ??
      after?.responseTokenTax?.referenceInputPricePer1M ??
      before?.responseTokenTax?.referenceInputPricePer1M ??
      DEFAULT_REFERENCE_INPUT_PRICE_PER_1M
  );

  // 1. Schema + Response Token Tax
  const beforeSchemaTok = before?.schemaAudit?.estimatedTokens ?? 0;
  const afterSchemaTok = after?.schemaAudit?.estimatedTokens ?? 0;
  const beforeRespTok = resolveResponseTokensPerRun(before);
  const afterRespTok = resolveResponseTokensPerRun(after);
  const beforeCombinedTok = round(beforeSchemaTok + beforeRespTok, 1);
  const afterCombinedTok = round(afterSchemaTok + afterRespTok, 1);
  const combinedTokDelta = round(afterCombinedTok - beforeCombinedTok, 1);
  const combinedTokDeltaPct =
    beforeCombinedTok > 0 ? round((combinedTokDelta / beforeCombinedTok) * 100, 1) : 0;

  // 2. Deferred Tool Search Discoverability
  const beforeSearch = resolveToolSearch(before);
  const afterSearch = resolveToolSearch(after);
  const recallAt5Delta = round((afterSearch.recallAt5 ?? 0) - (beforeSearch.recallAt5 ?? 0), 1);
  const recallAt3Delta = round((afterSearch.recallAt3 ?? 0) - (beforeSearch.recallAt3 ?? 0), 1);
  const mrrDelta = round((afterSearch.mrr ?? 0) - (beforeSearch.mrr ?? 0), 3);

  // Newly discoverable intents (missed -> hit in top-5)
  const beforeIntentMap = new Map((beforeSearch.perIntent || []).map((i) => [i.id, i]));
  const newlyDiscoverableIntents = [];
  for (const ai of afterSearch.perIntent || []) {
    const bi = beforeIntentMap.get(ai.id);
    if (bi && !bi.hitAt5 && ai.hitAt5) {
      newlyDiscoverableIntents.push({
        id: ai.id,
        query: ai.query,
        expectedTools: ai.expectedTools,
        beforeRank: bi.rankOfFirstExpected,
        afterRank: ai.rankOfFirstExpected,
      });
    }
  }

  // 3. Multi-Step Pass^k & Pass@1
  const beforePowKInfo = resolveMultiStepPassPowK(before);
  const afterPowKInfo = resolveMultiStepPassPowK(after);
  const passPowKDelta = round(afterPowKInfo.value - beforePowKInfo.value, 1);
  const beforePassAt1 = resolvePassAt1(before);
  const afterPassAt1 = resolvePassAt1(after);
  const passAt1Delta = round(afterPassAt1 - beforePassAt1, 1);

  // 4. Small-Model Accuracy vs Heavy-Model Accuracy
  const beforeSmall = resolveTierAccuracy(before, "small");
  const afterSmall = resolveTierAccuracy(after, "small");
  const beforeHeavy = resolveTierAccuracy(before, "heavy");
  const afterHeavy = resolveTierAccuracy(after, "heavy");
  const smallAccDelta = round(afterSmall.passRate - beforeSmall.passRate, 1);
  const heavyAccDelta = round(afterHeavy.passRate - beforeHeavy.passRate, 1);

  // 5. Est. $/10k runs saved (Schema + Response Token Tax)
  const beforeCostPer10k = computeCostPer10kRunsUsd(beforeCombinedTok, refRate);
  const afterCostPer10k = computeCostPer10kRunsUsd(afterCombinedTok, refRate);
  const costSavedPer10kUsd = round(beforeCostPer10k - afterCostPer10k, 2);

  // Per-model breakdown
  const beforeModelsMap = new Map((before?.models || []).map((m) => [m.id, m]));
  const afterModelsMap = new Map((after?.models || []).map((m) => [m.id, m]));
  const sharedModelIds = [...afterModelsMap.keys()].filter((id) => beforeModelsMap.has(id));
  const singleModelSwap =
    sharedModelIds.length === 0 && (before?.models || []).length === 1 && (after?.models || []).length === 1;

  const modelDiffs = [];
  const pairModel = (bm, am, label) => {
    const tier = am.tier || bm.tier || inferModelTier(am);
    const bPass = bm.passAt1 ?? bm.passRate ?? 0;
    const aPass = am.passAt1 ?? am.passRate ?? 0;
    const bPow = bm.passPowK ?? bm.passRate ?? 0;
    const aPow = am.passPowK ?? am.passRate ?? 0;
    const bResp = bm.responsePayload?.avgTokensPerRun ?? 0;
    const aResp = am.responsePayload?.avgTokensPerRun ?? 0;
    const beforeLatencyMs = bm.medianLatencyMs ?? 0;
    const afterLatencyMs = am.medianLatencyMs ?? 0;
    const latencyDeltaMs = afterLatencyMs - beforeLatencyMs;
    const latencyDeltaPct = beforeLatencyMs > 0 ? round((latencyDeltaMs / beforeLatencyMs) * 100, 1) : 0;
    modelDiffs.push({
      id: am.id,
      label,
      tier,
      beforePassAt1: bPass,
      afterPassAt1: aPass,
      passAt1Delta: round(aPass - bPass, 1),
      beforePassPowK: bPow,
      afterPassPowK: aPow,
      passPowKDelta: round(aPow - bPow, 1),
      beforeToolAccuracy: bm.toolAccuracy ?? 0,
      afterToolAccuracy: am.toolAccuracy ?? 0,
      toolAccuracyDelta: round((am.toolAccuracy ?? 0) - (bm.toolAccuracy ?? 0), 1),
      beforeLatencyMs,
      afterLatencyMs,
      latencyDeltaMs,
      latencyDeltaPct,
      beforeResponseTokens: bResp,
      afterResponseTokens: aResp,
      responseTokensDelta: round(aResp - bResp, 1),
      beforeEffectiveCostPerSuccessUsd: bm.effectiveRefCostPerSuccessUsd ?? bm.effectiveCostPerSuccessUsd ?? null,
      afterEffectiveCostPerSuccessUsd: am.effectiveRefCostPerSuccessUsd ?? am.effectiveCostPerSuccessUsd ?? null,
    });
  };

  if (sharedModelIds.length > 0) {
    for (const id of sharedModelIds) {
      const bm = beforeModelsMap.get(id);
      const am = afterModelsMap.get(id);
      pairModel(bm, am, am.name || id);
    }
  } else if (singleModelSwap) {
    pairModel(before.models[0], after.models[0], `${before.models[0].name} → ${after.models[0].name}`);
  } else {
    for (const am of after?.models || []) {
      modelDiffs.push({
        id: am.id,
        label: am.name || am.id,
        tier: am.tier || inferModelTier(am),
        beforePassAt1: 0,
        afterPassAt1: am.passAt1 ?? am.passRate ?? 0,
        passAt1Delta: am.passAt1 ?? am.passRate ?? 0,
        beforePassPowK: 0,
        afterPassPowK: am.passPowK ?? am.passRate ?? 0,
        passPowKDelta: am.passPowK ?? am.passRate ?? 0,
        beforeToolAccuracy: 0,
        afterToolAccuracy: am.toolAccuracy ?? 0,
        toolAccuracyDelta: am.toolAccuracy ?? 0,
        beforeLatencyMs: 0,
        afterLatencyMs: am.medianLatencyMs ?? 0,
        latencyDeltaMs: am.medianLatencyMs ?? 0,
        latencyDeltaPct: 0,
        beforeResponseTokens: 0,
        afterResponseTokens: am.responsePayload?.avgTokensPerRun ?? 0,
        responseTokensDelta: am.responsePayload?.avgTokensPerRun ?? 0,
        beforeEffectiveCostPerSuccessUsd: null,
        afterEffectiveCostPerSuccessUsd: am.effectiveRefCostPerSuccessUsd ?? am.effectiveCostPerSuccessUsd ?? null,
      });
    }
  }

  // Case-by-case Before vs After pairs for trajectory & failure-to-pass replay inspector
  const keyFn = (r) => (singleModelSwap ? r.caseId : `${r.modelId}::${r.caseId}`);
  const beforeCasesById = new Map((before?.cases || []).map((c) => [c.id, c]));
  const afterCasesById = new Map((after?.cases || []).map((c) => [c.id, c]));
  const beforeResultsMap = new Map((before?.results || []).map((r) => [keyFn(r), r]));

  const casePairs = [];
  let fixedCount = 0;
  let regressedCount = 0;
  let improvedConsistencyCount = 0;

  for (const ar of after?.results || []) {
    const br = beforeResultsMap.get(keyFn(ar)) || null;
    const caseMeta = afterCasesById.get(ar.caseId) || beforeCasesById.get(ar.caseId) || {};

    let transition = "unchanged-pass";
    if (br) {
      if (!br.passed && ar.passed) {
        transition = "fixed";
        fixedCount++;
      } else if (br.passed && !ar.passed) {
        transition = "regressed";
        regressedCount++;
      } else if (!ar.passed && !br.passed) {
        if ((ar.passPowK ?? 0) > (br.passPowK ?? 0) || (ar.stepsMatched ?? 0) > (br.stepsMatched ?? 0)) {
          transition = "improved";
          improvedConsistencyCount++;
        } else {
          transition = "unchanged-fail";
        }
      } else if (
        (ar.passPowK ?? 100) > (br.passPowK ?? 100) ||
        (br.responseTokens > 0 && ar.responseTokens < br.responseTokens * 0.85)
      ) {
        transition = "improved";
        improvedConsistencyCount++;
      }
    } else {
      transition = ar.passed ? "unchanged-pass" : "unchanged-fail";
    }

    casePairs.push({
      pairId: `${ar.modelId}::${ar.caseId}`,
      caseId: ar.caseId,
      caseName: ar.caseName || caseMeta.name || ar.caseId,
      category: ar.category || caseMeta.category || "normal",
      isMultiStep: Boolean(ar.isMultiStep || br?.isMultiStep || caseMeta.isMultiStep || Array.isArray(caseMeta.steps)),
      modelId: ar.modelId,
      modelName: ar.modelName || ar.modelId,
      modelTier: ar.modelTier || inferModelTier({ id: ar.modelId, name: ar.modelName }),
      prompt: caseMeta.prompt || "",
      expectedSteps: Array.isArray(caseMeta.steps) ? caseMeta.steps : null,
      expectTool: caseMeta.expectTool || null,
      expectNoTool: Boolean(caseMeta.expectNoTool),
      transition,
      before: buildCaseRecordSummary(br),
      after: buildCaseRecordSummary(ar),
    });
  }

  // Sort fixed (Failure → Pass) first, then regressed, then improved, then failing, then passing
  const transitionRank = {
    fixed: 0,
    regressed: 1,
    improved: 2,
    "unchanged-fail": 3,
    "unchanged-pass": 4,
  };
  casePairs.sort((a, b) => {
    const rDiff = (transitionRank[a.transition] ?? 9) - (transitionRank[b.transition] ?? 9);
    if (rDiff !== 0) return rDiff;
    if (a.isMultiStep !== b.isMultiStep) return a.isMultiStep ? -1 : 1;
    return a.caseId.localeCompare(b.caseId);
  });

  const schemaDiff = buildSchemaDiff(before, after);

  // Regression gate reasons
  const reasons = [];
  if (passAt1Delta < minPassDelta) {
    reasons.push(`Overall Pass@1 dropped by ${Math.abs(passAt1Delta)}pp (${beforePassAt1}% → ${afterPassAt1}%)`);
  }
  if (regressedCount > 0) {
    reasons.push(`${regressedCount} previously passing case(s) regressed to failing`);
  }
  if (typeof maxTokenGrowth === "number" && schemaDiff.tokenDelta > maxTokenGrowth) {
    reasons.push(
      `Schema token tax grew by +${schemaDiff.tokenDelta} tok (${beforeSchemaTok} → ${afterSchemaTok}, max +${maxTokenGrowth})`
    );
  }
  for (const md of modelDiffs) {
    if (
      typeof maxLatencyGrowthPct === "number" &&
      md.beforeLatencyMs > 0 &&
      md.latencyDeltaPct > maxLatencyGrowthPct
    ) {
      reasons.push(
        `Model "${md.label}" median latency regressed by +${md.latencyDeltaPct}% (${md.beforeLatencyMs}ms → ${md.afterLatencyMs}ms, max +${maxLatencyGrowthPct}%)`
      );
    }
    if (typeof maxLatencyGrowthMs === "number" && md.latencyDeltaMs > maxLatencyGrowthMs) {
      reasons.push(
        `Model "${md.label}" median latency grew by +${md.latencyDeltaMs}ms (${md.beforeLatencyMs}ms → ${md.afterLatencyMs}ms, max +${maxLatencyGrowthMs}ms)`
      );
    }
  }

  return {
    schemaVersion: "mcpbench-compare/v2",
    generatedAt: new Date().toISOString(),
    hasRegression: reasons.length > 0,
    reasons,
    beforeMeta: {
      suiteName: before?.suite?.name || "Before",
      serverName: before?.server?.serverInfo?.name || before?.server?.url || before?.server?.command || "Before MCP",
      generatedAt: before?.generatedAt || "",
      schemaVersion: before?.schemaVersion || "mcpbench/v1",
      defaultTrials: before?.suite?.defaultTrials ?? 1,
    },
    afterMeta: {
      suiteName: after?.suite?.name || "After",
      serverName: after?.server?.serverInfo?.name || after?.server?.url || after?.server?.command || "After MCP",
      generatedAt: after?.generatedAt || "",
      schemaVersion: after?.schemaVersion || "mcpbench/v2",
      defaultTrials: after?.suite?.defaultTrials ?? 1,
    },
    referenceInputPricePer1M: refRate,
    kpis: {
      tokenTax: {
        beforeCombinedTokens: beforeCombinedTok,
        afterCombinedTokens: afterCombinedTok,
        deltaTokens: combinedTokDelta,
        deltaPct: combinedTokDeltaPct,
        beforeSchemaTokens: beforeSchemaTok,
        afterSchemaTokens: afterSchemaTok,
        beforeResponseTokens: beforeRespTok,
        afterResponseTokens: afterRespTok,
        improved: combinedTokDelta < 0,
      },
      toolSearchRecallAt5: {
        before: beforeSearch.recallAt5 ?? 0,
        after: afterSearch.recallAt5 ?? 0,
        deltaPp: recallAt5Delta,
        beforeRecallAt3: beforeSearch.recallAt3 ?? 0,
        afterRecallAt3: afterSearch.recallAt3 ?? 0,
        beforeMrr: beforeSearch.mrr ?? 0,
        afterMrr: afterSearch.mrr ?? 0,
        mrrDelta,
        beforeDeferredTokens: beforeSearch.deferredContextTokens ?? 0,
        afterDeferredTokens: afterSearch.deferredContextTokens ?? 0,
        beforeEagerTokens: beforeSearch.eagerContextTokens ?? beforeSchemaTok,
        afterEagerTokens: afterSearch.eagerContextTokens ?? afterSchemaTok,
        improved: recallAt5Delta > 0 || (recallAt5Delta === 0 && mrrDelta > 0),
      },
      multiStepPassPowK: {
        before: beforePowKInfo.value,
        after: afterPowKInfo.value,
        deltaPp: passPowKDelta,
        isMultiStep: afterPowKInfo.isMultiStep || beforePowKInfo.isMultiStep,
        beforePassAt1,
        afterPassAt1,
        passAt1Delta,
        trialsK: Math.max(after?.suite?.defaultTrials ?? 1, ...casePairs.map((c) => c.after?.trialsCount ?? 1)),
        improved: passPowKDelta > 0,
      },
      smallModelAccuracy: {
        before: beforeSmall.passRate,
        after: afterSmall.passRate,
        deltaPp: smallAccDelta,
        heavyBefore: beforeHeavy.passRate,
        heavyAfter: afterHeavy.passRate,
        heavyDeltaPp: heavyAccDelta,
        modelNames: afterSmall.modelNames,
        explicitTier: afterSmall.explicit,
        improved: smallAccDelta > 0,
      },
      costSavedPer10kRuns: {
        beforeUsd: beforeCostPer10k,
        afterUsd: afterCostPer10k,
        savedUsd: costSavedPer10kUsd,
        referenceInputPricePer1M: refRate,
        improved: costSavedPer10kUsd > 0,
      },
    },
    counts: {
      totalPairs: casePairs.length,
      fixed: fixedCount,
      regressed: regressedCount,
      improved: improvedConsistencyCount,
      multiStepPairs: casePairs.filter((c) => c.isMultiStep).length,
    },
    toolSearchDiff: {
      before: {
        mode: beforeSearch.mode,
        recallAt3: beforeSearch.recallAt3,
        recallAt5: beforeSearch.recallAt5,
        mrr: beforeSearch.mrr,
        eagerContextTokens: beforeSearch.eagerContextTokens,
        deferredContextTokens: beforeSearch.deferredContextTokens,
      },
      after: {
        mode: afterSearch.mode,
        recallAt3: afterSearch.recallAt3,
        recallAt5: afterSearch.recallAt5,
        mrr: afterSearch.mrr,
        eagerContextTokens: afterSearch.eagerContextTokens,
        deferredContextTokens: afterSearch.deferredContextTokens,
      },
      recallAt3Delta,
      recallAt5Delta,
      mrrDelta,
      newlyDiscoverableIntents,
    },
    schemaDiff,
    models: modelDiffs,
    cases: casePairs,
  };
}

function fmtSigned(val, suffix = "") {
  const num = Number(val) || 0;
  if (num > 0) return `+${num}${suffix}`;
  if (num < 0) return `${num}${suffix}`;
  return `0${suffix}`;
}

export function formatCompareTerminal(cmp, { color = true } = {}) {
  const c = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : String(s));
  const green = (s) => c("32", s);
  const red = (s) => c("31", s);
  const cyan = (s) => c("36", s);
  const bold = (s) => c("1", s);

  const k = cmp.kpis;
  const lines = [
    "",
    `${cyan(bold("mcpbench compare"))} — ${cmp.beforeMeta.serverName} → ${cmp.afterMeta.serverName}`,
    `  1. Schema+Resp Token Tax : ${k.tokenTax.beforeCombinedTokens} → ${k.tokenTax.afterCombinedTokens} tok (${k.tokenTax.deltaTokens <= 0 ? green(fmtSigned(k.tokenTax.deltaTokens, " tok")) : red(fmtSigned(k.tokenTax.deltaTokens, " tok"))}, ${fmtSigned(k.tokenTax.deltaPct, "%")})`,
    `  2. Deferred Recall@5     : ${k.toolSearchRecallAt5.before}% → ${k.toolSearchRecallAt5.after}% (${k.toolSearchRecallAt5.deltaPp >= 0 ? green(fmtSigned(k.toolSearchRecallAt5.deltaPp, "pp")) : red(fmtSigned(k.toolSearchRecallAt5.deltaPp, "pp"))}, MRR ${k.toolSearchRecallAt5.beforeMrr} → ${k.toolSearchRecallAt5.afterMrr})`,
    `  3. Multi-Step Pass^k     : ${k.multiStepPassPowK.before}% → ${k.multiStepPassPowK.after}% (${k.multiStepPassPowK.deltaPp >= 0 ? green(fmtSigned(k.multiStepPassPowK.deltaPp, "pp")) : red(fmtSigned(k.multiStepPassPowK.deltaPp, "pp"))}, k=${k.multiStepPassPowK.trialsK})`,
    `  4. Small-Model Accuracy  : ${k.smallModelAccuracy.before}% → ${k.smallModelAccuracy.after}% (${k.smallModelAccuracy.deltaPp >= 0 ? green(fmtSigned(k.smallModelAccuracy.deltaPp, "pp")) : red(fmtSigned(k.smallModelAccuracy.deltaPp, "pp"))})`,
    `  5. Est. $/10k Runs Saved : ${k.costSavedPer10kRuns.savedUsd >= 0 ? green("$" + k.costSavedPer10kRuns.savedUsd.toFixed(2) + " saved") : red("+$" + Math.abs(k.costSavedPer10kRuns.savedUsd).toFixed(2) + " cost")} ($${k.costSavedPer10kRuns.beforeUsd.toFixed(2)} → $${k.costSavedPer10kRuns.afterUsd.toFixed(2)} @ $${k.costSavedPer10kRuns.referenceInputPricePer1M}/1M)`,
    "",
    `  Transitions: ${green(cmp.counts.fixed + " failure→pass")}  |  ${cmp.counts.regressed > 0 ? red(cmp.counts.regressed + " regressed") : "0 regressed"}  |  ${cmp.schemaDiff.trimmedCount + cmp.schemaDiff.removedCount} tools trimmed/removed`,
    "",
  ];
  return lines.join("\n");
}

export function formatCompareMarkdown(cmp) {
  const k = cmp.kpis;
  const lines = [
    `## mcpbench Executive Diff — ${cmp.beforeMeta.serverName} → ${cmp.afterMeta.serverName}`,
    "",
    "| KPI | Before | After | Delta |",
    "| :--- | ---: | ---: | ---: |",
    `| **Schema + Response Token Tax** | ${k.tokenTax.beforeCombinedTokens} tok | ${k.tokenTax.afterCombinedTokens} tok | **${fmtSigned(k.tokenTax.deltaTokens, " tok")} (${fmtSigned(k.tokenTax.deltaPct, "%")})** |`,
    `| **Deferred tool_search Recall@5** | ${k.toolSearchRecallAt5.before}% | ${k.toolSearchRecallAt5.after}% | **${fmtSigned(k.toolSearchRecallAt5.deltaPp, "pp")}** |`,
    `| **Multi-Step Pass^k** | ${k.multiStepPassPowK.before}% | ${k.multiStepPassPowK.after}% | **${fmtSigned(k.multiStepPassPowK.deltaPp, "pp")}** |`,
    `| **Small-Model Accuracy** | ${k.smallModelAccuracy.before}% | ${k.smallModelAccuracy.after}% | **${fmtSigned(k.smallModelAccuracy.deltaPp, "pp")}** |`,
    `| **Est. $/10k Runs** | $${k.costSavedPer10kRuns.beforeUsd.toFixed(2)} | $${k.costSavedPer10kRuns.afterUsd.toFixed(2)} | **${k.costSavedPer10kRuns.savedUsd >= 0 ? "$" + k.costSavedPer10kRuns.savedUsd.toFixed(2) + " saved" : "+$" + Math.abs(k.costSavedPer10kRuns.savedUsd).toFixed(2)}** |`,
    "",
  ];

  if (cmp.schemaDiff.topTrimmedTools.length > 0) {
    lines.push("### Top Trimmed Tools", "");
    lines.push("| Tool | Before | After | Saved |");
    lines.push("| :--- | ---: | ---: | ---: |");
    for (const t of cmp.schemaDiff.topTrimmedTools.slice(0, 6)) {
      lines.push(`| \`${t.name}\` | ${t.beforeTokens} tok | ${t.afterTokens} tok | ${t.tokenDelta} tok (-${t.pctSaved}%) |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

/**
 * Generate a zero-CDN, interactive Dark/Light HTML Executive Diff Report from `compareRuns()`.
 * Designed for high APCA contrast (Lc >= 65) in both dark & light themes, 44px+ touch targets,
 * zero horizontal overflow across 390x844 and 1280x800, and low visual clutter.
 */
export function generateCompareHtmlReport(comparison) {
  const title = `${comparison.afterMeta?.suiteName || "MCPBench"} — Executive Before vs After Diff`;
  const beforeLabel = comparison.beforeMeta?.serverName || "Before";
  const afterLabel = comparison.afterMeta?.serverName || "After";
  const embedded = safeJsonForScript(comparison);

  return `<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  :root,
  [data-theme="dark"] {
    color-scheme: dark;
    --bg: #080d18;
    --surface: #0f172a;
    --card: #131f35;
    --card-alt: #0b1324;
    --card-hover: #1a2a47;
    --code-bg: #070d19;
    --border: #253654;
    --border-strong: #374f78;
    --text: #f1f5f9;
    --text-muted: #b8c7dc;
    --accent: #38bdf8;
    --accent-bg: #0c2742;
    --accent-fg: #bae6fd;
    --good-bg: #0a2a24;
    --good-fg: #6ee7b7;
    --good-bd: #156651;
    --bad-bg: #31121f;
    --bad-fg: #fda4af;
    --bad-bd: #7f1d3a;
    --warn-bg: #2c2009;
    --warn-fg: #fcd34d;
    --warn-bd: #785212;
    --info-bg: #0c243a;
    --info-fg: #7dd3fc;
    --info-bd: #1b4f78;
    --bar-before: #475d82;
    --bar-after: #34d399;
    --bar-track: #09101f;
    --shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
    --mono: ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, "Liberation Mono", monospace;
    --sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    --radius-lg: 14px;
    --radius-md: 10px;
    --radius-sm: 8px;
  }

  [data-theme="light"] {
    color-scheme: light;
    --bg: #f4f7fb;
    --surface: #ffffff;
    --card: #ffffff;
    --card-alt: #f1f5f9;
    --card-hover: #e2e8f0;
    --code-bg: #f8fafc;
    --border: #cbd5e1;
    --border-strong: #94a3b8;
    --text: #0f172a;
    --text-muted: #475569;
    --accent: #0284c7;
    --accent-bg: #e0f2fe;
    --accent-fg: #075985;
    --good-bg: #d1fae5;
    --good-fg: #065f46;
    --good-bd: #34d399;
    --bad-bg: #ffe4e6;
    --bad-fg: #9f1239;
    --bad-bd: #fb7185;
    --warn-bg: #fef3c7;
    --warn-fg: #92400e;
    --warn-bd: #f59e0b;
    --info-bg: #e0f2fe;
    --info-fg: #075985;
    --info-bd: #38bdf8;
    --bar-before: #94a3b8;
    --bar-after: #059669;
    --bar-track: #e2e8f0;
    --shadow: 0 6px 20px rgba(15, 23, 42, 0.08);
  }

  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    max-width: 100%;
    overflow-x: hidden;
    background: var(--bg);
    color: var(--text);
    font-family: var(--sans);
    font-size: 14px;
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
  }

  .wrap {
    max-width: 1280px;
    margin: 0 auto;
    padding: 24px 20px 56px;
  }

  /* Header */
  .header {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: flex-start;
    gap: 16px;
    padding-bottom: 20px;
    border-bottom: 1px solid var(--border);
    margin-bottom: 24px;
  }

  .header-left { min-width: 0; flex: 1 1 320px; }

  .brand-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-bottom: 12px;
  }

  .pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-family: var(--mono);
    font-size: 12px;
    font-weight: 700;
    padding: 4px 10px;
    border-radius: 999px;
    background: var(--accent-bg);
    color: var(--accent-fg);
    border: 1px solid var(--info-bd);
  }

  .pill-neutral {
    background: var(--card);
    color: var(--text-muted);
    border: 1px solid var(--border);
    font-weight: 600;
  }

  sup {
    font-size: 0.72em;
    line-height: 0;
    vertical-align: super;
  }

  h1 {
    margin: 0;
    font-size: clamp(19px, 2.5vw, 24px);
    line-height: 1.25;
    font-weight: 750;
    letter-spacing: -0.02em;
    color: var(--text);
    text-wrap: balance;
    overflow-wrap: break-word;
  }

  .title-target {
    display: inline-block;
  }

  .subtitle {
    margin: 6px 0 0;
    font-size: 14px;
    color: var(--text-muted);
    max-width: 68ch;
  }

  .header-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
  }

  .btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 44px;
    min-width: 44px;
    padding: 10px 16px;
    border-radius: var(--radius-sm);
    background: var(--card);
    color: var(--text);
    border: 1px solid var(--border-strong);
    font-family: var(--sans);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.15s, border-color 0.15s;
  }
  .btn:hover, .btn:focus-visible {
    background: var(--card-hover);
    border-color: var(--accent);
    outline: none;
  }

  /* 5-KPI Executive Diff Strip */
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 12px;
    margin-bottom: 24px;
  }

  .kpi-card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
    box-shadow: var(--shadow);
  }

  .kpi-top {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 8px;
  }

  .kpi-label {
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    color: var(--text-muted);
    line-height: 1.3;
  }

  .kpi-delta {
    font-family: var(--mono);
    font-size: 22px;
    font-weight: 800;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.02em;
    line-height: 1.2;
    overflow-wrap: anywhere;
  }
  .delta-good { color: var(--good-fg); }
  .delta-bad { color: var(--bad-fg); }
  .delta-neutral { color: var(--info-fg); }

  .kpi-compare {
    font-family: var(--mono);
    font-size: 13px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--text);
  }

  .kpi-sub {
    font-size: 12px;
    color: var(--text-muted);
    line-height: 1.4;
    overflow-wrap: anywhere;
  }

  /* Panels */
  .panel {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    margin-bottom: 24px;
    overflow: hidden;
    box-shadow: var(--shadow);
  }

  .panel-header {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    padding: 16px 20px;
    border-bottom: 1px solid var(--border);
    background: var(--card-alt);
  }

  .panel-title {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    color: var(--text);
  }

  .panel-body {
    padding: 20px;
  }

  /* Filter controls */
  .filter-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .filter-btn {
    appearance: none;
    min-height: 44px;
    min-width: 44px;
    padding: 8px 14px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
    background: var(--card);
    color: var(--text-muted);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.14s, color 0.14s, border-color 0.14s;
  }
  .filter-btn.active {
    background: var(--accent-bg);
    color: var(--accent-fg);
    border-color: var(--accent);
  }

  /* Badges */
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-family: var(--mono);
    font-size: 12px;
    font-weight: 700;
    padding: 3px 9px;
    border-radius: 6px;
    white-space: nowrap;
  }
  .badge-good { background: var(--good-bg); color: var(--good-fg); border: 1px solid var(--good-bd); }
  .badge-bad { background: var(--bad-bg); color: var(--bad-fg); border: 1px solid var(--bad-bd); }
  .badge-warn { background: var(--warn-bg); color: var(--warn-fg); border: 1px solid var(--warn-bd); }
  .badge-info { background: var(--info-bg); color: var(--info-fg); border: 1px solid var(--info-bd); }
  .badge-muted { background: var(--card-alt); color: var(--text-muted); border: 1px solid var(--border); }

  /* Case Selector List + Side-by-Side Replay Inspector */
  .replay-layout {
    display: grid;
    grid-template-columns: 340px minmax(0, 1fr);
    gap: 0;
  }

  .case-list {
    border-right: 1px solid var(--border);
    background: var(--card-alt);
    max-height: 680px;
    overflow-y: auto;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .case-item {
    flex: 0 0 auto;
    width: 100%;
    text-align: left;
    min-height: 56px;
    padding: 12px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border);
    background: var(--card);
    color: var(--text);
    cursor: pointer;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
    transition: border-color 0.14s, background 0.14s;
  }
  .case-item:hover { background: var(--card-hover); }
  .case-item.selected {
    border-color: var(--accent);
    box-shadow: inset 0 0 0 2px var(--accent);
  }

  .case-item-title {
    font-size: 13px;
    font-weight: 700;
    color: var(--text);
    line-height: 1.35;
    overflow-wrap: anywhere;
  }

  .case-item-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    font-family: var(--mono);
    font-size: 12px;
    color: var(--text-muted);
  }

  .replay-stage {
    padding: 20px;
    min-width: 0;
  }

  .replay-head {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
    margin-bottom: 16px;
  }

  .replay-title {
    margin: 0;
    font-size: 17px;
    font-weight: 700;
    color: var(--text);
  }

  .prompt-card {
    background: var(--card-alt);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    padding: 12px 14px;
    margin-bottom: 16px;
  }

  .section-label {
    font-size: 12px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted);
    margin-bottom: 6px;
  }

  .prompt-body {
    margin: 0;
    font-size: 13.5px;
    color: var(--text);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .step-scrubber {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-bottom: 16px;
  }

  .side-by-side {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px;
  }

  .run-col {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    padding: 14px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .run-col-head {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    padding-bottom: 10px;
    border-bottom: 1px solid var(--border);
  }

  .run-col-title {
    font-family: var(--mono);
    font-size: 13px;
    font-weight: 800;
    letter-spacing: 0.04em;
    color: var(--text);
  }

  .metrics-inline {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    font-family: var(--mono);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    color: var(--text-muted);
  }

  .turn-card {
    background: var(--card-alt);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .turn-header {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    font-family: var(--mono);
    font-size: 12px;
    font-weight: 700;
    color: var(--text);
  }

  pre.code-block {
    margin: 0;
    padding: 10px 12px;
    border-radius: var(--radius-sm);
    background: var(--code-bg);
    border: 1px solid var(--border);
    font-family: var(--mono);
    font-size: 12px;
    line-height: 1.45;
    color: var(--text);
    overflow-x: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .failure-box {
    background: var(--bad-bg);
    border: 1px solid var(--bad-bd);
    color: var(--bad-fg);
    border-radius: var(--radius-sm);
    padding: 10px 12px;
    font-family: var(--mono);
    font-size: 12px;
    line-height: 1.45;
    overflow-wrap: anywhere;
  }

  .pass-box {
    background: var(--good-bg);
    border: 1px solid var(--good-bd);
    color: var(--good-fg);
    border-radius: var(--radius-sm);
    padding: 10px 12px;
    font-size: 13px;
    font-weight: 600;
  }

  /* Two-column bottom analytical panels */
  .two-col-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 20px;
    margin-bottom: 24px;
  }

  /* Schema Diff Bars */
  .trim-list {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .trim-row {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .trim-row-head {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }

  .tool-name {
    font-family: var(--mono);
    font-size: 13px;
    font-weight: 700;
    color: var(--text);
    overflow-wrap: anywhere;
  }

  .dual-bar {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .bar-line {
    display: grid;
    grid-template-columns: 54px minmax(0, 1fr) 74px;
    align-items: center;
    gap: 8px;
    font-family: var(--mono);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    color: var(--text-muted);
  }

  .bar-track {
    height: 10px;
    border-radius: 999px;
    background: var(--bar-track);
    border: 1px solid var(--border);
    overflow: hidden;
  }

  .bar-fill-before {
    height: 100%;
    background: var(--bar-before);
    border-radius: 999px;
  }

  .bar-fill-after {
    height: 100%;
    background: var(--bar-after);
    border-radius: 999px;
  }

  /* Tables */
  .table-scroll {
    width: 100%;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
  }

  table.data-table {
    width: 100%;
    border-collapse: collapse;
    min-width: 580px;
  }

  table.data-table th {
    text-align: left;
    padding: 12px 14px;
    font-size: 12px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted);
    background: var(--card-alt);
    border-bottom: 1px solid var(--border);
  }

  table.data-table td {
    padding: 12px 14px;
    border-bottom: 1px solid var(--border);
    font-size: 13px;
    color: var(--text);
    font-variant-numeric: tabular-nums;
  }

  table.data-table th.num, table.data-table td.num {
    text-align: right;
    font-family: var(--mono);
  }

  table.data-table tr:last-child td { border-bottom: none; }

  .search-stat-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    margin-bottom: 16px;
  }

  .stat-tile {
    background: var(--card-alt);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    padding: 12px 14px;
  }

  .stat-tile-val {
    font-family: var(--mono);
    font-size: 18px;
    font-weight: 800;
    font-variant-numeric: tabular-nums;
    color: var(--text);
    margin-top: 4px;
  }

  .empty-state {
    padding: 24px;
    text-align: center;
    color: var(--text-muted);
    font-size: 13.5px;
  }

  .footer {
    text-align: center;
    font-family: var(--mono);
    font-size: 12px;
    color: var(--text-muted);
    padding-top: 12px;
  }

  /* Responsive Breakpoints (1280x800 desktop, 768x720 unfolded, 374x844 mobile) */
  @media (max-width: 1080px) {
    .kpi-grid { grid-template-columns: repeat(6, minmax(0, 1fr)); }
    .kpi-card:nth-child(-n+3) { grid-column: span 2; }
    .kpi-card:nth-child(n+4) { grid-column: span 3; }
    .replay-layout { grid-template-columns: 1fr; }
    .case-list {
      border-right: none;
      border-bottom: 1px solid var(--border);
      max-height: 280px;
    }
    .two-col-grid { grid-template-columns: 1fr; }
  }

  @media (max-width: 680px) {
    .wrap { padding: 16px 14px 44px; }
    h1 { font-size: 19px; }
    .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
    .kpi-card:nth-child(-n+3),
    .kpi-card:nth-child(n+4) { grid-column: auto; }
    .kpi-card:last-child:nth-child(odd) { grid-column: 1 / -1; }
    .kpi-delta { font-size: 19px; }
    .side-by-side { grid-template-columns: 1fr; }
    .panel-header { padding: 14px 16px; }
    .panel-body, .replay-stage { padding: 14px 16px; }
    .search-stat-grid { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>
<div class="wrap">
  <header class="header">
    <div class="header-left">
      <div class="brand-row">
        <span class="pill">mcpbench v0.2</span>
        <span class="pill pill-neutral">Before vs After Executive Diff</span>
      </div>
      <h1>${escapeHtml(beforeLabel)} → ${escapeHtml(afterLabel)}</h1>
      <p class="subtitle">Real-usage MCP evaluation diff covering schema + live response payload tokens, deferred tool search discoverability, multi-step Pass<sup>k</sup> consistency, and small-model economics.</p>
    </div>
    <div class="header-actions">
      <button class="btn" id="theme-toggle" type="button" aria-label="Toggle light and dark theme">Light Mode</button>
      <button class="btn" id="download-diff-btn" type="button">Export Diff JSON</button>
    </div>
  </header>

  <section class="kpi-grid" id="kpi-strip" aria-label="Executive 5-KPI Diff Strip"></section>

  <section class="panel" aria-label="Before vs After Trajectory Replay Inspector">
    <div class="panel-header">
      <h2 class="panel-title">Before vs After Trajectory &amp; Tool-Call Replay Inspector</h2>
      <div class="filter-bar" id="replay-filters" role="group" aria-label="Filter trajectory pairs">
        <button class="filter-btn active" data-filter="all" type="button">All</button>
        <button class="filter-btn" data-filter="fixed" type="button">Failure → Pass</button>
        <button class="filter-btn" data-filter="regressed" type="button">Regressions</button>
        <button class="filter-btn" data-filter="multistep" type="button">Multi-Step</button>
      </div>
    </div>
    <div class="replay-layout">
      <div class="case-list" id="case-list"></div>
      <div class="replay-stage" id="replay-stage"></div>
    </div>
  </section>

  <div class="two-col-grid">
    <section class="panel" aria-label="Schema Diff Summary">
      <div class="panel-header">
        <h2 class="panel-title">Schema Diff — Top Trimmed Tools</h2>
        <span class="badge badge-info" id="schema-grade-badge"></span>
      </div>
      <div class="panel-body" id="schema-diff-body"></div>
    </section>

    <section class="panel" aria-label="Deferred Tool Search Discoverability">
      <div class="panel-header">
        <h2 class="panel-title">Deferred tool_search (BM25 + Regex)</h2>
        <span class="badge badge-info" id="search-ctx-badge"></span>
      </div>
      <div class="panel-body" id="tool-search-body"></div>
    </section>
  </div>

  <section class="panel" aria-label="Model Reliability and Effective Cost Breakdown">
    <div class="panel-header">
      <h2 class="panel-title">Small vs Heavy Model Reliability &amp; Effective $/Success</h2>
      <span class="pill pill-neutral" id="pricing-pill"></span>
    </div>
    <div class="table-scroll">
      <table class="data-table" id="model-table"></table>
    </div>
  </section>

  <footer class="footer">
    Generated by mcpbench v0.2 (zero-dependency MIT open-source CLI) • Zero external CDN assets.
  </footer>
</div>

<script>
const DIFF = ${embedded};

const state = {
  filter: "all",
  selectedPairId: null,
  selectedTurn: "all",
};

function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtSigned(n, suffix) {
  const v = Number(n) || 0;
  if (v > 0) return "+" + v.toLocaleString() + (suffix || "");
  if (v < 0) return v.toLocaleString() + (suffix || "");
  return "0" + (suffix || "");
}

function fmtUsd(val) {
  if (val === null || val === undefined) return "n/a";
  const n = Number(val);
  if (n === 0) return "$0.0000";
  if (n < 0.01) return "$" + n.toFixed(4);
  return "$" + n.toFixed(2);
}

function transitionBadge(t) {
  switch (t) {
    case "fixed": return '<span class="badge badge-good">FAIL → PASS</span>';
    case "regressed": return '<span class="badge badge-bad">PASS → FAIL</span>';
    case "improved": return '<span class="badge badge-info">IMPROVED</span>';
    case "unchanged-fail": return '<span class="badge badge-warn">STILL FAIL</span>';
    default: return '<span class="badge badge-muted">PASS</span>';
  }
}

function statusBadge(st, passed) {
  if (passed) return '<span class="badge badge-good">' + esc(String(st || "pass").toUpperCase()) + "</span>";
  if (st === "partial-args") return '<span class="badge badge-warn">PARTIAL-ARGS</span>';
  return '<span class="badge badge-bad">' + esc(String(st || "fail").toUpperCase()) + "</span>";
}

function renderKpis() {
  const k = DIFF.kpis;
  const cards = [
    {
      label: "Schema + Resp Token Tax",
      delta: fmtSigned(k.tokenTax.deltaTokens, " tok"),
      tone: k.tokenTax.deltaTokens < 0 ? "delta-good" : k.tokenTax.deltaTokens > 0 ? "delta-bad" : "delta-neutral",
      compare: k.tokenTax.beforeCombinedTokens.toLocaleString() + " → " + k.tokenTax.afterCombinedTokens.toLocaleString() + " tok",
      sub: "Schema " + k.tokenTax.beforeSchemaTokens.toLocaleString() + "→" + k.tokenTax.afterSchemaTokens.toLocaleString() + " • Resp " + k.tokenTax.beforeResponseTokens + "→" + k.tokenTax.afterResponseTokens + " (" + fmtSigned(k.tokenTax.deltaPct, "%") + ")",
    },
    {
      label: "Deferred Recall@5",
      delta: fmtSigned(k.toolSearchRecallAt5.deltaPp, "pp"),
      tone: k.toolSearchRecallAt5.deltaPp > 0 ? "delta-good" : k.toolSearchRecallAt5.deltaPp < 0 ? "delta-bad" : "delta-neutral",
      compare: k.toolSearchRecallAt5.before + "% → " + k.toolSearchRecallAt5.after + "%",
      sub: "MRR " + k.toolSearchRecallAt5.beforeMrr + " → " + k.toolSearchRecallAt5.afterMrr + " • Deferred " + k.toolSearchRecallAt5.afterDeferredTokens.toLocaleString() + " tok",
    },
    {
      labelHtml: k.multiStepPassPowK.isMultiStep ? "Multi-Step Pass<sup>k</sup>" : "Consistency Pass<sup>k</sup>",
      delta: fmtSigned(k.multiStepPassPowK.deltaPp, "pp"),
      tone: k.multiStepPassPowK.deltaPp > 0 ? "delta-good" : k.multiStepPassPowK.deltaPp < 0 ? "delta-bad" : "delta-neutral",
      compare: k.multiStepPassPowK.before + "% → " + k.multiStepPassPowK.after + "%",
      sub: "Pass@1: " + k.multiStepPassPowK.beforePassAt1 + "% → " + k.multiStepPassPowK.afterPassAt1 + "% • k=" + k.multiStepPassPowK.trialsK + " trials",
    },
    {
      label: "Small-Model Accuracy",
      delta: fmtSigned(k.smallModelAccuracy.deltaPp, "pp"),
      tone: k.smallModelAccuracy.deltaPp > 0 ? "delta-good" : k.smallModelAccuracy.deltaPp < 0 ? "delta-bad" : "delta-neutral",
      compare: k.smallModelAccuracy.before + "% → " + k.smallModelAccuracy.after + "%",
      sub: "Heavy tier: " + k.smallModelAccuracy.heavyBefore + "% → " + k.smallModelAccuracy.heavyAfter + "%",
    },
    {
      label: "Est. $/10k Runs Saved",
      delta: k.costSavedPer10kRuns.savedUsd >= 0
        ? "$" + k.costSavedPer10kRuns.savedUsd.toFixed(2) + " saved"
        : "+$" + Math.abs(k.costSavedPer10kRuns.savedUsd).toFixed(2),
      tone: k.costSavedPer10kRuns.savedUsd > 0 ? "delta-good" : k.costSavedPer10kRuns.savedUsd < 0 ? "delta-bad" : "delta-neutral",
      compare: "$" + k.costSavedPer10kRuns.beforeUsd.toFixed(2) + " → $" + k.costSavedPer10kRuns.afterUsd.toFixed(2),
      sub: "At $" + k.costSavedPer10kRuns.referenceInputPricePer1M + "/1M input tokens (schema + response)",
    },
  ];

  document.getElementById("kpi-strip").innerHTML = cards
    .map(
      (c) =>
        '<article class="kpi-card">' +
          '<div class="kpi-label">' + (c.labelHtml || esc(c.label)) + "</div>" +
          '<div class="kpi-delta ' + c.tone + '">' + esc(c.delta) + "</div>" +
          '<div class="kpi-compare">' + esc(c.compare) + "</div>" +
          '<div class="kpi-sub">' + esc(c.sub) + "</div>" +
        "</article>"
    )
    .join("");
}

function getFilteredPairs() {
  return (DIFF.cases || []).filter((p) => {
    if (state.filter === "fixed") return p.transition === "fixed";
    if (state.filter === "regressed") return p.transition === "regressed";
    if (state.filter === "multistep") return p.isMultiStep;
    return true;
  });
}

function renderCaseList() {
  const listEl = document.getElementById("case-list");
  const pairs = getFilteredPairs();
  if (pairs.length === 0) {
    listEl.innerHTML = '<div class="empty-state">No trajectory pairs match this filter.</div>';
    return;
  }
  if (!pairs.some((p) => p.pairId === state.selectedPairId)) {
    state.selectedPairId = pairs[0].pairId;
    state.selectedTurn = "all";
  }

  listEl.innerHTML = pairs
    .map((p) => {
      const sel = p.pairId === state.selectedPairId ? " selected" : "";
      const multiTag = p.isMultiStep ? '<span class="badge badge-info">CHAIN</span>' : "";
      return (
        '<button type="button" class="case-item' + sel + '" data-pair="' + esc(p.pairId) + '">' +
          '<div class="case-item-title">' + esc(p.caseName) + "</div>" +
          '<div class="case-item-meta">' +
            transitionBadge(p.transition) +
            multiTag +
            "<span>" + esc(p.modelName) + "</span>" +
          "</div>" +
        "</button>"
      );
    })
    .join("");

  listEl.querySelectorAll(".case-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedPairId = btn.dataset.pair;
      state.selectedTurn = "all";
      renderCaseList();
      renderReplayStage();
    });
  });
}

function renderTrajectoryColumn(label, side, selectedTurn) {
  if (!side) {
    return (
      '<div class="run-col">' +
        '<div class="run-col-head"><span class="run-col-title">' + esc(label) + '</span><span class="badge badge-muted">NO DATA</span></div>' +
        '<div class="empty-state">Not present in this run.</div>' +
      "</div>"
    );
  }

  const turns = (side.trajectory || []).filter((t) => selectedTurn === "all" || String(t.turn) === String(selectedTurn));
  const turnsHtml =
    turns.length === 0
      ? '<div class="empty-state">No turn ' + esc(selectedTurn) + " recorded on this side.</div>"
      : turns
          .map((t) => {
            const callsHtml =
              t.toolCalls && t.toolCalls.length > 0
                ? t.toolCalls
                    .map(
                      (tc) =>
                        '<pre class="code-block">' +
                        esc(tc.name + "(" + JSON.stringify(tc.jsonValid !== false ? tc.arguments : tc.rawArguments, null, 2) + ")") +
                        "</pre>"
                    )
                    .join("")
                : '<pre class="code-block">(no tool call — final assistant response)</pre>';

            const execHtml =
              t.executions && t.executions.length > 0
                ? t.executions
                    .map(
                      (ex) =>
                        '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px;font-family:var(--mono);font-size:12px;color:var(--text-muted)">' +
                          "<span>MCP Response: " + esc(ex.toolName) + "</span>" +
                          '<span class="badge badge-info">' + (ex.estimatedTokens || 0) + " tok (" + (ex.bytes || 0) + " B)</span>" +
                        "</div>" +
                        (ex.preview ? '<pre class="code-block">' + esc(ex.preview) + "</pre>" : "")
                    )
                    .join("")
                : "";

            const textHtml = t.assistantText
              ? '<pre class="code-block">' + esc(t.assistantText.slice(0, 320)) + "</pre>"
              : "";

            return (
              '<div class="turn-card">' +
                '<div class="turn-header">' +
                  "<span>Turn " + t.turn + "</span>" +
                  "<span>" + (t.latencyMs || 0) + "ms • resp " + (t.responseTokens || 0) + " tok</span>" +
                "</div>" +
                callsHtml +
                execHtml +
                textHtml +
              "</div>"
            );
          })
          .join("");

  const verdictHtml =
    side.failures && side.failures.length > 0
      ? side.failures.map((f) => '<div class="failure-box">✗ ' + esc(f) + "</div>").join("")
      : '<div class="pass-box">✓ All trajectory steps, schemas, and assertions passed.</div>';

  return (
    '<div class="run-col">' +
      '<div class="run-col-head">' +
        '<span class="run-col-title">' + esc(label) + "</span>" +
        statusBadge(side.status, side.passed) +
      "</div>" +
      '<div class="metrics-inline">' +
        "<span>Pass^" + side.trialsCount + ": " + side.passPowK + "%</span>" +
        "<span>Pass@1: " + side.passAt1 + "%</span>" +
        "<span>Latency: " + side.latencyMs + "ms</span>" +
        "<span>Resp: " + side.responseTokens + " tok</span>" +
      "</div>" +
      turnsHtml +
      verdictHtml +
    "</div>"
  );
}

function renderReplayStage() {
  const stage = document.getElementById("replay-stage");
  const pair = (DIFF.cases || []).find((p) => p.pairId === state.selectedPairId);
  if (!pair) {
    stage.innerHTML = '<div class="empty-state">Select a case on the left to replay Before vs After tool calls.</div>';
    return;
  }

  const maxTurns = Math.max(
    pair.before?.trajectory?.length || 1,
    pair.after?.trajectory?.length || 1
  );

  let scrubberHtml = "";
  if (maxTurns > 1) {
    let btns = '<button type="button" class="filter-btn' + (state.selectedTurn === "all" ? " active" : "") + '" data-turn="all">All Turns (' + maxTurns + ")</button>";
    for (let t = 1; t <= maxTurns; t++) {
      btns += '<button type="button" class="filter-btn' + (String(state.selectedTurn) === String(t) ? " active" : "") + '" data-turn="' + t + '">Turn ' + t + "</button>";
    }
    scrubberHtml = '<div class="step-scrubber" id="turn-scrubber" role="group" aria-label="Replay turn selector">' + btns + "</div>";
  }

  stage.innerHTML =
    '<div class="replay-head">' +
      "<div>" +
        '<h3 class="replay-title">' + esc(pair.caseName) + "</h3>" +
        '<div class="case-item-meta" style="margin-top:6px">' +
          transitionBadge(pair.transition) +
          '<span class="badge badge-muted">' + esc(pair.modelName) + " (" + esc(pair.modelTier) + ")</span>" +
          '<span class="badge badge-muted">' + esc(pair.category) + "</span>" +
        "</div>" +
      "</div>" +
    "</div>" +
    '<div class="prompt-card">' +
      '<div class="section-label">Task Prompt</div>' +
      '<p class="prompt-body">' + esc(pair.prompt || "(no prompt recorded)") + "</p>" +
    "</div>" +
    scrubberHtml +
    '<div class="side-by-side">' +
      renderTrajectoryColumn("BEFORE — " + (DIFF.beforeMeta?.serverName || "Base"), pair.before, state.selectedTurn) +
      renderTrajectoryColumn("AFTER — " + (DIFF.afterMeta?.serverName || "Head"), pair.after, state.selectedTurn) +
    "</div>";

  const scrubber = document.getElementById("turn-scrubber");
  if (scrubber) {
    scrubber.querySelectorAll(".filter-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedTurn = btn.dataset.turn;
        renderReplayStage();
      });
    });
  }
}

function renderSchemaDiff() {
  const sd = DIFF.schemaDiff;
  document.getElementById("schema-grade-badge").textContent =
    "Grade " + sd.beforeGrade + " → " + sd.afterGrade + " (" + fmtSigned(sd.tokenDelta, " tok") + ")";

  const el = document.getElementById("schema-diff-body");
  const top = sd.topTrimmedTools || [];
  const summaryHtml =
    '<div class="search-stat-grid">' +
      '<div class="stat-tile"><div class="section-label">Schema Tokens</div><div class="stat-tile-val">' +
        sd.beforeTokens.toLocaleString() + " → " + sd.afterTokens.toLocaleString() + "</div></div>" +
      '<div class="stat-tile"><div class="section-label">Catalog Changes</div><div class="stat-tile-val">' +
        sd.trimmedCount + " trimmed • " + sd.removedCount + " removed</div></div>" +
    "</div>";

  if (top.length === 0) {
    el.innerHTML = summaryHtml + '<div class="empty-state">No trimmed or removed tools between Before and After manifests.</div>';
    return;
  }

  const maxTok = Math.max(1, ...top.map((t) => Math.max(t.beforeTokens, t.afterTokens)));
  const rowsHtml = top
    .map((t) => {
      const bPct = Math.max(3, Math.round((t.beforeTokens / maxTok) * 100));
      const aPct = t.afterTokens > 0 ? Math.max(3, Math.round((t.afterTokens / maxTok) * 100)) : 0;
      const tag = t.change === "removed"
        ? '<span class="badge badge-good">REMOVED (' + t.tokenDelta + " tok)</span>"
        : '<span class="badge badge-good">' + t.tokenDelta + " tok (-" + t.pctSaved + "%)</span>";
      return (
        '<div class="trim-row">' +
          '<div class="trim-row-head">' +
            '<span class="tool-name">' + esc(t.name) + "</span>" +
            tag +
          "</div>" +
          '<div class="dual-bar">' +
            '<div class="bar-line"><span>Before</span><div class="bar-track"><div class="bar-fill-before" style="width:' + bPct + '%"></div></div><span>' + t.beforeTokens + " tok</span></div>" +
            '<div class="bar-line"><span>After</span><div class="bar-track"><div class="bar-fill-after" style="width:' + aPct + '%"></div></div><span>' + t.afterTokens + " tok</span></div>" +
          "</div>" +
        "</div>"
      );
    })
    .join("");

  el.innerHTML = summaryHtml + '<div class="trim-list">' + rowsHtml + "</div>";
}

function renderToolSearchDiff() {
  const ts = DIFF.toolSearchDiff;
  const savedCtx = Math.max(0, (ts.after.eagerContextTokens || 0) - (ts.after.deferredContextTokens || 0));
  document.getElementById("search-ctx-badge").textContent =
    "Deferred saves " + savedCtx.toLocaleString() + " tok/turn";

  const el = document.getElementById("tool-search-body");
  const newly = ts.newlyDiscoverableIntents || [];

  const newlyHtml =
    newly.length > 0
      ? '<div class="section-label" style="margin-top:8px">Newly Discoverable Intents (Missed → Top-5)</div>' +
        '<div style="display:flex;flex-direction:column;gap:8px">' +
        newly
          .slice(0, 5)
          .map(
            (item) =>
              '<div class="stat-tile">' +
                '<div style="font-weight:700;font-size:13px">' + esc(item.expectedTools.join(", ")) + "</div>" +
                '<div style="font-size:12px;color:var(--text-muted);margin-top:3px">' + esc(item.query.slice(0, 110)) + "</div>" +
                '<div style="font-family:var(--mono);font-size:12px;color:var(--good-fg);margin-top:4px">Rank: ' +
                  (item.beforeRank ? "#" + item.beforeRank : "missed") + " → #" + item.afterRank + "</div>" +
              "</div>"
          )
          .join("") +
        "</div>"
      : '<div class="pass-box">Deferred BM25 + Regex context loads ' +
        (ts.after.deferredContextTokens || 0).toLocaleString() +
        " tok vs " +
        (ts.after.eagerContextTokens || 0).toLocaleString() +
        " eager tok.</div>";

  el.innerHTML =
    '<div class="search-stat-grid">' +
      '<div class="stat-tile"><div class="section-label">Recall@3</div><div class="stat-tile-val">' + ts.before.recallAt3 + "% → " + ts.after.recallAt3 + "%</div></div>" +
      '<div class="stat-tile"><div class="section-label">Recall@5</div><div class="stat-tile-val">' + ts.before.recallAt5 + "% → " + ts.after.recallAt5 + "%</div></div>" +
      '<div class="stat-tile"><div class="section-label">MRR</div><div class="stat-tile-val">' + ts.before.mrr + " → " + ts.after.mrr + "</div></div>" +
      '<div class="stat-tile"><div class="section-label">Deferred Context (Top-5)</div><div class="stat-tile-val">' +
        (ts.before.deferredContextTokens || 0).toLocaleString() + " → " + (ts.after.deferredContextTokens || 0).toLocaleString() + " tok</div></div>" +
    "</div>" +
    newlyHtml;
}

function renderModelTable() {
  document.getElementById("pricing-pill").textContent =
    "Reference rate: $" + DIFF.referenceInputPricePer1M + "/1M input tok";

  const models = DIFF.models || [];
  const table = document.getElementById("model-table");
  if (models.length === 0) {
    table.innerHTML = '<tbody><tr><td class="empty-state">No model rows recorded.</td></tr></tbody>';
    return;
  }

  let html =
    "<thead><tr>" +
      "<th>Model</th>" +
      "<th>Tier</th>" +
      '<th class="num">Pass@1</th>' +
      '<th class="num">Pass^k</th>' +
      '<th class="num">Resp Tok/Run</th>' +
      '<th class="num">Median Latency</th>' +
      '<th class="num">Effective $/Success</th>' +
    "</tr></thead><tbody>";

  for (const m of models) {
    const tierBadge = m.tier === "small"
      ? '<span class="badge badge-info">SMALL</span>'
      : '<span class="badge badge-muted">HEAVY</span>';
    html +=
      "<tr>" +
        "<td><strong>" + esc(m.label) + "</strong></td>" +
        "<td>" + tierBadge + "</td>" +
        '<td class="num">' + m.beforePassAt1 + "% → " + m.afterPassAt1 + "% (" + fmtSigned(m.passAt1Delta, "pp") + ")</td>" +
        '<td class="num">' + m.beforePassPowK + "% → " + m.afterPassPowK + "% (" + fmtSigned(m.passPowKDelta, "pp") + ")</td>" +
        '<td class="num">' + m.beforeResponseTokens + " → " + m.afterResponseTokens + "</td>" +
        '<td class="num">' + m.beforeLatencyMs + "ms → " + m.afterLatencyMs + "ms</td>" +
        '<td class="num">' + fmtUsd(m.beforeEffectiveCostPerSuccessUsd) + " → " + fmtUsd(m.afterEffectiveCostPerSuccessUsd) + "</td>" +
      "</tr>";
  }
  html += "</tbody>";
  table.innerHTML = html;
}

// Theme toggle (dark / light)
const themeBtn = document.getElementById("theme-toggle");
function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  themeBtn.textContent = theme === "dark" ? "Light Mode" : "Dark Mode";
  try { localStorage.setItem("mcpbench-compare-theme", theme); } catch {}
}
try {
  const saved = localStorage.getItem("mcpbench-compare-theme");
  if (saved === "light" || saved === "dark") applyTheme(saved);
} catch {}
themeBtn.addEventListener("click", () => {
  const cur = document.documentElement.getAttribute("data-theme") || "dark";
  applyTheme(cur === "dark" ? "light" : "dark");
});

// Filters
document.getElementById("replay-filters").querySelectorAll(".filter-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.filter = btn.dataset.filter;
    document.querySelectorAll("#replay-filters .filter-btn").forEach((b) => b.classList.toggle("active", b === btn));
    renderCaseList();
    renderReplayStage();
  });
});

// Download diff JSON
document.getElementById("download-diff-btn").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(DIFF, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "mcpbench-compare-diff.json";
  a.click();
  URL.revokeObjectURL(a.href);
});

renderKpis();
renderCaseList();
renderReplayStage();
renderSchemaDiff();
renderToolSearchDiff();
renderModelTable();
</script>
</body>
</html>`;
}
