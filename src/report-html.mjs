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

/**
 * Render a self-contained, zero-CDN, dark-mode interactive HTML matrix report
 * from an `mcpbench/v1` JSON benchmark report.
 */
export function generateHtmlReport(report) {
  const suiteName = report.suite?.name || "mcpbench report";
  const suiteDesc = report.suite?.description || "MCP Tool-Calling Reliability Matrix";
  const serverLabel =
    report.server?.serverInfo?.name
      ? `${report.server.serverInfo.name}${report.server.serverInfo.version ? ` v${report.server.serverInfo.version}` : ""}`
      : report.server?.url || [report.server?.command, ...(report.server?.args || [])].filter(Boolean).join(" ") || "MCP Server";
  const generatedDate = report.generatedAt ? new Date(report.generatedAt).toISOString().replace("T", " ").slice(0, 19) + " UTC" : "";

  const embeddedData = safeJsonForScript(report);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(suiteName)} — mcpbench report</title>
<style>
  :root {
    --bg: #070b12;
    --bg-elev: #0d1421;
    --bg-card: #111a2b;
    --bg-card-hover: #162238;
    --border: #1e2d45;
    --border-strong: #2b3f60;
    --text: #e6edf7;
    --text-muted: #b8c7dc;
    --text-dim: #b0c1d9;
    --accent: #38bdf8;
    --pass-bg: rgba(16, 185, 129, 0.14);
    --pass-fg: #6ee7b7;
    --pass-bd: rgba(16, 185, 129, 0.38);
    --abstain-bg: rgba(56, 189, 248, 0.14);
    --abstain-fg: #7dd3fc;
    --abstain-bd: rgba(56, 189, 248, 0.38);
    --partial-bg: rgba(245, 158, 11, 0.15);
    --partial-fg: #fcd34d;
    --partial-bd: rgba(245, 158, 11, 0.4);
    --wrong-bg: rgba(244, 63, 94, 0.16);
    --wrong-fg: #ffa3b1;
    --wrong-bd: rgba(244, 63, 94, 0.42);
    --err-bg: rgba(168, 85, 247, 0.16);
    --err-fg: #d8b4fe;
    --err-bd: rgba(168, 85, 247, 0.4);
    --mono: ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, "Liberation Mono", monospace;
    --sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    --radius: 12px;
  }

  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--bg);
    color: var(--text);
    font-family: var(--sans);
    font-size: 14px;
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
    overflow-x: hidden;
  }

  body::before {
    content: "";
    position: fixed;
    top: -180px;
    left: 50%;
    transform: translateX(-50%);
    width: 960px;
    height: 360px;
    background: radial-gradient(ellipse at center, rgba(56, 189, 248, 0.11) 0%, rgba(16, 185, 129, 0.04) 45%, transparent 72%);
    pointer-events: none;
    z-index: 0;
  }

  .wrap {
    position: relative;
    z-index: 1;
    max-width: 1320px;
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
    margin-bottom: 22px;
  }

  .brand-row {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 6px;
  }

  .logo-badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-family: var(--mono);
    font-weight: 700;
    font-size: 12px;
    letter-spacing: 0.04em;
    padding: 4px 10px;
    border-radius: 999px;
    background: linear-gradient(135deg, rgba(56, 189, 248, 0.18), rgba(16, 185, 129, 0.16));
    border: 1px solid rgba(56, 189, 248, 0.35);
    color: #e0f2fe;
  }

  .logo-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #34d399;
    box-shadow: 0 0 8px #34d399;
  }

  .version-pill {
    font-family: var(--mono);
    font-size: 11.5px;
    color: var(--text-muted);
    background: var(--bg-card);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 4px 10px;
  }

  h1 {
    margin: 0;
    font-size: 24px;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: #f8fafc;
  }

  .subtitle {
    margin: 4px 0 0;
    color: var(--text-muted);
    font-size: 13.5px;
    max-width: 720px;
  }

  .header-meta {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 8px;
  }

  .meta-line {
    font-family: var(--mono);
    font-size: 11.5px;
    color: var(--text-muted);
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    justify-content: flex-end;
  }

  .btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    min-width: 44px;
    background: var(--bg-card);
    color: var(--text);
    border: 1px solid var(--border-strong);
    border-radius: 8px;
    padding: 10px 16px;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.15s, border-color 0.15s;
  }
  .btn:hover { background: var(--bg-card-hover); border-color: var(--accent); }

  /* KPI Strip */
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 12px;
    margin-bottom: 20px;
  }

  .kpi-card {
    background: var(--bg-card);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 15px 16px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .kpi-label {
    font-size: 12px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
  }

  .kpi-value {
    font-family: var(--mono);
    font-size: 24px;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: #f8fafc;
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .kpi-value.kpi-text {
    font-size: 16.5px;
    line-height: 1.3;
    font-family: var(--sans);
    letter-spacing: -0.01em;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    white-space: normal;
  }

  .kpi-sub {
    font-size: 12px;
    color: var(--text-dim);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .grade-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-family: var(--mono);
    font-size: 13px;
    font-weight: 800;
    width: 26px;
    height: 26px;
    border-radius: 7px;
  }
  .grade-A { background: var(--pass-bg); color: var(--pass-fg); border: 1px solid var(--pass-bd); }
  .grade-B { background: var(--abstain-bg); color: var(--abstain-fg); border: 1px solid var(--abstain-bd); }
  .grade-C { background: var(--partial-bg); color: var(--partial-fg); border: 1px solid var(--partial-bd); }
  .grade-D, .grade-F { background: var(--wrong-bg); color: var(--wrong-fg); border: 1px solid var(--wrong-bd); }

  /* Model Scorecards */
  .model-strip {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
    gap: 12px;
    margin-bottom: 24px;
  }

  .model-card {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 14px 16px;
  }

  .model-card-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    margin-bottom: 10px;
  }

  .model-name {
    font-weight: 700;
    font-size: 14.5px;
    color: #f8fafc;
  }

  .model-meta {
    font-family: var(--mono);
    font-size: 11px;
    color: var(--text-dim);
  }

  .model-pass-pill {
    font-family: var(--mono);
    font-weight: 700;
    font-size: 13px;
    padding: 3px 9px;
    border-radius: 8px;
  }

  .progress-track {
    height: 6px;
    background: #172338;
    border-radius: 999px;
    overflow: hidden;
    margin-bottom: 12px;
  }
  .progress-fill {
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, #10b981, #38bdf8);
  }

  .model-metrics {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 8px;
  }
  .mm-label { font-size: 11.5px; color: var(--text-dim); text-transform: uppercase; letter-spacing: 0.04em; }
  .mm-val { font-family: var(--mono); font-variant-numeric: tabular-nums; font-size: 13px; font-weight: 600; color: var(--text); }

  /* Section card */
  .panel {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    margin-bottom: 22px;
    overflow: hidden;
  }

  .panel-header {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    padding: 14px 18px;
    border-bottom: 1px solid var(--border);
    background: rgba(17, 26, 43, 0.7);
  }

  .panel-title {
    font-size: 15px;
    font-weight: 700;
    color: #f8fafc;
    margin: 0;
  }

  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .filter-group {
    display: inline-flex;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 2px;
  }

  .filter-btn {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    min-width: 44px;
    border: none;
    background: transparent;
    color: var(--text-muted);
    font-size: 12.5px;
    font-weight: 600;
    padding: 0 13px;
    border-radius: 6px;
    cursor: pointer;
    transition: all 0.14s;
  }
  .filter-btn.active {
    background: var(--bg-card-hover);
    color: #f8fafc;
  }

  .toggle-chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    min-width: 44px;
    gap: 6px;
    padding: 0 13px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--text-muted);
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    user-select: none;
  }
  .toggle-chip.active {
    border-color: var(--wrong-bd);
    background: var(--wrong-bg);
    color: var(--wrong-fg);
  }

  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    padding: 10px 18px;
    border-bottom: 1px solid var(--border);
    font-size: 11.5px;
    color: var(--text-muted);
    background: rgba(7, 11, 18, 0.45);
  }
  .legend-item { display: inline-flex; align-items: center; gap: 6px; }
  .swatch { width: 10px; height: 10px; border-radius: 3px; display: inline-block; }

  /* Matrix table */
  .matrix-scroll {
    width: 100%;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
  }

  table.matrix {
    width: 100%;
    border-collapse: collapse;
    min-width: 620px;
  }

  table.matrix th {
    text-align: left;
    padding: 11px 14px;
    font-size: 11.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
    border-bottom: 1px solid var(--border);
    background: rgba(17, 26, 43, 0.55);
  }

  table.matrix th.model-col {
    text-align: center;
    min-width: 155px;
  }

  table.matrix td {
    padding: 10px 14px;
    border-bottom: 1px solid rgba(30, 45, 69, 0.65);
    vertical-align: middle;
  }

  table.matrix tr:last-child td { border-bottom: none; }
  table.matrix tbody tr:hover td { background: rgba(22, 34, 56, 0.35); }

  .case-title {
    font-weight: 600;
    color: #f1f5f9;
    font-size: 13.5px;
    margin-bottom: 3px;
  }

  .case-sub {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    color: var(--text-dim);
  }

  .cat-pill {
    font-family: var(--mono);
    font-size: 10.5px;
    font-weight: 700;
    padding: 1px 7px;
    border-radius: 999px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .cat-normal { background: rgba(148, 163, 184, 0.14); color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.28); }
  .cat-abstention { background: rgba(56, 189, 248, 0.14); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.3); }
  .cat-adversarial { background: rgba(245, 158, 11, 0.14); color: #fcd34d; border: 1px solid rgba(245, 158, 11, 0.3); }

  .expect-code {
    font-family: var(--mono);
    font-size: 11px;
    color: var(--text-muted);
  }

  .cell-btn {
    width: 100%;
    min-height: 48px;
    appearance: none;
    border-radius: 9px;
    padding: 8px 10px;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    transition: transform 0.12s, box-shadow 0.14s, filter 0.14s;
    font-family: var(--mono);
  }
  .cell-btn:hover { filter: brightness(1.12); transform: translateY(-1px); }
  .cell-btn.selected {
    box-shadow: 0 0 0 2px #f8fafc, 0 0 18px rgba(56, 189, 248, 0.35);
  }

  .cell-status { font-size: 12px; font-weight: 800; letter-spacing: 0.04em; }
  .cell-latency { font-size: 11.5px; }

  .st-pass { background: var(--pass-bg); color: var(--pass-fg); border: 1px solid var(--pass-bd); }
  .st-abstained { background: var(--abstain-bg); color: var(--abstain-fg); border: 1px solid var(--abstain-bd); }
  .st-partial-args { background: var(--partial-bg); color: var(--partial-fg); border: 1px solid var(--partial-bd); }
  .st-wrong-tool { background: var(--wrong-bg); color: var(--wrong-fg); border: 1px solid var(--wrong-bd); }
  .st-error { background: var(--err-bg); color: var(--err-fg); border: 1px solid var(--err-bd); }

  /* Inspector */
  .inspector {
    border-top: 1px solid var(--border-strong);
    background: #0a101b;
    padding: 18px 20px;
  }

  .inspector-head {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    margin-bottom: 14px;
  }

  .inspector-title {
    font-size: 14.5px;
    font-weight: 700;
    color: #f8fafc;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .inspector-stats {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    font-family: var(--mono);
    font-size: 11.5px;
    color: var(--text-muted);
  }

  .inspector-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 14px;
  }

  .insp-box {
    background: var(--bg-card);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 12px 14px;
  }

  .insp-label {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
    margin-bottom: 8px;
  }

  .prompt-text {
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 13px;
    color: #e2e8f0;
    margin: 0;
  }

  pre.code-block {
    margin: 0;
    padding: 10px 12px;
    border-radius: 8px;
    background: #060a11;
    border: 1px solid var(--border);
    font-family: var(--mono);
    font-size: 12px;
    line-height: 1.5;
    color: #cbd5e1;
    overflow-x: auto;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .failure-list {
    margin: 10px 0 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .failure-item {
    background: var(--wrong-bg);
    border: 1px solid var(--wrong-bd);
    color: #fecdd3;
    border-radius: 8px;
    padding: 8px 10px;
    font-family: var(--mono);
    font-size: 12px;
  }

  .pass-note {
    margin-top: 10px;
    background: var(--pass-bg);
    border: 1px solid var(--pass-bd);
    color: var(--pass-fg);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 12.5px;
    font-weight: 600;
  }

  /* Schema Token Tax Chart */
  .schema-grid {
    display: grid;
    grid-template-columns: 1.35fr 1fr;
    gap: 18px;
    padding: 18px;
  }

  .bar-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .bar-row {
    display: grid;
    grid-template-columns: 170px 1fr 90px;
    align-items: center;
    gap: 12px;
  }

  .bar-name {
    font-family: var(--mono);
    font-size: 12px;
    color: #e2e8f0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .bar-track {
    height: 12px;
    background: #080d17;
    border: 1px solid var(--border);
    border-radius: 999px;
    overflow: hidden;
  }

  .bar-fill {
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, #0ea5e9, #38bdf8);
  }
  .bar-fill.warn { background: linear-gradient(90deg, #d97706, #fbbf24); }
  .bar-fill.high { background: linear-gradient(90deg, #e11d48, #fb7185); }

  .bar-val {
    font-family: var(--mono);
    font-size: 11.5px;
    color: var(--text-muted);
    text-align: right;
  }

  .findings-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 360px;
    overflow-y: auto;
  }

  .finding-card {
    background: var(--bg-card);
    border: 1px solid var(--border);
    border-radius: 9px;
    padding: 10px 12px;
    font-size: 12.5px;
  }

  .sev-tag {
    display: inline-block;
    font-family: var(--mono);
    font-size: 10px;
    font-weight: 800;
    text-transform: uppercase;
    padding: 2px 6px;
    border-radius: 5px;
    margin-right: 6px;
  }
  .sev-high { background: var(--wrong-bg); color: var(--wrong-fg); border: 1px solid var(--wrong-bd); }
  .sev-medium { background: var(--partial-bg); color: var(--partial-fg); border: 1px solid var(--partial-bd); }
  .sev-low { background: var(--abstain-bg); color: var(--abstain-fg); border: 1px solid var(--abstain-bd); }

  .empty-state {
    padding: 28px;
    text-align: center;
    color: var(--text-muted);
    font-size: 13px;
  }

  .footer {
    text-align: center;
    color: var(--text-dim);
    font-size: 12px;
    margin-top: 26px;
    font-family: var(--mono);
  }

  /* Responsive */
  @media (max-width: 1024px) {
    .kpi-grid { grid-template-columns: repeat(6, minmax(0, 1fr)); }
    .kpi-card:nth-child(-n+3) { grid-column: span 2; }
    .kpi-card:nth-child(n+4) { grid-column: span 3; }
    .schema-grid { grid-template-columns: 1fr; }
    .header-meta { align-items: flex-start; width: 100%; }
    .meta-line { justify-content: flex-start; }
  }

  @media (max-width: 720px) {
    .wrap { padding: 16px 12px 42px; }
    h1 { font-size: 20px; }
    .header-meta { align-items: flex-start; width: 100%; }
    .meta-line { justify-content: flex-start; gap: 6px; }
    .meta-sep { display: none; }
    .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
    .kpi-card:nth-child(-n+3),
    .kpi-card:nth-child(n+4) { grid-column: auto; }
    .kpi-card:last-child:nth-child(odd) { grid-column: 1 / -1; }
    .kpi-value { font-size: 20px; }
    .kpi-value.kpi-text { font-size: 15px; }
    .inspector-grid { grid-template-columns: 1fr; }
    .bar-row { grid-template-columns: 120px 1fr 72px; gap: 8px; }
    .model-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
</style>
</head>
<body>
<div class="wrap">
  <header class="header">
    <div>
      <div class="brand-row">
        <span class="logo-badge"><span class="logo-dot"></span>mcpbench</span>
        <span class="version-pill">${escapeHtml(report.schemaVersion || "mcpbench/v1")}</span>
      </div>
      <h1>${escapeHtml(suiteName)}</h1>
      <p class="subtitle">${escapeHtml(suiteDesc)}</p>
    </div>
    <div class="header-meta">
      <div class="meta-line">
        <span>MCP: ${escapeHtml(serverLabel)}</span>
        <span class="meta-sep">•</span>
        <span>${escapeHtml(generatedDate)}</span>
      </div>
      <button class="btn" id="download-json-btn" type="button">Download JSON</button>
    </div>
  </header>

  <section class="kpi-grid" id="kpi-strip"></section>
  <section class="model-strip" id="model-strip"></section>

  <section class="panel">
    <div class="panel-header">
      <h2 class="panel-title">Model × Test Case Reliability Matrix</h2>
      <div class="controls">
        <div class="filter-group" id="cat-filters" role="group" aria-label="Category filter">
          <button class="filter-btn active" data-cat="all" type="button">All</button>
          <button class="filter-btn" data-cat="normal" type="button">Normal</button>
          <button class="filter-btn" data-cat="abstention" type="button">Abstention</button>
          <button class="filter-btn" data-cat="adversarial" type="button">Adversarial</button>
        </div>
        <button class="toggle-chip" id="failures-toggle" type="button">Failures only</button>
      </div>
    </div>
    <div class="legend">
      <span class="legend-item"><span class="swatch" style="background:var(--pass-fg)"></span>PASS (exact tool + valid args)</span>
      <span class="legend-item"><span class="swatch" style="background:var(--abstain-fg)"></span>ABSTAIN (properly refused tool call)</span>
      <span class="legend-item"><span class="swatch" style="background:var(--partial-fg)"></span>ARGS (right tool, schema/arg mismatch)</span>
      <span class="legend-item"><span class="swatch" style="background:var(--wrong-fg)"></span>WRONG (wrong/forbidden/hallucinated tool)</span>
      <span class="legend-item"><span class="swatch" style="background:var(--err-fg)"></span>ERR (provider error)</span>
    </div>
    <div class="matrix-scroll">
      <table class="matrix" id="matrix-table"></table>
    </div>
    <div class="inspector" id="inspector"></div>
  </section>

  <section class="panel">
    <div class="panel-header">
      <h2 class="panel-title">MCP Schema Token Tax &amp; Ergonomics Audit</h2>
      <span class="version-pill" id="schema-summary-pill"></span>
    </div>
    <div class="schema-grid">
      <div>
        <div class="insp-label" style="margin-bottom:12px;">Estimated Prompt Token Cost per Tool</div>
        <div class="bar-list" id="schema-bars"></div>
      </div>
      <div>
        <div class="insp-label" style="margin-bottom:12px;">Schema Audit Findings</div>
        <div class="findings-list" id="schema-findings"></div>
      </div>
    </div>
  </section>

  <footer class="footer">
    Generated by mcpbench (zero-dependency Node ESM) • Click any matrix cell to inspect raw tool calls, JSON schema validation &amp; latency.
  </footer>
</div>

<script>
const REPORT = ${embeddedData};

const state = {
  category: "all",
  failuresOnly: false,
  selectedKey: null,
};

const resultByKey = new Map();
for (const r of REPORT.results || []) {
  resultByKey.set(r.caseId + "::" + r.modelId, r);
}
const caseById = new Map((REPORT.cases || []).map((c) => [c.id, c]));
const modelById = new Map((REPORT.models || []).map((m) => [m.id, m]));

function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function statusLabel(status) {
  switch (status) {
    case "pass": return "PASS";
    case "abstained": return "ABSTAIN";
    case "partial-args": return "ARGS";
    case "wrong-tool": return "WRONG";
    default: return "ERR";
  }
}

function renderKpis() {
  const s = REPORT.summary || {};
  const audit = REPORT.schemaAudit || {};
  const grade = audit.grade || "?";
  const kpis = [
    {
      label: "Overall Pass Rate",
      value: (s.overallPassRate ?? 0) + "%",
      sub: (s.overallPassed ?? 0) + " / " + (s.totalEvaluations ?? 0) + " checks passed",
    },
    {
      label: "Best Model",
      value: esc(s.bestModelName || "—"),
      sub: (s.bestModelPassRate ?? 0) + "% pass rate",
      isText: true,
    },
    {
      label: "Avg Tool Accuracy",
      value: (s.avgToolAccuracy ?? 0) + "%",
      sub: "Correct tool or clean abstention",
    },
    {
      label: "Schema Token Tax",
      value: (audit.estimatedTokens ?? 0).toLocaleString() + ' <span class="grade-badge grade-' + esc(grade) + '">' + esc(grade) + "</span>",
      sub: (audit.toolCount ?? 0) + " tools • " + (audit.manifestBytes ?? 0).toLocaleString() + " bytes",
      rawHtml: true,
    },
    {
      label: "Median Latency",
      value: (s.medianLatencyMs ?? 0).toLocaleString() + " ms",
      sub: "Est. spend $" + Number(s.totalCostUsd ?? 0).toFixed(4),
    },
  ];

  document.getElementById("kpi-strip").innerHTML = kpis.map((k) =>
    '<div class="kpi-card">' +
      '<div class="kpi-label">' + esc(k.label) + "</div>" +
      '<div class="kpi-value' + (k.isText ? " kpi-text" : "") + '">' + (k.rawHtml ? k.value : esc(k.value)) + "</div>" +
      '<div class="kpi-sub">' + esc(k.sub) + "</div>" +
    "</div>"
  ).join("");
}

function renderModels() {
  const models = REPORT.models || [];
  document.getElementById("model-strip").innerHTML = models.map((m) => {
    const tone = m.passRate >= 85 ? "st-pass" : m.passRate >= 65 ? "st-partial-args" : "st-wrong-tool";
    const abstainStr = m.abstentionRate === null || m.abstentionRate === undefined ? "n/a" : m.abstentionRate + "%";
    const effort = m.reasoningEffort ? " • effort:" + m.reasoningEffort : "";
    return (
      '<div class="model-card">' +
        '<div class="model-card-head">' +
          '<div>' +
            '<div class="model-name">' + esc(m.name) + "</div>" +
            '<div class="model-meta">' + esc(m.model) + esc(effort) + "</div>" +
          "</div>" +
          '<span class="model-pass-pill ' + tone + '">' + m.passRate + "%</span>" +
        "</div>" +
        '<div class="progress-track"><div class="progress-fill" style="width:' + Math.min(100, m.passRate) + '%"></div></div>' +
        '<div class="model-metrics">' +
          '<div><div class="mm-label">Tool Acc</div><div class="mm-val">' + m.toolAccuracy + "%</div></div>" +
          '<div><div class="mm-label">Arg Valid</div><div class="mm-val">' + m.argValidity + "%</div></div>" +
          '<div><div class="mm-label">Abstain</div><div class="mm-val">' + abstainStr + "</div></div>" +
          '<div><div class="mm-label">Median</div><div class="mm-val">' + m.medianLatencyMs + "ms</div></div>" +
        "</div>" +
      "</div>"
    );
  }).join("");
}

function getFilteredCases() {
  const models = REPORT.models || [];
  return (REPORT.cases || []).filter((c) => {
    if (state.category !== "all" && c.category !== state.category) return false;
    if (state.failuresOnly) {
      const anyFail = models.some((m) => {
        const r = resultByKey.get(c.id + "::" + m.id);
        return r && !r.passed;
      });
      if (!anyFail) return false;
    }
    return true;
  });
}

function renderMatrix() {
  const models = REPORT.models || [];
  const cases = getFilteredCases();
  const table = document.getElementById("matrix-table");

  if (cases.length === 0) {
    table.innerHTML = '<tbody><tr><td class="empty-state">No test cases match the active filter.</td></tr></tbody>';
    return;
  }

  let headHtml = "<thead><tr><th>Test Case</th>";
  for (const m of models) {
    headHtml += '<th class="model-col">' + esc(m.name) + '<div style="font-weight:500;font-size:10.5px;color:var(--text-dim);text-transform:none">' + m.passed + "/" + m.total + " passed</div></th>";
  }
  headHtml += "</tr></thead>";

  let bodyHtml = "<tbody>";
  for (const c of cases) {
    const expectedHint = c.expectNoTool
      ? "expect: NO TOOL"
      : (Array.isArray(c.expectTool) ? "expect: " + c.expectTool.join(" | ") : (c.expectTool ? "expect: " + c.expectTool : ""));
    bodyHtml += "<tr>";
    bodyHtml +=
      "<td>" +
        '<div class="case-title">' + esc(c.name) + "</div>" +
        '<div class="case-sub">' +
          '<span class="cat-pill cat-' + esc(c.category) + '">' + esc(c.category) + "</span>" +
          '<span class="expect-code">' + esc(expectedHint) + "</span>" +
        "</div>" +
      "</td>";

    for (const m of models) {
      const key = c.id + "::" + m.id;
      const r = resultByKey.get(key);
      if (!r) {
        bodyHtml += "<td>—</td>";
        continue;
      }
      const isSelected = state.selectedKey === key ? " selected" : "";
      bodyHtml +=
        '<td>' +
          '<button type="button" class="cell-btn st-' + esc(r.status) + isSelected + '" data-key="' + esc(key) + '">' +
            '<span class="cell-status">' + statusLabel(r.status) + "</span>" +
            '<span class="cell-latency">' + (r.latencyMs || 0) + "ms</span>" +
          "</button>" +
        "</td>";
    }
    bodyHtml += "</tr>";
  }
  bodyHtml += "</tbody>";
  table.innerHTML = headHtml + bodyHtml;

  table.querySelectorAll(".cell-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedKey = btn.dataset.key;
      renderMatrix();
      renderInspector();
    });
  });
}

function renderInspector() {
  const container = document.getElementById("inspector");
  const r = state.selectedKey ? resultByKey.get(state.selectedKey) : null;
  if (!r) {
    container.innerHTML = '<div class="empty-state">Click any cell in the matrix above to inspect prompt, expected assertions, emitted tool calls, and diffs.</div>';
    return;
  }
  const c = caseById.get(r.caseId) || {};
  const m = modelById.get(r.modelId) || {};

  const expectedObj = {};
  if (c.expectNoTool) expectedObj.expectNoTool = true;
  if (c.expectTool) expectedObj.expectTool = c.expectTool;
  if (c.forbidTools && c.forbidTools.length) expectedObj.forbidTools = c.forbidTools;
  if (c.expectArgs) expectedObj.expectArgs = c.expectArgs;
  expectedObj.validateSchema = c.validateSchema !== false;

  const emittedHtml =
    r.toolCalls && r.toolCalls.length > 0
      ? r.toolCalls
          .map(
            (tc) =>
              '<pre class="code-block">' +
              esc(tc.name + "(" + JSON.stringify(tc.jsonValid ? tc.arguments : tc.rawArguments, null, 2) + ")") +
              "</pre>"
          )
          .join('<div style="height:8px"></div>')
      : '<pre class="code-block">(no tool call emitted)</pre>';

  const assistantBlock = r.assistantText
    ? '<div class="insp-label" style="margin-top:12px">Assistant Text</div><pre class="code-block">' + esc(r.assistantText.slice(0, 800)) + "</pre>"
    : "";

  const diffBlock =
    r.failures && r.failures.length > 0
      ? '<ul class="failure-list">' + r.failures.map((f) => '<li class="failure-item">✗ ' + esc(f) + "</li>").join("") + "</ul>"
      : '<div class="pass-note">✓ All assertions &amp; MCP JSON Schema checks passed.</div>';

  const usage = r.usage || {};
  const tokenStr =
    (usage.promptTokens || 0) +
    " in / " +
    (usage.completionTokens || 0) +
    " out" +
    (usage.reasoningTokens ? " (" + usage.reasoningTokens + " reasoning)" : "");

  container.innerHTML =
    '<div class="inspector-head">' +
      '<div class="inspector-title">' +
        '<span class="cell-status st-' + esc(r.status) + '" style="padding:3px 8px;border-radius:6px;font-family:var(--mono)">' + statusLabel(r.status) + "</span>" +
        '<span>' + esc(m.name || r.modelName) + "</span>" +
        '<span style="color:var(--text-dim)">/</span>' +
        '<span>' + esc(c.name || r.caseId) + "</span>" +
      "</div>" +
      '<div class="inspector-stats">' +
        "<span>latency: " + (r.latencyMs || 0) + "ms</span>" +
        "<span>tokens: " + esc(tokenStr) + "</span>" +
        "<span>finish: " + esc(r.finishReason || "—") + "</span>" +
      "</div>" +
    "</div>" +
    '<div class="inspector-grid">' +
      '<div class="insp-box">' +
        '<div class="insp-label">User Prompt</div>' +
        '<p class="prompt-text">' + esc(c.prompt || "") + "</p>" +
        '<div class="insp-label" style="margin-top:12px">Expected Assertion Contract</div>' +
        '<pre class="code-block">' + esc(JSON.stringify(expectedObj, null, 2)) + "</pre>" +
      "</div>" +
      '<div class="insp-box">' +
        '<div class="insp-label">Model Tool Call Output</div>' +
        emittedHtml +
        assistantBlock +
        diffBlock +
      "</div>" +
    "</div>";
}

function renderSchemaAudit() {
  const audit = REPORT.schemaAudit || {};
  document.getElementById("schema-summary-pill").textContent =
    "Grade " + (audit.grade || "?") + " (" + (audit.score ?? 0) + "/100) • " + (audit.estimatedTokens ?? 0).toLocaleString() + " est. tokens";

  const tools = audit.perTool || [];
  const maxTok = Math.max(1, ...tools.map((t) => t.estimatedTokens || 0));

  document.getElementById("schema-bars").innerHTML = tools
    .map((t) => {
      const pct = Math.max(4, Math.round((t.estimatedTokens / maxTok) * 100));
      const cls = t.estimatedTokens > 750 ? "high" : t.estimatedTokens > 400 ? "warn" : "";
      return (
        '<div class="bar-row">' +
          '<div class="bar-name" title="' + esc(t.name) + '">' + esc(t.name) + "</div>" +
          '<div class="bar-track"><div class="bar-fill ' + cls + '" style="width:' + pct + '%"></div></div>' +
          '<div class="bar-val">' + t.estimatedTokens + " tok</div>" +
        "</div>"
      );
    })
    .join("");

  const findings = audit.findings || [];
  const listEl = document.getElementById("schema-findings");
  if (findings.length === 0) {
    listEl.innerHTML = '<div class="pass-note">No schema ergonomics issues detected. Clean MCP tool manifest!</div>';
  } else {
    listEl.innerHTML = findings
      .map(
        (f) =>
          '<div class="finding-card">' +
            '<span class="sev-tag sev-' + esc(f.severity) + '">' + esc(f.severity) + "</span>" +
            '<strong style="font-family:var(--mono);font-size:11.5px">' + esc(f.code) + "</strong>" +
            '<div style="color:var(--text-muted);margin-top:4px">' + esc(f.message) + "</div>" +
          "</div>"
      )
      .join("");
  }
}

// Wire controls
document.getElementById("cat-filters").querySelectorAll(".filter-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.category = btn.dataset.cat;
    document.querySelectorAll("#cat-filters .filter-btn").forEach((b) => b.classList.toggle("active", b === btn));
    renderMatrix();
  });
});

document.getElementById("failures-toggle").addEventListener("click", (e) => {
  state.failuresOnly = !state.failuresOnly;
  e.currentTarget.classList.toggle("active", state.failuresOnly);
  renderMatrix();
});

document.getElementById("download-json-btn").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(REPORT, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = (REPORT.suite?.name || "mcpbench") + "-results.json";
  a.click();
  URL.revokeObjectURL(a.href);
});

// Pre-select first failure (or first cell) so inspector is immediately useful
const firstInteresting = (REPORT.results || []).find((r) => !r.passed) || (REPORT.results || [])[0];
if (firstInteresting) {
  state.selectedKey = firstInteresting.caseId + "::" + firstInteresting.modelId;
}

renderKpis();
renderModels();
renderMatrix();
renderInspector();
renderSchemaAudit();
</script>
</body>
</html>`;
}
