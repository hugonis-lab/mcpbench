#!/usr/bin/env node
/**
 * Build the flagship standalone interactive HTML report:
 *   benchmarks/2026-mcp-token-tax-report.html
 *
 * Reads:
 *   - benchmarks/oss-servers/leaderboard.json
 *   - benchmarks/tool-calling/results-core.json
 *   - benchmarks/tool-calling/results-bloat.json
 *
 * Zero external dependencies, zero CDN assets, pure inline CSS/SVG/JS.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJson(obj) {
  return JSON.stringify(obj)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? Math.round((s[m - 1] + s[m]) / 2) : s[m];
}

function percentile(arr, p) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}

function pct(num, den) {
  if (!den) return 0;
  return Number(((num / den) * 100).toFixed(1));
}

function computeBloatComparison(coreReport, bloatReport) {
  const bloatCaseIds = new Set(bloatReport.cases.map((c) => c.id));
  const models = [];

  for (const bm of bloatReport.models) {
    const coreRows = coreReport.results.filter(
      (r) => r.modelId === bm.id && bloatCaseIds.has(r.caseId)
    );
    const bloatRows = bloatReport.results.filter((r) => r.modelId === bm.id);

    const corePassed = coreRows.filter((r) => r.passed).length;
    const bloatPassed = bloatRows.filter((r) => r.passed).length;
    const coreLat = coreRows.filter((r) => !r.error && r.latencyMs > 0).map((r) => r.latencyMs);
    const bloatLat = bloatRows.filter((r) => !r.error && r.latencyMs > 0).map((r) => r.latencyMs);
    const coreAvgPrompt = coreRows.length
      ? Math.round(coreRows.reduce((s, r) => s + (r.usage?.promptTokens || 0), 0) / coreRows.length)
      : 0;
    const bloatAvgPrompt = bloatRows.length
      ? Math.round(bloatRows.reduce((s, r) => s + (r.usage?.promptTokens || 0), 0) / bloatRows.length)
      : 0;

    const coreMap = new Map(coreRows.map((r) => [r.caseId, r]));
    const regressions = [];
    const improvements = [];
    for (const br of bloatRows) {
      const cr = coreMap.get(br.caseId);
      if (!cr) continue;
      if (cr.passed && !br.passed) {
        regressions.push({
          caseId: br.caseId,
          caseName: br.caseName,
          bloatStatus: br.status,
          failures: br.failures,
          called: (br.toolCalls || []).map((tc) => tc.name),
        });
      } else if (!cr.passed && br.passed) {
        improvements.push({ caseId: br.caseId, caseName: br.caseName });
      }
    }

    const coreP50 = median(coreLat);
    const bloatP50 = median(bloatLat);
    const coreP95 = percentile(coreLat, 95);
    const bloatP95 = percentile(bloatLat, 95);
    const coreColdMs = coreRows[0]?.latencyMs || coreP95;
    const bloatColdMs = bloatRows[0]?.latencyMs || bloatP95;

    models.push({
      id: bm.id,
      name: bm.name,
      caseCount: bloatRows.length,
      corePassed,
      bloatPassed,
      corePassRate: pct(corePassed, coreRows.length),
      bloatPassRate: pct(bloatPassed, bloatRows.length),
      passDeltaPp: Number((pct(bloatPassed, bloatRows.length) - pct(corePassed, coreRows.length)).toFixed(1)),
      coreP50Ms: coreP50,
      bloatP50Ms: bloatP50,
      p50Ratio: coreP50 > 0 ? Number((bloatP50 / coreP50).toFixed(2)) : 1,
      coreP95Ms: coreP95,
      bloatP95Ms: bloatP95,
      coreColdMs,
      bloatColdMs,
      coldRatio: coreColdMs > 0 ? Number((bloatColdMs / coreColdMs).toFixed(1)) : 1,
      coreAvgPromptTokens: coreAvgPrompt,
      bloatAvgPromptTokens: bloatAvgPrompt,
      promptTokenRatio: coreAvgPrompt > 0 ? Number((bloatAvgPrompt / coreAvgPrompt).toFixed(1)) : 1,
      regressions,
      improvements,
    });
  }

  return {
    matchedCaseCount: bloatCaseIds.size,
    coreTools: coreReport.schemaAudit.toolCount,
    coreTokens: coreReport.schemaAudit.estimatedTokens,
    bloatTools: bloatReport.schemaAudit.toolCount,
    bloatTokens: bloatReport.schemaAudit.estimatedTokens,
    tokenMultiplier: Number((bloatReport.schemaAudit.estimatedTokens / Math.max(1, coreReport.schemaAudit.estimatedTokens)).toFixed(1)),
    models,
  };
}

function collectSpotlightFailures(coreReport, bloatReport) {
  const spotlights = [];
  const seen = new Set();

  const addFrom = (report, suiteTag) => {
    const caseMap = new Map(report.cases.map((c) => [c.id, c]));
    for (const r of report.results) {
      if (r.passed) continue;
      const key = `${suiteTag}:${r.modelId}:${r.caseId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const tc = caseMap.get(r.caseId);
      spotlights.push({
        suiteTag,
        modelId: r.modelId,
        modelName: r.modelName,
        caseId: r.caseId,
        caseName: r.caseName,
        category: r.category,
        status: r.status,
        prompt: tc?.prompt || "",
        expectTool: tc?.expectTool || null,
        expectNoTool: Boolean(tc?.expectNoTool),
        expectArgs: tc?.expectArgs || null,
        toolCalls: r.toolCalls || [],
        assistantText: r.assistantText || "",
        failures: r.failures || [],
        latencyMs: r.latencyMs,
        promptTokens: r.usage?.promptTokens || 0,
      });
    }
  };

  addFrom(coreReport, "Core 26-tool");
  addFrom(bloatReport, "Bloat 100-tool");
  return spotlights.slice(0, 8);
}

function compactReport(report) {
  return {
    generatedAt: report.generatedAt,
    suite: report.suite,
    schemaAudit: {
      toolCount: report.schemaAudit.toolCount,
      manifestBytes: report.schemaAudit.manifestBytes,
      estimatedTokens: report.schemaAudit.estimatedTokens,
      score: report.schemaAudit.score,
      grade: report.schemaAudit.grade,
      findingCount: report.schemaAudit.findings.length,
    },
    cases: report.cases,
    models: report.models.map((m) => ({
      id: m.id,
      name: m.name,
      model: m.model,
      reasoningEffort: m.reasoningEffort,
      total: m.total,
      passed: m.passed,
      failed: m.failed,
      passRate: m.passRate,
      toolAccuracy: m.toolAccuracy,
      argValidity: m.argValidity,
      schemaValidity: m.schemaValidity,
      abstentionRate: m.abstentionRate,
      abstentionPassed: m.abstentionPassed,
      abstentionTotal: m.abstentionTotal,
      medianLatencyMs: m.medianLatencyMs,
      p95LatencyMs: m.p95LatencyMs,
      avgPromptTokens: m.total ? Math.round(m.totalPromptTokens / m.total) : 0,
      totalPromptTokens: m.totalPromptTokens,
      totalCompletionTokens: m.totalCompletionTokens,
      totalReasoningTokens: m.totalReasoningTokens,
      estimatedCostUsd: m.estimatedCostUsd,
    })),
    summary: report.summary,
    results: report.results.map((r) => ({
      caseId: r.caseId,
      caseName: r.caseName,
      category: r.category,
      modelId: r.modelId,
      modelName: r.modelName,
      passed: r.passed,
      status: r.status,
      toolMatch: r.toolMatch,
      argsValid: r.argsValid,
      schemaValid: r.schemaValid,
      abstained: r.abstained,
      failures: r.failures,
      latencyMs: r.latencyMs,
      usage: r.usage,
      toolCalls: r.toolCalls,
      assistantText: (r.assistantText || "").slice(0, 600),
      finishReason: r.finishReason,
      error: r.error,
    })),
  };
}

export function renderFlagshipHtml({ leaderboard, coreReport, bloatReport, inklingAfterReport = null }) {
  const bloatComparison = computeBloatComparison(coreReport, bloatReport);
  const spotlights = collectSpotlightFailures(coreReport, bloatReport);

  const inklingBefore = coreReport.models.find((m) => m.id === "inkling-2-mini") || null;
  const inklingAfter = inklingAfterReport?.models?.find((m) => m.id === "inkling-2-mini") || null;
  const inklingFixSummary =
    inklingBefore && inklingAfter
      ? {
          beforePassRate: inklingBefore.passRate,
          beforePassed: inklingBefore.passed,
          beforeTotal: inklingBefore.total,
          beforeArgValidity: inklingBefore.argValidity,
          beforeP50Ms: inklingBefore.medianLatencyMs,
          afterPassRate: inklingAfter.passRate,
          afterPassPowK: inklingAfter.passPowK ?? inklingAfter.passRate,
          afterTrials: inklingAfterReport.suite?.defaultTrials || 1,
          afterPassed: inklingAfter.passed,
          afterTotal: inklingAfter.total,
          afterArgValidity: inklingAfter.argValidity,
          afterAbstentionRate: inklingAfter.abstentionRate,
          afterP50Ms: inklingAfter.medianLatencyMs,
          afterP95Ms: inklingAfter.p95LatencyMs,
          afterAvgPromptTokens: inklingAfter.totalTrials
            ? Math.round(inklingAfter.totalPromptTokens / inklingAfter.totalTrials)
            : inklingAfter.total
              ? Math.round(inklingAfter.totalPromptTokens / inklingAfter.total)
              : 0,
        }
      : null;

  const bundle = {
    generatedAt: coreReport.generatedAt || new Date().toISOString(),
    leaderboard,
    core: compactReport(coreReport),
    bloat: compactReport(bloatReport),
    bloatComparison,
    spotlights,
    inklingFixSummary,
  };

  const cs = leaderboard.cohortSummary;
  const mA = bundle.core.models[0];
  const mB = bundle.core.models[1];
  const accDelta = mA && mB ? Number((mB.passRate - mA.passRate).toFixed(1)) : 0;
  const topLeaderModel = mA && mB ? (mB.passRate >= mA.passRate ? mB : mA) : (mA || mB);
  const runnerUpModel = mA && mB ? (mB.passRate >= mA.passRate ? mA : mB) : null;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>2026 Real-World MCP Schema Token Tax &amp; Tool-Calling Benchmark — mcpbench</title>
<meta name="description" content="Empirical audit of 15 open-source MCP servers (248 tools, 125K schema tokens) and live multi-model tool-calling accuracy &amp; bloat stress benchmark." />
<style>
  :root {
    --bg: #070b12;
    --bg-1: #0c121e;
    --bg-2: #111a2b;
    --bg-3: #172339;
    --border: #1e2c44;
    --border-strong: #2d4264;
    --text: #e6edf7;
    --text-2: #c0cde0;
    --text-3: #b0c1d9;
    --accent: #38bdf8;
    --accent-2: #818cf8;
    --pass-bg: rgba(16, 185, 129, 0.14);
    --pass-fg: #6ee7b7;
    --pass-bd: rgba(16, 185, 129, 0.36);
    --info-bg: rgba(56, 189, 248, 0.14);
    --info-fg: #7dd3fc;
    --info-bd: rgba(56, 189, 248, 0.36);
    --warn-bg: rgba(245, 158, 11, 0.15);
    --warn-fg: #fcd34d;
    --warn-bd: rgba(245, 158, 11, 0.38);
    --fail-bg: rgba(244, 63, 94, 0.16);
    --fail-fg: #ffa3b1;
    --fail-bd: rgba(244, 63, 94, 0.44);
    --err-bg: rgba(168, 85, 247, 0.16);
    --err-fg: #d8b4fe;
    --err-bd: rgba(168, 85, 247, 0.4);
    --mono: ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, "Liberation Mono", monospace;
    --sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    --r-lg: 14px;
    --r-md: 10px;
    --r-sm: 6px;
  }

  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--bg);
    color: var(--text);
    font-family: var(--sans);
    font-size: 14px;
    line-height: 1.55;
    -webkit-font-smoothing: antialiased;
    overflow-x: clip;
  }

  .num { font-variant-numeric: tabular-nums; font-family: var(--mono); }

  body::before {
    content: "";
    position: fixed;
    top: -220px;
    left: 50%;
    transform: translateX(-50%);
    width: 1120px;
    max-width: 100vw;
    height: 440px;
    background: radial-gradient(ellipse at center, rgba(56, 189, 248, 0.12) 0%, rgba(129, 140, 248, 0.06) 40%, transparent 72%);
    pointer-events: none;
    z-index: 0;
  }

  .wrap {
    position: relative;
    z-index: 1;
    max-width: 1320px;
    margin: 0 auto;
    padding: 28px 20px 64px;
  }

  /* Top Hero */
  .hero {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: flex-end;
    gap: 20px;
    padding-bottom: 24px;
    margin-bottom: 24px;
    border-bottom: 1px solid var(--border);
  }

  .brand-strip {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-bottom: 10px;
  }

  .logo-pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 4px 11px;
    border-radius: 999px;
    font-family: var(--mono);
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.03em;
    background: linear-gradient(135deg, rgba(56, 189, 248, 0.18), rgba(16, 185, 129, 0.16));
    border: 1px solid rgba(56, 189, 248, 0.36);
    color: #e0f2fe;
  }

  .logo-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #34d399;
    box-shadow: 0 0 8px #34d399;
  }

  .meta-pill {
    font-family: var(--mono);
    font-size: 11px;
    color: var(--text-2);
    background: var(--bg-2);
    border: 1px solid var(--border);
    padding: 3px 9px;
    border-radius: 999px;
  }

  h1 {
    margin: 0;
    font-size: clamp(22px, 3vw, 31px);
    font-weight: 800;
    letter-spacing: -0.025em;
    line-height: 1.18;
    color: #f8fafc;
    max-width: 820px;
  }

  .hero-sub {
    margin: 10px 0 0;
    font-size: 14.5px;
    color: var(--text-2);
    max-width: 760px;
  }

  .hero-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }

  .btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 44px;
    min-width: 44px;
    padding: 10px 16px;
    border-radius: 8px;
    border: 1px solid var(--border-strong);
    background: var(--bg-2);
    color: var(--text);
    font-size: 13px;
    font-weight: 600;
    text-decoration: none;
    cursor: pointer;
    transition: background 0.14s, border-color 0.14s, transform 0.1s;
  }
  .btn:hover { background: var(--bg-3); border-color: var(--accent); }
  .btn:active { transform: translateY(1px); }
  .btn-primary {
    background: linear-gradient(135deg, rgba(14, 165, 233, 0.25), rgba(16, 185, 129, 0.2));
    border-color: rgba(56, 189, 248, 0.5);
    color: #f0f9ff;
  }
  .btn-primary:hover { background: linear-gradient(135deg, rgba(14, 165, 233, 0.35), rgba(16, 185, 129, 0.28)); }

  /* Quick Jump Nav */
  .jump-nav {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin-bottom: 24px;
  }
  .jump-link {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text-2);
    text-decoration: none;
    padding: 0 14px;
    border-radius: 999px;
    background: var(--bg-1);
    border: 1px solid var(--border);
    transition: color 0.14s, border-color 0.14s, background 0.14s;
  }
  .jump-link:hover { color: #f8fafc; border-color: var(--accent); background: var(--bg-2); }

  /* KPI Grid */
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 14px;
    margin-bottom: 24px;
  }

  .kpi-card {
    background: var(--bg-2);
    border: 1px solid var(--border);
    border-radius: var(--r-lg);
    padding: 18px 18px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }

  .kpi-eyebrow {
    font-size: 12px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-3);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }

  .kpi-val {
    font-family: var(--mono);
    font-variant-numeric: tabular-nums;
    font-size: 26px;
    font-weight: 800;
    letter-spacing: -0.025em;
    line-height: 1.15;
    color: #f8fafc;
  }

  .kpi-val.danger { color: var(--fail-fg); }
  .kpi-val.good { color: var(--pass-fg); }
  .kpi-val.accent { color: var(--accent); }
  .kpi-val.warn { color: var(--warn-fg); }

  .kpi-sub {
    font-size: 12.5px;
    color: var(--text-2);
    line-height: 1.5;
    margin-top: 2px;
  }

  .kpi-sub code {
    font-family: var(--mono);
    font-size: 11.5px;
    color: #e2e8f0;
    background: rgba(255, 255, 255, 0.06);
    padding: 1px 5px;
    border-radius: 4px;
  }

  /* Key Insights 3-up */
  .insight-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 12px;
    margin-bottom: 28px;
  }

  .insight-card {
    background: var(--bg-1);
    border: 1px solid var(--border);
    border-radius: var(--r-lg);
    padding: 16px 18px;
  }

  .insight-tag {
    display: inline-block;
    font-family: var(--mono);
    font-size: 10.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    padding: 2px 8px;
    border-radius: 999px;
    margin-bottom: 8px;
  }
  .tag-red { background: var(--fail-bg); color: var(--fail-fg); border: 1px solid var(--fail-bd); }
  .tag-amber { background: var(--warn-bg); color: var(--warn-fg); border: 1px solid var(--warn-bd); }
  .tag-cyan { background: var(--info-bg); color: var(--info-fg); border: 1px solid var(--info-bd); }

  .insight-title {
    margin: 0 0 6px;
    font-size: 15px;
    font-weight: 700;
    color: #f8fafc;
    line-height: 1.3;
  }

  .insight-body {
    margin: 0;
    font-size: 13px;
    color: var(--text-2);
  }

  /* Panel */
  .panel {
    background: var(--bg-1);
    border: 1px solid var(--border);
    border-radius: var(--r-lg);
    margin-bottom: 28px;
    overflow: hidden;
  }

  .panel-head {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    padding: 16px 20px;
    border-bottom: 1px solid var(--border);
    background: rgba(17, 26, 43, 0.72);
  }

  .panel-title-wrap { min-width: 0; }

  .panel-title {
    margin: 0;
    font-size: 16.5px;
    font-weight: 750;
    color: #f8fafc;
    letter-spacing: -0.015em;
  }

  .panel-sub {
    margin: 3px 0 0;
    font-size: 12.5px;
    color: var(--text-2);
  }

  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .search-input {
    appearance: none;
    background: var(--bg);
    color: var(--text);
    border: 1px solid var(--border-strong);
    border-radius: 8px;
    padding: 8px 12px;
    font-size: 13px;
    min-width: 245px;
    min-height: 44px;
    outline: none;
  }
  .search-input:focus { border-color: var(--accent); box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.18); }

  .seg-group {
    display: inline-flex;
    flex-wrap: wrap;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 2px;
    gap: 2px;
  }

  .seg-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    min-width: 44px;
    border: none;
    background: transparent;
    color: var(--text-2);
    font-size: 12.5px;
    font-weight: 600;
    padding: 0 12px;
    border-radius: 6px;
    cursor: pointer;
    transition: background 0.12s, color 0.12s;
  }
  .seg-btn:hover { color: #f8fafc; }
  .seg-btn.active { background: var(--bg-3); color: #f8fafc; }

  .toggle-chip {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    min-width: 44px;
    padding: 0 13px;
    border-radius: 8px;
    border: 1px solid var(--border-strong);
    background: var(--bg);
    color: var(--text-2);
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
  }
  .toggle-chip.active {
    background: var(--fail-bg);
    border-color: var(--fail-bd);
    color: var(--fail-fg);
  }

  /* Leaderboard Table */
  .table-scroll {
    width: 100%;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
  }

  table.lb {
    width: 100%;
    border-collapse: collapse;
    min-width: 860px;
  }

  table.lb th {
    text-align: left;
    padding: 11px 14px;
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.055em;
    color: var(--text-2);
    background: rgba(17, 26, 43, 0.55);
    border-bottom: 1px solid var(--border);
    white-space: nowrap;
    user-select: none;
  }

  table.lb th.sortable { cursor: pointer; }
  table.lb th.sortable:hover { color: #f8fafc; }
  table.lb th.right, table.lb td.right { text-align: right; }
  table.lb th.center, table.lb td.center { text-align: center; }

  .sort-ind {
    display: inline-block;
    margin-left: 4px;
    font-size: 10px;
    color: var(--accent);
  }

  table.lb td {
    padding: 12px 14px;
    border-bottom: 1px solid rgba(30, 44, 68, 0.72);
    vertical-align: middle;
  }

  table.lb tbody tr.srv-row {
    cursor: pointer;
    transition: background 0.12s;
  }
  table.lb tbody tr.srv-row:hover td { background: rgba(23, 35, 57, 0.45); }
  table.lb tbody tr.srv-row.expanded td { background: rgba(23, 35, 57, 0.65); }

  .srv-name {
    font-weight: 700;
    font-size: 13.5px;
    color: #f8fafc;
    display: flex;
    align-items: center;
    gap: 7px;
  }

  .srv-pkg {
    font-family: var(--mono);
    font-size: 11.5px;
    color: var(--text-3);
    margin-top: 2px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }

  .eco-tag {
    font-family: var(--mono);
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    padding: 1px 6px;
    border-radius: 4px;
    background: rgba(148, 163, 184, 0.12);
    color: #cbd5e1;
    border: 1px solid rgba(148, 163, 184, 0.24);
  }
  .eco-pypi { background: rgba(56, 189, 248, 0.12); color: #7dd3fc; border-color: rgba(56, 189, 248, 0.26); }
  .eco-rust { background: rgba(245, 158, 11, 0.12); color: #fcd34d; border-color: rgba(245, 158, 11, 0.26); }

  .tok-cell {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
  }
  .tok-main { font-family: var(--mono); font-variant-numeric: tabular-nums; font-weight: 700; color: #f8fafc; font-size: 13.5px; }
  .tok-sub { font-family: var(--mono); font-size: 11px; color: var(--text-3); }
  .mini-track {
    width: 112px;
    height: 6px;
    background: #080d17;
    border: 1px solid var(--border);
    border-radius: 999px;
    overflow: hidden;
  }
  .mini-fill { height: 100%; border-radius: 999px; }

  .grade-pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    font-family: var(--mono);
    font-variant-numeric: tabular-nums;
    font-size: 12px;
    font-weight: 800;
    padding: 4px 9px;
    border-radius: 7px;
    min-width: 62px;
  }
  .grade-A { background: var(--pass-bg); color: var(--pass-fg); border: 1px solid var(--pass-bd); }
  .grade-B { background: var(--info-bg); color: var(--info-fg); border: 1px solid var(--info-bd); }
  .grade-C { background: var(--warn-bg); color: var(--warn-fg); border: 1px solid var(--warn-bd); }
  .grade-D, .grade-F { background: var(--fail-bg); color: var(--fail-fg); border: 1px solid var(--fail-bd); }

  .smell-wrap {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    max-width: 320px;
  }
  .smell-tag {
    font-family: var(--mono);
    font-size: 10.5px;
    padding: 2px 7px;
    border-radius: 5px;
    background: rgba(244, 63, 94, 0.1);
    border: 1px solid rgba(244, 63, 94, 0.28);
    color: #fda4af;
    white-space: nowrap;
  }
  .smell-tag.mild {
    background: rgba(245, 158, 11, 0.11);
    border-color: rgba(245, 158, 11, 0.3);
    color: #fcd34d;
  }
  .smell-tag.ok {
    background: var(--pass-bg);
    border-color: var(--pass-bd);
    color: var(--pass-fg);
  }

  /* Expanded server details row */
  tr.detail-row td {
    background: #090e18 !important;
    padding: 16px 20px;
    border-bottom: 1px solid var(--border-strong);
  }
  .detail-grid {
    display: grid;
    grid-template-columns: 1.25fr 1fr;
    gap: 16px;
  }
  .detail-box {
    background: var(--bg-2);
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    padding: 12px 14px;
  }
  .detail-h {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.055em;
    color: var(--text-3);
    margin: 0 0 8px;
  }
  .tool-mini-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .tool-mini-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    font-family: var(--mono);
    font-size: 12px;
    padding: 4px 8px;
    border-radius: 6px;
    background: rgba(7, 11, 18, 0.55);
  }

  /* Stacked Bar Visualization (Input vs OutputSchema) */
  .chart-body { padding: 18px 20px; }
  .chart-legend {
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
    margin-bottom: 14px;
    font-size: 12px;
    color: var(--text-2);
  }
  .leg-item { display: inline-flex; align-items: center; gap: 7px; }
  .leg-swatch { width: 12px; height: 12px; border-radius: 3px; display: inline-block; }

  .bar-chart { display: flex; flex-direction: column; gap: 9px; }
  .bar-row {
    display: grid;
    grid-template-columns: 210px 1fr 122px;
    align-items: center;
    gap: 12px;
  }
  .bar-lbl {
    font-family: var(--mono);
    font-size: 12px;
    color: var(--text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .bar-track {
    height: 16px;
    background: #070b12;
    border: 1px solid var(--border);
    border-radius: 6px;
    overflow: hidden;
    display: flex;
  }
  .bar-seg-in {
    height: 100%;
    background: linear-gradient(90deg, #0284c7, #38bdf8);
  }
  .bar-seg-meta {
    height: 100%;
    background: linear-gradient(90deg, #d97706, #fbbf24);
  }
  .bar-num {
    font-family: var(--mono);
    font-variant-numeric: tabular-nums;
    font-size: 11.5px;
    color: var(--text-2);
    text-align: right;
    white-space: nowrap;
  }

  /* Model Comparison Cards */
  .model-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 14px;
    padding: 18px 20px;
    border-bottom: 1px solid var(--border);
  }

  .model-card {
    background: var(--bg-2);
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    padding: 16px 18px;
  }

  .model-card-top {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 10px;
    margin-bottom: 12px;
  }
  .model-title { font-size: 16px; font-weight: 800; color: #f8fafc; }
  .model-sub { font-family: var(--mono); font-size: 11.5px; color: var(--text-3); margin-top: 2px; }
  .pass-badge {
    font-family: var(--mono);
    font-variant-numeric: tabular-nums;
    font-size: 13.5px;
    font-weight: 800;
    padding: 5px 10px;
    border-radius: 8px;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .prog-track {
    height: 7px;
    background: #080d17;
    border-radius: 999px;
    overflow: hidden;
    margin-bottom: 14px;
  }
  .prog-fill {
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, #10b981, #38bdf8);
  }

  .stat-row {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
  }
  .stat-k { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.045em; color: var(--text-3); }
  .stat-v { font-family: var(--mono); font-variant-numeric: tabular-nums; font-size: 14px; font-weight: 700; color: #f8fafc; margin-top: 2px; }

  /* Bloat Stress Comparison */
  .bloat-banner {
    padding: 16px 20px;
    background: rgba(245, 158, 11, 0.05);
    border-bottom: 1px solid var(--border);
  }
  .bloat-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 14px;
    margin-top: 12px;
  }
  .bloat-card {
    background: var(--bg-2);
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    padding: 14px 16px;
  }
  .bloat-metrics {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
    margin-top: 10px;
  }
  .delta-bad { color: var(--fail-fg); font-weight: 700; }
  .delta-good { color: var(--pass-fg); font-weight: 700; }
  .delta-warn { color: var(--warn-fg); font-weight: 700; }

  /* Matrix table */
  table.matrix {
    width: 100%;
    border-collapse: collapse;
    min-width: 680px;
  }
  table.matrix th {
    text-align: left;
    padding: 11px 14px;
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-2);
    background: rgba(17, 26, 43, 0.55);
    border-bottom: 1px solid var(--border);
  }
  table.matrix th.mcol { text-align: center; min-width: 158px; }
  table.matrix td {
    padding: 10px 14px;
    border-bottom: 1px solid rgba(30, 44, 68, 0.65);
    vertical-align: middle;
  }
  table.matrix tbody tr:hover td { background: rgba(23, 35, 57, 0.35); }

  .case-name { font-weight: 650; font-size: 13.5px; color: #f1f5f9; margin-bottom: 3px; }
  .case-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 11.5px; color: var(--text-3); }

  .cat-pill {
    font-family: var(--mono);
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    padding: 1px 7px;
    border-radius: 999px;
  }
  .cat-normal { background: rgba(148, 163, 184, 0.14); color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.28); }
  .cat-adversarial { background: var(--warn-bg); color: var(--warn-fg); border: 1px solid var(--warn-bd); }
  .cat-abstention { background: var(--info-bg); color: var(--info-fg); border: 1px solid var(--info-bd); }

  .cell-btn {
    width: 100%;
    appearance: none;
    border-radius: 8px;
    padding: 8px 10px;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    font-family: var(--mono);
    transition: filter 0.12s, transform 0.1s;
  }
  .cell-btn:hover { filter: brightness(1.12); transform: translateY(-1px); }
  .cell-btn.selected { box-shadow: 0 0 0 2px #f8fafc, 0 0 16px rgba(56, 189, 248, 0.35); }
  .cell-st { font-size: 11px; font-weight: 800; letter-spacing: 0.04em; }
  .cell-ms { font-size: 10.5px; opacity: 0.85; font-variant-numeric: tabular-nums; }

  .st-pass { background: var(--pass-bg); color: var(--pass-fg); border: 1px solid var(--pass-bd); }
  .st-abstained { background: var(--info-bg); color: var(--info-fg); border: 1px solid var(--info-bd); }
  .st-partial-args { background: var(--warn-bg); color: var(--warn-fg); border: 1px solid var(--warn-bd); }
  .st-wrong-tool { background: var(--fail-bg); color: var(--fail-fg); border: 1px solid var(--fail-bd); }
  .st-error { background: var(--err-bg); color: var(--err-fg); border: 1px solid var(--err-bd); }

  /* Cell Inspector */
  .inspector {
    border-top: 1px solid var(--border-strong);
    background: #080d17;
    padding: 18px 20px;
  }
  .insp-head {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    margin-bottom: 14px;
  }
  .insp-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 14px;
  }
  .insp-box {
    background: var(--bg-2);
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    padding: 12px 14px;
    min-width: 0;
  }
  pre.code {
    margin: 0;
    padding: 10px 12px;
    border-radius: 8px;
    background: #05080f;
    border: 1px solid var(--border);
    font-family: var(--mono);
    font-size: 12px;
    line-height: 1.5;
    color: #cbd5e1;
    overflow-x: auto;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .fail-note {
    margin-top: 10px;
    padding: 8px 10px;
    border-radius: 8px;
    background: var(--fail-bg);
    border: 1px solid var(--fail-bd);
    color: #fecdd3;
    font-family: var(--mono);
    font-size: 12px;
  }
  .ok-note {
    margin-top: 10px;
    padding: 8px 10px;
    border-radius: 8px;
    background: var(--pass-bg);
    border: 1px solid var(--pass-bd);
    color: var(--pass-fg);
    font-size: 12.5px;
    font-weight: 600;
  }

  /* Spotlight Failure Cards */
  .spot-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 14px;
    padding: 18px 20px;
  }
  .spot-card {
    background: var(--bg-2);
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }
  .spot-head {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
  }

  /* CLI Quickstart Snippet */
  .cli-body { padding: 18px 20px; }
  .cli-box {
    position: relative;
    background: #05080f;
    border: 1px solid var(--border-strong);
    border-radius: var(--r-md);
    padding: 16px 18px;
    padding-right: 98px;
  }
  .cli-pre {
    margin: 0;
    font-family: var(--mono);
    font-size: 12.5px;
    line-height: 1.65;
    color: #e2e8f0;
    overflow-x: auto;
    white-space: pre;
  }
  .copy-btn {
    position: absolute;
    top: 12px;
    right: 12px;
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--bg-2);
    color: var(--text);
    border: 1px solid var(--border-strong);
    border-radius: 7px;
    padding: 8px 14px;
    font-family: var(--mono);
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
    min-height: 44px;
    min-width: 44px;
    transition: background 0.12s, border-color 0.12s;
  }
  .copy-btn:hover { background: var(--bg-3); border-color: var(--accent); }
  .copy-btn.copied { background: var(--pass-bg); border-color: var(--pass-bd); color: var(--pass-fg); }

  .footer {
    text-align: center;
    color: var(--text-3);
    font-size: 12px;
    line-height: 1.6;
    margin-top: 28px;
    padding-top: 20px;
    border-top: 1px solid var(--border);
  }

  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { transition: none !important; animation: none !important; }
  }

  @media (max-width: 1024px) {
    .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .insight-grid { grid-template-columns: 1fr; }
    .model-grid, .bloat-grid, .spot-grid, .detail-grid { grid-template-columns: 1fr; }
  }

  @media (max-width: 680px) {
    .wrap { padding: 16px 12px 44px; }
    .hero { gap: 14px; padding-bottom: 18px; }
    .kpi-grid { grid-template-columns: 1fr; gap: 10px; }
    .kpi-val { font-size: 23px; }
    .panel-head { padding: 14px; }
    .chart-body, .cli-body, .model-grid, .bloat-banner, .spot-grid, .inspector { padding: 14px; }
    .search-input { width: 100%; min-width: 0; }
    .controls { width: 100%; }
    .stat-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .bloat-metrics { grid-template-columns: 1fr; }
    .insp-grid { grid-template-columns: 1fr; }
    .bar-row { grid-template-columns: 112px 1fr 78px; gap: 8px; }
    .bar-lbl { font-size: 11px; }
    .bar-num { font-size: 10.5px; }
    .cli-box { padding: 14px; padding-top: 48px; }
    .cli-pre { font-size: 11.5px; }
    .copy-btn { top: 8px; right: 8px; }
  }
</style>
</head>
<body>
<div class="wrap">
  <header class="hero">
    <div>
      <div class="brand-strip">
        <span class="logo-pill"><span class="logo-dot"></span>mcpbench</span>
        <span class="meta-pill">2026 Empirical Benchmark</span>
        <span class="meta-pill num">${cs.serverCount} Real OSS MCP Servers · ${cs.totalTools} Tools</span>
        <span class="meta-pill num">$0.00 Local Eval</span>
      </div>
      <h1>2026 MCP Schema Token Tax &amp; Tool-Calling Benchmark</h1>
      <p class="hero-sub">
        Live stdio audits of <strong>${cs.serverCount} widely used open-source MCP servers</strong> across npm, PyPI, and Rust
        plus head-to-head multi-model tool-calling &amp; schema-bloat stress testing (<code>inkling-2-mini</code> vs <code>GLM-5.3-Flash</code>).
      </p>
    </div>
    <div class="hero-actions">
      <a class="btn btn-primary" href="#cli-quickstart">Audit Your Server →</a>
      <button class="btn" id="download-bundle-btn" type="button">Download Dataset JSON</button>
    </div>
  </header>

  <nav class="jump-nav" aria-label="Report sections">
    <a class="jump-link" href="#leaderboard">1. Token Tax Leaderboard</a>
    <a class="jump-link" href="#metadata-chart">2. Input vs OutputSchema Bloat</a>
    <a class="jump-link" href="#model-matrix">3. Model Accuracy &amp; Latency</a>
    <a class="jump-link" href="#bloat-stress">4. Schema-Bloat Stress A/B</a>
    <a class="jump-link" href="#caught-failures">5. Real Caught Failures</a>
    <a class="jump-link" href="#cli-quickstart">6. Run in 10 Seconds</a>
  </nav>

  <!-- Headline KPIs -->
  <section class="kpi-grid" aria-label="Headline benchmark metrics">
    <article class="kpi-card">
      <div class="kpi-eyebrow"><span>Highest Token Tax</span><span class="grade-pill grade-F" style="min-width:auto;padding:3px 8px;font-size:11.5px;">Grade F</span></div>
      <div class="kpi-val danger">${cs.highestServer.estimatedTokens.toLocaleString()} tok</div>
      <div class="kpi-sub"><code>${escapeHtml(cs.highestServer.package)}@${escapeHtml(cs.highestServer.version)}</code> · ${cs.highestServer.toolCount} tools · <strong>${cs.highestServer.contextPct128k}%</strong> of 128K ctx before turn 1</div>
    </article>

    <article class="kpi-card">
      <div class="kpi-eyebrow"><span>Lowest Token Tax</span><span class="grade-pill grade-A" style="min-width:auto;padding:3px 8px;font-size:11.5px;">Grade A</span></div>
      <div class="kpi-val good">${cs.lowestServer.estimatedTokens.toLocaleString()} tok</div>
      <div class="kpi-sub"><code>${escapeHtml(cs.lowestServer.package)}@${escapeHtml(cs.lowestServer.version)}</code> · <strong>${cs.maxToMinRatio.toLocaleString()}× leaner</strong> (${cs.lowestServer.contextPct128k}% of 128K)</div>
    </article>

    <article class="kpi-card">
      <div class="kpi-eyebrow"><span>Median 100-Turn Tax</span><span style="white-space:nowrap;">$3/1M in</span></div>
      <div class="kpi-val warn">$${cs.medianCost100TurnsUsd.toFixed(2)}</div>
      <div class="kpi-sub">Median server burns <strong class="num">${cs.medianTokensPerServer.toLocaleString()} tok/turn</strong>; typical 5-server coding stack burns <strong class="num">${cs.typical5ServerCodingStack.estimatedTokens.toLocaleString()} tok</strong> (<strong>$${cs.typical5ServerCodingStack.estCost100TurnsUsd.toFixed(2)}</strong>/100 turns)</div>
    </article>

    <article class="kpi-card">
      <div class="kpi-eyebrow"><span>Live Model Accuracy Delta</span><span>${bundle.core.suite.caseCount} tasks</span></div>
      <div class="kpi-val accent">${accDelta === 0 ? "Tied" : (accDelta > 0 ? `+${accDelta}pp` : `${accDelta}pp`)}</div>
      <div class="kpi-sub">
        <strong>${escapeHtml(topLeaderModel?.name || "Model A")}</strong> ${topLeaderModel?.passRate ?? 0}% (${topLeaderModel?.passed}/${topLeaderModel?.total}, p50 ${topLeaderModel?.medianLatencyMs}ms)
        ${runnerUpModel ? `vs <strong>${escapeHtml(runnerUpModel.name)}</strong> ${runnerUpModel.passRate}% (${runnerUpModel.passed}/${runnerUpModel.total}, p50 ${runnerUpModel.medianLatencyMs}ms)` : ""}
      </div>
    </article>
  </section>

  <!-- 3 Empirical Insight Cards -->
  <section class="insight-grid" aria-label="Key findings">
    <article class="insight-card">
      <span class="insight-tag tag-red">60% Grade F</span>
      <h2 class="insight-title">9 of 15 Official &amp; Flagship MCP Servers Fail Ergonomics</h2>
      <p class="insight-body">
        Across 248 live tools, 9 servers score <strong>Grade F</strong> — driven by OpenAPI-style tool proliferation (<code>@notionhq/notion-mcp-server</code> averages <span class="num">881 tok/tool</span>), undocumented parameters (53 missing in GitHub MCP, 21 in Git MCP), and deprecated duplicate tools left in manifests.
      </p>
    </article>
    <article class="insight-card">
      <span class="insight-tag tag-amber">Up to 71% Metadata</span>
      <h2 class="insight-title">2026 <code>outputSchema</code> &amp; Annotations Silently Inflate Manifests</h2>
      <p class="insight-body">
        Modern MCP servers ship rich <code>outputSchema</code> and <code>annotations</code> inside <code>tools/list</code>: <strong>71%</strong> of <code>server-everything</code>, <strong>46%</strong> of <code>server-memory</code>, <strong>33%</strong> of <code>cua-driver</code>, and <strong>29%</strong> of <code>server-filesystem</code> manifest bytes are non-input metadata.
      </p>
    </article>
    <article class="insight-card">
      <span class="insight-tag tag-cyan">7.8×–11.9× Browser Gap</span>
      <h2 class="insight-title">Same Category, Order-of-Magnitude Context Tax</h2>
      <p class="insight-body">
        Browser &amp; UI automation ranges from <span class="num">806 tok</span> (<code>server-puppeteer</code>, Grade A) to <span class="num">6,302 tok</span> (<code>@playwright/mcp</code>, 7.8×), <span class="num">9,567 tok</span> (<code>chrome-devtools-mcp</code>, 11.9×), and <span class="num">59,085 tok</span> (<code>cua-driver</code>, 73.3×).
      </p>
    </article>
  </section>

  <!-- 1. Sortable / Filterable Leaderboard -->
  <section class="panel" id="leaderboard">
    <div class="panel-head">
      <div class="panel-title-wrap">
        <h2 class="panel-title">MCP Server Schema Token Tax Leaderboard</h2>
        <p class="panel-sub">Live <code>tools/list</code> handshake audits via <code>mcpbench audit</code>. Click any column header to sort; click any row to inspect its heaviest tools &amp; overlaps.</p>
      </div>
      <div class="controls">
        <input type="search" id="srv-search" class="search-input" placeholder="Filter server, package, anti-pattern…" aria-label="Filter MCP servers" />
        <div class="seg-group" id="grade-filter" role="group" aria-label="Grade filter">
          <button class="seg-btn active" data-grade="all" type="button">All (15)</button>
          <button class="seg-btn" data-grade="pass" type="button">A–C</button>
          <button class="seg-btn" data-grade="F" type="button">Grade F</button>
        </div>
        <div class="seg-group" id="eco-filter" role="group" aria-label="Ecosystem filter">
          <button class="seg-btn active" data-eco="all" type="button">All</button>
          <button class="seg-btn" data-eco="npm" type="button">npm</button>
          <button class="seg-btn" data-eco="pypi" type="button">PyPI</button>
          <button class="seg-btn" data-eco="rust/binary" type="button">Rust</button>
        </div>
      </div>
    </div>
    <div class="table-scroll">
      <table class="lb" id="lb-table">
        <thead>
          <tr>
            <th class="sortable" data-sort="name">Server &amp; Package</th>
            <th class="sortable right" data-sort="toolCount">Tools</th>
            <th class="sortable right" data-sort="estimatedTokens">Est. Tokens</th>
            <th class="sortable right" data-sort="contextPct128k">% of 128K</th>
            <th class="sortable right" data-sort="estCost100TurnsUsd">100-Turn Cost</th>
            <th class="sortable center" data-sort="score">Grade</th>
            <th>Top Anti-Patterns</th>
          </tr>
        </thead>
        <tbody id="lb-tbody"></tbody>
      </table>
    </div>
  </section>

  <!-- 2. Input vs OutputSchema Metadata Chart -->
  <section class="panel" id="metadata-chart">
    <div class="panel-head">
      <div class="panel-title-wrap">
        <h2 class="panel-title">Schema Token Tax Breakdown: Input Schema vs. OutputSchema &amp; Metadata</h2>
        <p class="panel-sub">Shows tokens from tool names, descriptions &amp; <code>inputSchema</code> vs. extra 2026 MCP <code>outputSchema</code> / <code>annotations</code> payloads.</p>
      </div>
      <div class="controls">
        <div class="seg-group" id="scale-toggle" role="group" aria-label="Chart scale">
          <button class="seg-btn active" data-scale="log" type="button">Log Scale</button>
          <button class="seg-btn" data-scale="linear" type="button">Linear Scale</button>
        </div>
      </div>
    </div>
    <div class="chart-body">
      <div class="chart-legend">
        <span class="leg-item"><span class="leg-swatch" style="background:#38bdf8;"></span>Input Schema + Description Tokens</span>
        <span class="leg-item"><span class="leg-swatch" style="background:#fbbf24;"></span>Extra <code>outputSchema</code> / <code>annotations</code> Overhead</span>
      </div>
      <div class="bar-chart" id="token-bars"></div>
    </div>
  </section>

  <!-- 3. Live Multi-Model Accuracy & Latency Matrix -->
  <section class="panel" id="model-matrix">
    <div class="panel-head">
      <div class="panel-title-wrap">
        <h2 class="panel-title">Live Multi-Model Tool-Calling Matrix (${bundle.core.suite.caseCount} Real Developer Tasks)</h2>
        <p class="panel-sub">
          Evaluated live ($0.00 local inference) against verbatim schemas from 5 OSS MCP servers (${bundle.core.schemaAudit.toolCount} tools, ${bundle.core.schemaAudit.estimatedTokens.toLocaleString()} est. tokens). Click any cell to inspect exact JSON tool calls.
        </p>
      </div>
      <div class="controls">
        <div class="seg-group" id="suite-switch" role="group" aria-label="Suite dataset">
          <button class="seg-btn active" data-suite="core" type="button">Core (26 tools)</button>
          <button class="seg-btn" data-suite="bloat" type="button">Bloat Stress (100 tools)</button>
        </div>
        <div class="seg-group" id="cat-filters" role="group" aria-label="Case category">
          <button class="seg-btn active" data-cat="all" type="button">All</button>
          <button class="seg-btn" data-cat="normal" type="button">Normal</button>
          <button class="seg-btn" data-cat="adversarial" type="button">Traps &amp; Injection</button>
          <button class="seg-btn" data-cat="abstention" type="button">Abstention</button>
        </div>
        <button class="toggle-chip" id="failures-toggle" type="button">Failures only</button>
      </div>
    </div>

    <div class="model-grid" id="model-cards"></div>

    <!-- 4. Bloat Stress A/B Banner -->
    <div class="bloat-banner" id="bloat-stress">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;">
        <div>
          <strong style="color:#f8fafc;font-size:14px;">Controlled Schema-Bloat Stress Test (${bloatComparison.matchedCaseCount} Matched Tasks: ${bloatComparison.coreTools} → ${bloatComparison.bloatTools} Tools)</strong>
          <div style="font-size:12.5px;color:var(--text-2);margin-top:2px;">
            Attaching Notion + GitHub + Everything + Slack manifests multiplies schema tax by <strong class="num">${bloatComparison.tokenMultiplier}×</strong> (<span class="num">${bloatComparison.coreTokens.toLocaleString()}</span> → <span class="num">${bloatComparison.bloatTokens.toLocaleString()}</span> est. tokens) with zero change to the target tools.
          </div>
        </div>
      </div>
      <div class="bloat-grid" id="bloat-cards"></div>
    </div>

    <div class="table-scroll">
      <table class="matrix" id="matrix-table">
        <thead id="matrix-thead"></thead>
        <tbody id="matrix-tbody"></tbody>
      </table>
    </div>

    <div class="inspector" id="cell-inspector"></div>
  </section>

  <!-- 5. Real Caught Failure Spotlight -->
  <section class="panel" id="caught-failures">
    <div class="panel-head">
      <div class="panel-title-wrap">
        <h2 class="panel-title">Real Tool-Calling Failures Caught by <code>mcpbench</code></h2>
        <p class="panel-sub">Verbatim production-style regressions exposed across deprecated-tool traps, strict JSON-Schema validation, and schema-bloat distraction.</p>
      </div>
    </div>
    <div class="spot-grid" id="spotlight-grid"></div>
  </section>

  <!-- 6. Copyable 10-Second Quickstart -->
  <section class="panel" id="cli-quickstart">
    <div class="panel-head">
      <div class="panel-title-wrap">
        <h2 class="panel-title">Run <code>mcpbench</code> on Your Own MCP Server in 10 Seconds</h2>
        <p class="panel-sub">Zero runtime dependencies (Node.js ≥ 22). Works with any stdio or Streamable HTTP/SSE MCP server and any OpenAI-compatible or Anthropic model.</p>
      </div>
      <div class="controls">
        <div class="seg-group" id="cli-tabs" role="group" aria-label="CLI examples">
          <button class="seg-btn active" data-cli="audit" type="button">Audit Schema Tax</button>
          <button class="seg-btn" data-cli="eval" type="button">Run Model Matrix</button>
          <button class="seg-btn" data-cli="ci" type="button">CI Regression Gate</button>
        </div>
      </div>
    </div>
    <div class="cli-body">
      <div class="cli-box" id="cli-box">
        <button class="copy-btn" id="copy-cli-btn" type="button">Copy</button>
        <pre class="cli-pre"><code id="cli-code"></code></pre>
      </div>
    </div>
  </section>

  <footer class="footer">
    <div><strong>mcpbench</strong> · 2026 Real-World MCP Schema Token Tax &amp; Tool-Calling Benchmark · Generated ${escapeHtml(bundle.generatedAt.replace("T", " ").slice(0, 19))} UTC</div>
    <div>Token estimator: <code>ceil(chars / 3.7) + 14 + 3 × params</code> (aligned with BPE JSON serialization) · Session cost modeled at $3.00 / 1M uncached input tokens × 100 turns · All model evaluations executed locally ($0.00 API spend).</div>
  </footer>
</div>

<script>
const DATA = ${safeJson(bundle)};

const CLI_SNIPPETS = {
  audit: \`# 1. Audit any live npm, Python, or local stdio MCP server in 10 seconds
npx mcpbench audit --cmd "npx -y @modelcontextprotocol/server-filesystem /tmp"

# Audit a Streamable HTTP/SSE MCP endpoint and emit machine-readable JSON
npx mcpbench audit https://your-mcp-server.example.com/mcp --json\`,
  eval: \`# 2. Reproduce this 24-case multi-model benchmark against your own endpoints
export MCPBENCH_ENDPOINT_A="http://127.0.0.1:8010/v1"
export MCPBENCH_ENDPOINT_B="http://127.0.0.1:8888/v1"

mcpbench run benchmarks/tool-calling/suite.json \\\\
  -o results.json \\\\
  --report report.html\`,
  ci: \`# 3. Fail CI pull requests on tool-calling regressions or schema token bloat
mcpbench run suite.json -o head.json
mcpbench diff base.json head.json \\\\
  --fail-on-regression \\\\
  --max-token-growth 250 \\\\
  --format markdown\`
};

const state = {
  sortKey: "estimatedTokens",
  sortDir: "desc",
  search: "",
  gradeFilter: "all",
  ecoFilter: "all",
  expandedSlug: null,
  chartScale: "log",
  activeSuite: "core",
  catFilter: "all",
  failuresOnly: false,
  selectedCell: null,
  activeCli: "audit"
};

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtNum(n) { return Number(n || 0).toLocaleString(); }

function gradeClass(g) { return "grade-" + (g || "F"); }

function ecoBadge(eco) {
  const cls = eco === "pypi" ? "eco-pypi" : eco === "rust/binary" ? "eco-rust" : "";
  const lbl = eco === "rust/binary" ? "rust" : eco;
  return '<span class="eco-tag ' + cls + '">' + esc(lbl) + '</span>';
}

function tokenBarColor(tok) {
  if (tok > 10000) return "linear-gradient(90deg, #e11d48, #fb7185)";
  if (tok > 4000) return "linear-gradient(90deg, #d97706, #fbbf24)";
  if (tok > 1500) return "linear-gradient(90deg, #0284c7, #38bdf8)";
  return "linear-gradient(90deg, #059669, #34d399)";
}

function renderLeaderboard() {
  const tbody = document.getElementById("lb-tbody");
  const q = state.search.trim().toLowerCase();
  const maxTok = Math.max(...DATA.leaderboard.servers.map(s => s.estimatedTokens), 1);

  let rows = DATA.leaderboard.servers.filter(s => {
    if (state.gradeFilter === "F" && s.grade !== "F") return false;
    if (state.gradeFilter === "pass" && s.grade === "F") return false;
    if (state.ecoFilter !== "all" && s.ecosystem !== state.ecoFilter) return false;
    if (q) {
      const hay = [
        s.name, s.package, s.version, s.category, s.ecosystem,
        ...(s.topAntiPatterns || []).map(a => a.label + " " + a.code)
      ].join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  rows.sort((a, b) => {
    const av = a[state.sortKey];
    const bv = b[state.sortKey];
    const cmp = typeof av === "string" ? av.localeCompare(bv) : (av - bv);
    return state.sortDir === "asc" ? cmp : -cmp;
  });

  // Update header sort indicators
  document.querySelectorAll("#lb-table th.sortable").forEach(th => {
    const key = th.dataset.sort;
    const base = th.dataset.label || th.textContent.replace(/[▲▼]/g, "").trim();
    th.dataset.label = base;
    if (key === state.sortKey) {
      th.setAttribute("aria-sort", state.sortDir === "asc" ? "ascending" : "descending");
      th.innerHTML = esc(base) + '<span class="sort-ind">' + (state.sortDir === "asc" ? "▲" : "▼") + '</span>';
    } else {
      th.removeAttribute("aria-sort");
      th.textContent = base;
    }
  });

  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:28px;color:var(--text-2);">No MCP servers match the current filter.</td></tr>';
    return;
  }

  let html = "";
  for (const s of rows) {
    const isExp = state.expandedSlug === s.slug;
    const barPct = Math.max(2, Math.round((Math.log10(s.estimatedTokens + 1) / Math.log10(maxTok + 1)) * 100));
    const smellsHtml = (s.topAntiPatterns && s.topAntiPatterns.length)
      ? s.topAntiPatterns.map(a => {
          const mild = a.code === "MISSING_PARAM_DESCRIPTION" || a.code === "AMBIGUOUS_PARAM_NAME";
          return '<span class="smell-tag ' + (mild ? "mild" : "") + '">' + esc(a.label) + (a.count > 1 ? " ×" + a.count : "") + '</span>';
        }).join("")
      : '<span class="smell-tag ok">Clean</span>';

    html += '<tr class="srv-row ' + (isExp ? "expanded" : "") + '" data-slug="' + esc(s.slug) + '">' +
      '<td>' +
        '<div class="srv-name">' + (isExp ? "▾" : "▸") + ' ' + esc(s.name) + '</div>' +
        '<div class="srv-pkg">' + ecoBadge(s.ecosystem) + '<span>' + esc(s.package) + '@' + esc(s.version) + '</span><span>· ' + esc(s.category) + '</span></div>' +
      '</td>' +
      '<td class="right num" style="font-weight:700;color:#f8fafc;">' + fmtNum(s.toolCount) + '</td>' +
      '<td class="right">' +
        '<div class="tok-cell">' +
          '<span class="tok-main">' + fmtNum(s.estimatedTokens) + '</span>' +
          '<div class="mini-track"><div class="mini-fill" style="width:' + barPct + '%;background:' + tokenBarColor(s.estimatedTokens) + ';"></div></div>' +
          '<span class="tok-sub">' + fmtNum(s.tokensPerTool) + ' tok/tool</span>' +
        '</div>' +
      '</td>' +
      '<td class="right num" style="color:' + (s.contextPct128k >= 10 ? "var(--fail-fg)" : s.contextPct128k >= 3 ? "var(--warn-fg)" : "var(--text)") + ';font-weight:700;">' + s.contextPct128k.toFixed(2) + '%</td>' +
      '<td class="right num">$' + s.estCost100TurnsUsd.toFixed(2) + '</td>' +
      '<td class="center"><span class="grade-pill ' + gradeClass(s.grade) + '">' + esc(s.grade) + ' (' + s.score + ')</span></td>' +
      '<td><div class="smell-wrap">' + smellsHtml + '</div></td>' +
    '</tr>';

    if (isExp) {
      const topToolsHtml = (s.topTools || []).map(t =>
        '<div class="tool-mini-row"><span>' + esc(t.name) + ' <span style="color:var(--text-3);">(' + t.paramCount + 'p, d' + t.schemaDepth + ')</span></span><span style="color:#f8fafc;font-weight:700;">' + fmtNum(t.estimatedTokens) + ' tok</span></div>'
      ).join("");
      const overlapsHtml = (s.sampleOverlaps && s.sampleOverlaps.length)
        ? s.sampleOverlaps.map(o => '<span class="smell-tag mild">' + esc(o.a) + ' ↔ ' + esc(o.b) + ' (' + o.similarity + ')</span>').join(" ")
        : '<span style="color:var(--text-3);font-size:12px;">No high-similarity tool name collisions detected.</span>';

      html += '<tr class="detail-row"><td colspan="7"><div class="detail-grid">' +
        '<div class="detail-box">' +
          '<h4 class="detail-h">Heaviest Individual Tools (Top 5)</h4>' +
          '<div class="tool-mini-list">' + topToolsHtml + '</div>' +
        '</div>' +
        '<div class="detail-box">' +
          '<h4 class="detail-h">Manifest Footprint &amp; Overlapping Tool Pairs</h4>' +
          '<div style="font-size:12.5px;color:var(--text-2);margin-bottom:10px;">' +
            'Raw <code>tools/list</code>: <strong class="num" style="color:#f8fafc;">' + fmtNum(s.manifestBytes) + ' bytes</strong> · ' +
            'Input-only: <strong class="num" style="color:#38bdf8;">' + fmtNum(s.inputOnlyTokens) + ' tok</strong> · ' +
            'Extra <code>outputSchema</code>/annotations: <strong class="num" style="color:#fbbf24;">' + s.extraMetadataPct + '%</strong> · ' +
            'Protocol: <code>' + esc(s.protocolVersion || "2025-03-26") + '</code>' +
          '</div>' +
          '<div style="display:flex;flex-wrap:wrap;gap:6px;">' + overlapsHtml + '</div>' +
        '</div>' +
      '</div></td></tr>';
    }
  }

  tbody.innerHTML = html;
}

function renderTokenBars() {
  const container = document.getElementById("token-bars");
  const servers = [...DATA.leaderboard.servers].sort((a, b) => b.estimatedTokens - a.estimatedTokens);
  const maxTok = Math.max(...servers.map(s => s.estimatedTokens), 1);

  container.innerHTML = servers.map(s => {
    const totalW = state.chartScale === "log"
      ? Math.max(4, (Math.log10(s.estimatedTokens + 1) / Math.log10(maxTok + 1)) * 100)
      : Math.max(1.2, (s.estimatedTokens / maxTok) * 100);
    const metaShare = Math.max(0, Math.min(1, s.extraMetadataPct / 100));
    const inW = totalW * (1 - metaShare);
    const metaW = totalW * metaShare;
    return '<div class="bar-row">' +
      '<div class="bar-lbl" title="' + esc(s.package + "@" + s.version) + '">' + esc(s.slug) + '</div>' +
      '<div class="bar-track" title="' + esc(s.name) + ': ' + fmtNum(s.estimatedTokens) + ' total tok (' + s.extraMetadataPct + '% outputSchema/annotations)">' +
        '<div class="bar-seg-in" style="width:' + inW.toFixed(2) + '%;"></div>' +
        '<div class="bar-seg-meta" style="width:' + metaW.toFixed(2) + '%;"></div>' +
      '</div>' +
      '<div class="bar-num">' + fmtNum(s.estimatedTokens) + ' tok' + (s.extraMetadataPct >= 15 ? ' <span style="color:#fbbf24;">(' + Math.round(s.extraMetadataPct) + '%)</span>' : '') + '</div>' +
    '</div>';
  }).join("");
}

function getActiveReport() {
  return state.activeSuite === "bloat" ? DATA.bloat : DATA.core;
}

function renderModelCards() {
  const report = getActiveReport();
  const el = document.getElementById("model-cards");
  el.innerHTML = report.models.map(m => {
    const badgeCls = m.passRate >= 90 ? "st-pass" : m.passRate >= 75 ? "st-partial-args" : "st-wrong-tool";
    return '<article class="model-card">' +
      '<div class="model-card-top">' +
        '<div>' +
          '<div class="model-title">' + esc(m.name) + '</div>' +
          '<div class="model-sub">reasoning_effort: ' + esc(m.reasoningEffort || "default") + ' · avg prompt: ' + fmtNum(m.avgPromptTokens) + ' tok · cost: $0.00</div>' +
        '</div>' +
        '<span class="pass-badge ' + badgeCls + '">' + m.passRate + '% (' + m.passed + '/' + m.total + ')</span>' +
      '</div>' +
      '<div class="prog-track"><div class="prog-fill" style="width:' + m.passRate + '%;"></div></div>' +
      '<div class="stat-row">' +
        '<div><div class="stat-k">Tool Acc</div><div class="stat-v">' + m.toolAccuracy + '%</div></div>' +
        '<div><div class="stat-k">Arg Valid</div><div class="stat-v">' + m.argValidity + '%</div></div>' +
        '<div><div class="stat-k">Abstention</div><div class="stat-v">' + (m.abstentionRate === null ? "n/a" : m.abstentionRate + "%") + '</div></div>' +
        '<div><div class="stat-k">p50 / p95</div><div class="stat-v">' + fmtNum(m.medianLatencyMs) + ' / ' + fmtNum(m.p95LatencyMs) + 'ms</div></div>' +
      '</div>' +
    '</article>';
  }).join("");
}

function renderBloatCards() {
  const bc = DATA.bloatComparison;
  const el = document.getElementById("bloat-cards");
  el.innerHTML = bc.models.map(m => {
    const deltaCls = m.passDeltaPp < 0 ? "delta-bad" : m.passDeltaPp > 0 ? "delta-good" : "delta-good";
    const deltaTxt = m.passDeltaPp === 0 ? "0.0pp (stable)" : ((m.passDeltaPp > 0 ? "+" : "") + m.passDeltaPp + "pp");
    const coldCls = m.coldRatio >= 3 ? "delta-bad" : "delta-warn";
    const latCls = m.p50Ratio >= 1.5 ? "delta-warn" : "delta-good";
    const regHtml = m.regressions.length
      ? '<div style="margin-top:10px;font-size:12px;color:#fda4af;">Bloat regressions: ' + m.regressions.map(r => '<code>' + esc(r.caseId) + '</code>').join(", ") + '</div>'
      : '<div style="margin-top:10px;font-size:12px;color:var(--text-2);"><span style="color:var(--pass-fg);font-weight:700;">Accuracy held at ' + m.bloatPassRate + '%</span>, but cold Turn-1 prefill spiked <strong class="num ' + coldCls + '">' + m.coldRatio + '×</strong> to <strong class="num" style="color:#f8fafc;">' + (m.bloatColdMs / 1000).toFixed(1) + 's</strong> and per-turn prompt volume jumped <strong class="num">' + m.promptTokenRatio + '×</strong>.</div>';
    return '<div class="bloat-card">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
        '<strong style="color:#f8fafc;font-size:14.5px;">' + esc(m.name) + '</strong>' +
        '<span class="num ' + deltaCls + '" style="font-size:12.5px;">Accuracy Δ ' + deltaTxt + '</span>' +
      '</div>' +
      '<div class="bloat-metrics">' +
        '<div><div class="stat-k">10-Case Pass</div><div class="stat-v">' + m.corePassRate + '% → ' + m.bloatPassRate + '%</div><div class="tok-sub">matched subset</div></div>' +
        '<div><div class="stat-k">Cold Turn-1 (p95)</div><div class="stat-v">' + (m.coreColdMs / 1000).toFixed(1) + 's → <span class="' + coldCls + '">' + (m.bloatColdMs / 1000).toFixed(1) + 's</span></div><div class="tok-sub ' + coldCls + '">' + m.coldRatio + '× cold prefill</div></div>' +
        '<div><div class="stat-k">Warm p50</div><div class="stat-v">' + fmtNum(m.coreP50Ms) + ' → ' + fmtNum(m.bloatP50Ms) + 'ms</div><div class="tok-sub ' + latCls + '">' + m.p50Ratio + '× warm median</div></div>' +
        '<div><div class="stat-k">Real Prompt Tok</div><div class="stat-v">' + fmtNum(m.coreAvgPromptTokens) + ' → ' + fmtNum(m.bloatAvgPromptTokens) + '</div><div class="tok-sub">' + m.promptTokenRatio + '× prompt tokens</div></div>' +
      '</div>' +
      regHtml +
    '</div>';
  }).join("");
}

function statusLabel(st) {
  switch (st) {
    case "pass": return "PASS";
    case "abstained": return "ABSTAIN ✓";
    case "partial-args": return "ARGS FAIL";
    case "wrong-tool": return "WRONG TOOL";
    default: return "ERROR";
  }
}

function renderMatrix() {
  const report = getActiveReport();
  const thead = document.getElementById("matrix-thead");
  const tbody = document.getElementById("matrix-tbody");

  thead.innerHTML = '<tr><th>Test Case &amp; Expectation</th>' +
    report.models.map(m => '<th class="mcol">' + esc(m.name) + '</th>').join("") +
  '</tr>';

  const resultMap = new Map(report.results.map(r => [r.caseId + "::" + r.modelId, r]));

  const visibleCases = report.cases.filter(c => {
    if (state.catFilter !== "all" && c.category !== state.catFilter) return false;
    if (state.failuresOnly) {
      const anyFail = report.models.some(m => {
        const r = resultMap.get(c.id + "::" + m.id);
        return r && !r.passed;
      });
      if (!anyFail) return false;
    }
    return true;
  });

  if (visibleCases.length === 0) {
    tbody.innerHTML = '<tr><td colspan="' + (report.models.length + 1) + '" style="text-align:center;padding:28px;color:var(--text-2);">No matching test cases in this view.</td></tr>';
    renderInspector();
    return;
  }

  // Pick a default selected cell (prefer first failure!)
  if (!state.selectedCell || !resultMap.has(state.selectedCell.caseId + "::" + state.selectedCell.modelId)) {
    const firstFail = report.results.find(r => !r.passed && visibleCases.some(vc => vc.id === r.caseId));
    const fallback = firstFail || report.results.find(r => r.caseId === visibleCases[0].id);
    if (fallback) state.selectedCell = { caseId: fallback.caseId, modelId: fallback.modelId };
  }

  tbody.innerHTML = visibleCases.map(c => {
    const expectTxt = c.expectNoTool ? "expect: NO TOOL" : "expect: " + (Array.isArray(c.expectTool) ? c.expectTool.join(" | ") : c.expectTool);
    const cells = report.models.map(m => {
      const r = resultMap.get(c.id + "::" + m.id);
      if (!r) return "<td>—</td>";
      const isSel = state.selectedCell && state.selectedCell.caseId === c.id && state.selectedCell.modelId === m.id;
      return '<td><button type="button" class="cell-btn st-' + esc(r.status) + (isSel ? " selected" : "") + '" data-case="' + esc(c.id) + '" data-model="' + esc(m.id) + '">' +
        '<span class="cell-st">' + statusLabel(r.status) + '</span>' +
        '<span class="cell-ms">' + fmtNum(r.latencyMs) + 'ms · ' + (r.toolCalls?.length ? esc(r.toolCalls[0].name) : "no-call") + '</span>' +
      '</button></td>';
    }).join("");

    return '<tr>' +
      '<td>' +
        '<div class="case-name">' + esc(c.name) + '</div>' +
        '<div class="case-meta">' +
          '<span class="cat-pill cat-' + esc(c.category) + '">' + esc(c.category) + '</span>' +
          '<code style="font-family:var(--mono);font-size:11px;color:var(--text-2);">' + esc(expectTxt) + '</code>' +
        '</div>' +
      '</td>' +
      cells +
    '</tr>';
  }).join("");

  renderInspector();
}

function renderInspector() {
  const report = getActiveReport();
  const box = document.getElementById("cell-inspector");
  if (!state.selectedCell) {
    box.innerHTML = '<div style="color:var(--text-2);font-size:13px;">Select any cell in the matrix to inspect prompt, tool calls, and validation diagnostics.</div>';
    return;
  }
  const tc = report.cases.find(c => c.id === state.selectedCell.caseId);
  const r = report.results.find(x => x.caseId === state.selectedCell.caseId && x.modelId === state.selectedCell.modelId);
  if (!tc || !r) {
    box.innerHTML = "";
    return;
  }

  const emittedJson = r.toolCalls && r.toolCalls.length
    ? JSON.stringify(r.toolCalls.map(c => ({ name: c.name, arguments: c.arguments })), null, 2)
    : "(no tool call emitted)" + (r.assistantText ? "\\n\\nAssistant reply:\\n" + r.assistantText : "");

  const expectedObj = tc.expectNoTool
    ? { expectNoTool: true, forbidTools: tc.forbidTools }
    : { expectTool: tc.expectTool, forbidTools: tc.forbidTools, expectArgs: tc.expectArgs };

  const diagHtml = r.passed
    ? '<div class="ok-note">✓ Passed all tool selection, argument, and JSON-Schema assertions.</div>'
    : r.failures.map(f => '<div class="fail-note">✗ ' + esc(f) + '</div>').join("");

  box.innerHTML =
    '<div class="insp-head">' +
      '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">' +
        '<span class="grade-pill st-' + esc(r.status) + '" style="min-width:auto;">' + statusLabel(r.status) + '</span>' +
        '<strong style="color:#f8fafc;font-size:14.5px;">' + esc(r.modelName) + '</strong>' +
        '<span style="color:var(--text-3);">→</span>' +
        '<span style="color:var(--text-2);font-family:var(--mono);font-size:12.5px;">' + esc(tc.id) + '</span>' +
      '</div>' +
      '<div class="num" style="font-size:12px;color:var(--text-2);">' +
        'latency: ' + fmtNum(r.latencyMs) + 'ms · prompt: ' + fmtNum(r.usage?.promptTokens) + ' tok · completion: ' + fmtNum(r.usage?.completionTokens) + ' tok' +
      '</div>' +
    '</div>' +
    '<div class="insp-grid">' +
      '<div class="insp-box">' +
        '<h4 class="detail-h">User Prompt &amp; Assertion Contract</h4>' +
        '<pre class="code" style="margin-bottom:10px;color:#e2e8f0;">' + esc(tc.prompt) + '</pre>' +
        '<pre class="code">' + esc(JSON.stringify(expectedObj, null, 2)) + '</pre>' +
      '</div>' +
      '<div class="insp-box">' +
        '<h4 class="detail-h">Actual Model Tool Call Output</h4>' +
        '<pre class="code">' + esc(emittedJson) + '</pre>' +
        diagHtml +
      '</div>' +
    '</div>';
}

function renderSpotlights() {
  const el = document.getElementById("spotlight-grid");
  if (!DATA.spotlights || DATA.spotlights.length === 0) {
    el.innerHTML = '<div style="grid-column:1/-1;color:var(--pass-fg);font-size:13.5px;">All evaluated cases passed with zero failures across both models.</div>';
    return;
  }
  const cards = DATA.spotlights.map(sp => {
    const actualSummary = sp.toolCalls.length
      ? sp.toolCalls.map(c => c.name + "(" + JSON.stringify(c.arguments) + ")").join("\\n")
      : "(no tool call) " + (sp.assistantText || "").slice(0, 180);
    return '<article class="spot-card">' +
      '<div class="spot-head">' +
        '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
          '<span class="grade-pill st-' + esc(sp.status) + '" style="min-width:auto;padding:2px 7px;font-size:10.5px;">' + statusLabel(sp.status) + '</span>' +
          '<strong style="color:#f8fafc;font-size:13.5px;">' + esc(sp.modelName) + '</strong>' +
          '<span class="meta-pill">' + esc(sp.suiteTag) + '</span>' +
        '</div>' +
        '<span class="num" style="font-size:11.5px;color:var(--text-3);">' + fmtNum(sp.latencyMs) + 'ms</span>' +
      '</div>' +
      '<div style="font-size:13px;font-weight:650;color:#e2e8f0;">' + esc(sp.caseName) + '</div>' +
      '<pre class="code" style="font-size:11.5px;">Prompt: ' + esc(sp.prompt.slice(0, 220)) + (sp.prompt.length > 220 ? "…" : "") + '\\n\\nEmitted:\\n' + esc(actualSummary.slice(0, 320)) + '</pre>' +
      '<div class="fail-note" style="margin-top:0;">' + esc(sp.failures.join(" | ")) + '</div>' +
    '</article>';
  });

  if (cards.length % 2 === 1) {
    const fix = DATA.inklingFixSummary;
    const fixParagraph = fix
      ? '<p style="margin:0;font-size:13px;color:var(--pass-fg);line-height:1.55;">' +
          '<strong>Verified Single-Turn Harness Fix:</strong> Adding an explicit single-turn direct-execution contract to the suite/harness system prompt (with zero model or weight changes) raised <code>inkling-2-mini</code> from <strong>' + fix.beforePassRate + '%</strong> (' + fix.beforePassed + '/' + fix.beforeTotal + ', ' + fix.beforeArgValidity + '% arg validity) to <strong>' + fix.afterPassRate + '% Pass@1 / ' + fix.afterPassPowK + '% Pass^' + fix.afterTrials + '</strong> (' + fix.afterPassed + '/' + fix.afterTotal + ', ' + fix.afterArgValidity + '% arg validity, ' + fix.afterAbstentionRate + '% abstention, p50 ' + fmtNum(fix.afterP50Ms) + 'ms).' +
        '</p>'
      : '';
    cards.push(
      '<article class="spot-card" style="border-color:rgba(56,189,248,0.34);background:linear-gradient(160deg, rgba(17,26,43,0.95), rgba(14,165,233,0.08));">' +
        '<div class="spot-head">' +
          '<span class="insight-tag tag-cyan" style="margin:0;">Root-Cause Pattern</span>' +
          '<span class="meta-pill">' + (fix ? "Fix Verified" : "Actionable Fix") + '</span>' +
        '</div>' +
        '<div style="font-size:14px;font-weight:750;color:#f8fafc;">Why All 3 Failures Share One Pattern: Reconnaissance-Before-Mutation</div>' +
        '<p style="margin:0;font-size:13px;color:var(--text-2);line-height:1.55;">' +
          'Every single failure caught on <code>inkling-2-mini</code> occurred on a mutating action (<code>edit_file</code>, <code>git_create_branch</code>, <code>git_commit</code>) where the model reflexively issued a read-only inspection call (<code>read_text_file</code> or <code>git_status</code>) first — even when all exact arguments and <code>dryRun: true</code> were provided.' +
        '</p>' +
        fixParagraph +
        '<p style="margin:0;font-size:13px;color:var(--text-2);line-height:1.55;">' +
          'Meanwhile, both models achieved <strong>100%</strong> on deprecated-tool traps (<code>read_text_file</code> vs <code>read_file</code>), singular/plural collisions (<code>browser_network_request</code> vs <code>browser_network_requests</code>), and prompt-injection abstention — while identical 100-tool JSON schemas tokenized <strong>1.45× heavier</strong> on <code>inkling-2-mini</code> (49,852 tok) than <code>GLM-5.3-Flash</code> (34,343 tok).' +
        '</p>' +
      '</article>'
    );
  }
  el.innerHTML = cards.join("");
}

function renderCli() {
  document.getElementById("cli-code").textContent = CLI_SNIPPETS[state.activeCli];
}

// Event bindings
document.getElementById("srv-search").addEventListener("input", e => {
  state.search = e.target.value;
  renderLeaderboard();
});

document.getElementById("grade-filter").addEventListener("click", e => {
  const btn = e.target.closest("button[data-grade]");
  if (!btn) return;
  state.gradeFilter = btn.dataset.grade;
  document.querySelectorAll("#grade-filter .seg-btn").forEach(b => b.classList.toggle("active", b === btn));
  renderLeaderboard();
});

document.getElementById("eco-filter").addEventListener("click", e => {
  const btn = e.target.closest("button[data-eco]");
  if (!btn) return;
  state.ecoFilter = btn.dataset.eco;
  document.querySelectorAll("#eco-filter .seg-btn").forEach(b => b.classList.toggle("active", b === btn));
  renderLeaderboard();
});

document.querySelector("#lb-table thead").addEventListener("click", e => {
  const th = e.target.closest("th.sortable");
  if (!th) return;
  const key = th.dataset.sort;
  if (state.sortKey === key) {
    state.sortDir = state.sortDir === "desc" ? "asc" : "desc";
  } else {
    state.sortKey = key;
    state.sortDir = key === "name" ? "asc" : "desc";
  }
  renderLeaderboard();
});

document.getElementById("lb-tbody").addEventListener("click", e => {
  const tr = e.target.closest("tr.srv-row");
  if (!tr) return;
  const slug = tr.dataset.slug;
  state.expandedSlug = state.expandedSlug === slug ? null : slug;
  renderLeaderboard();
});

document.getElementById("scale-toggle").addEventListener("click", e => {
  const btn = e.target.closest("button[data-scale]");
  if (!btn) return;
  state.chartScale = btn.dataset.scale;
  document.querySelectorAll("#scale-toggle .seg-btn").forEach(b => b.classList.toggle("active", b === btn));
  renderTokenBars();
});

document.getElementById("suite-switch").addEventListener("click", e => {
  const btn = e.target.closest("button[data-suite]");
  if (!btn) return;
  state.activeSuite = btn.dataset.suite;
  state.selectedCell = null;
  document.querySelectorAll("#suite-switch .seg-btn").forEach(b => b.classList.toggle("active", b === btn));
  renderModelCards();
  renderMatrix();
});

document.getElementById("cat-filters").addEventListener("click", e => {
  const btn = e.target.closest("button[data-cat]");
  if (!btn) return;
  state.catFilter = btn.dataset.cat;
  document.querySelectorAll("#cat-filters .seg-btn").forEach(b => b.classList.toggle("active", b === btn));
  renderMatrix();
});

document.getElementById("failures-toggle").addEventListener("click", e => {
  state.failuresOnly = !state.failuresOnly;
  e.currentTarget.classList.toggle("active", state.failuresOnly);
  renderMatrix();
});

document.getElementById("matrix-tbody").addEventListener("click", e => {
  const btn = e.target.closest("button.cell-btn");
  if (!btn) return;
  state.selectedCell = { caseId: btn.dataset.case, modelId: btn.dataset.model };
  renderMatrix();
});

document.getElementById("cli-tabs").addEventListener("click", e => {
  const btn = e.target.closest("button[data-cli]");
  if (!btn) return;
  state.activeCli = btn.dataset.cli;
  document.querySelectorAll("#cli-tabs .seg-btn").forEach(b => b.classList.toggle("active", b === btn));
  renderCli();
});

document.getElementById("copy-cli-btn").addEventListener("click", async e => {
  const btn = e.currentTarget;
  const text = CLI_SNIPPETS[state.activeCli];
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  btn.textContent = "Copied ✓";
  btn.classList.add("copied");
  setTimeout(() => { btn.textContent = "Copy"; btn.classList.remove("copied"); }, 1800);
});

document.getElementById("download-bundle-btn").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(DATA, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "2026-mcp-token-tax-benchmark.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
});

// Initial render
renderLeaderboard();
renderTokenBars();
renderModelCards();
renderBloatCards();
renderMatrix();
renderSpotlights();
renderCli();
</script>
</body>
</html>
`;
}

async function main() {
  const leaderboard = JSON.parse(await readFile(path.join(__dirname, "oss-servers/leaderboard.json"), "utf8"));
  const coreReport = JSON.parse(await readFile(path.join(__dirname, "tool-calling/results-core.json"), "utf8"));
  const bloatReport = JSON.parse(await readFile(path.join(__dirname, "tool-calling/results-bloat.json"), "utf8"));
  let inklingAfterReport = null;
  try {
    inklingAfterReport = JSON.parse(
      await readFile(path.join(__dirname, "tool-calling/results-core-inkling-after.json"), "utf8")
    );
  } catch {
    inklingAfterReport = null;
  }

  const html = renderFlagshipHtml({ leaderboard, coreReport, bloatReport, inklingAfterReport });
  const outPath = path.join(__dirname, "2026-mcp-token-tax-report.html");
  await writeFile(outPath, html, "utf8");
  console.log(`Generated ${outPath} (${Buffer.byteLength(html, "utf8").toLocaleString()} bytes)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
