/**
 * Compare two mcpbench/v1 result files (`base` vs `head`).
 * Detects pass-rate regressions, schema token tax bloat, newly failing cases, and newly fixed cases.
 */
export function diffRuns(
  base,
  head,
  {
    maxTokenGrowth = 250,
    minPassDelta = 0,
    maxLatencyGrowthPct = null,
    maxLatencyGrowthMs = null,
  } = {}
) {
  const basePass = base.summary?.overallPassRate ?? 0;
  const headPass = head.summary?.overallPassRate ?? 0;
  const passDelta = Number((headPass - basePass).toFixed(1));

  const baseTokens = base.schemaAudit?.estimatedTokens ?? 0;
  const headTokens = head.schemaAudit?.estimatedTokens ?? 0;
  const tokenDelta = headTokens - baseTokens;

  const baseGrade = base.schemaAudit?.grade || "?";
  const headGrade = head.schemaAudit?.grade || "?";

  // Match models by id; if models differ (Model A vs Model B comparison), pair single-model runs
  const baseModels = new Map((base.models || []).map((m) => [m.id, m]));
  const headModels = new Map((head.models || []).map((m) => [m.id, m]));
  const sharedModelIds = [...headModels.keys()].filter((id) => baseModels.has(id));

  const buildModelDiff = (bm, hm, label) => {
    const baseLatencyMs = bm.medianLatencyMs ?? 0;
    const headLatencyMs = hm.medianLatencyMs ?? 0;
    const latencyDeltaMs = headLatencyMs - baseLatencyMs;
    const latencyDeltaPct =
      baseLatencyMs > 0 ? Number(((latencyDeltaMs / baseLatencyMs) * 100).toFixed(1)) : 0;
    return {
      label,
      baseName: bm.name || bm.id,
      headName: hm.name || hm.id,
      basePassRate: bm.passRate,
      headPassRate: hm.passRate,
      passDelta: Number((hm.passRate - bm.passRate).toFixed(1)),
      baseToolAccuracy: bm.toolAccuracy,
      headToolAccuracy: hm.toolAccuracy,
      toolDelta: Number((hm.toolAccuracy - bm.toolAccuracy).toFixed(1)),
      baseLatencyMs,
      headLatencyMs,
      latencyDeltaMs,
      latencyDeltaPct,
    };
  };

  const modelDiffs = [];
  if (sharedModelIds.length > 0) {
    for (const id of sharedModelIds) {
      const bm = baseModels.get(id);
      const hm = headModels.get(id);
      modelDiffs.push(buildModelDiff(bm, hm, hm.name || id));
    }
  } else if ((base.models || []).length === 1 && (head.models || []).length === 1) {
    const bm = base.models[0];
    const hm = head.models[0];
    modelDiffs.push(buildModelDiff(bm, hm, `${bm.name} → ${hm.name}`));
  }

  // Per-case regressions (pass -> fail) and improvements (fail -> pass)
  const regressions = [];
  const improvements = [];

  const singleModelSwap = sharedModelIds.length === 0 && (base.models || []).length === 1 && (head.models || []).length === 1;
  const keyFn = (r) => (singleModelSwap ? r.caseId : `${r.modelId}::${r.caseId}`);

  const baseResults = new Map((base.results || []).map((r) => [keyFn(r), r]));
  for (const hr of head.results || []) {
    const br = baseResults.get(keyFn(hr));
    if (!br) continue;
    if (br.passed && !hr.passed) {
      regressions.push({
        modelId: hr.modelId,
        modelName: hr.modelName,
        caseId: hr.caseId,
        caseName: hr.caseName,
        baseStatus: br.status,
        headStatus: hr.status,
        failures: hr.failures || [],
      });
    } else if (!br.passed && hr.passed) {
      improvements.push({
        modelId: hr.modelId,
        modelName: hr.modelName,
        caseId: hr.caseId,
        caseName: hr.caseName,
        baseStatus: br.status,
        headStatus: hr.status,
      });
    }
  }

  const reasons = [];
  if (passDelta < minPassDelta) {
    reasons.push(`Overall pass rate dropped by ${Math.abs(passDelta).toFixed(1)}pp (${basePass}% → ${headPass}%)`);
  }
  for (const md of modelDiffs) {
    if (md.passDelta < minPassDelta) {
      reasons.push(`Model "${md.label}" pass rate regressed (${md.basePassRate}% → ${md.headPassRate}%)`);
    }
    if (
      typeof maxLatencyGrowthPct === "number" &&
      md.baseLatencyMs > 0 &&
      md.latencyDeltaPct > maxLatencyGrowthPct
    ) {
      reasons.push(
        `Model "${md.label}" median latency regressed by +${md.latencyDeltaPct}% (${md.baseLatencyMs}ms → ${md.headLatencyMs}ms, max +${maxLatencyGrowthPct}%)`
      );
    }
    if (typeof maxLatencyGrowthMs === "number" && md.latencyDeltaMs > maxLatencyGrowthMs) {
      reasons.push(
        `Model "${md.label}" median latency grew by +${md.latencyDeltaMs}ms (${md.baseLatencyMs}ms → ${md.headLatencyMs}ms, max +${maxLatencyGrowthMs}ms)`
      );
    }
  }
  if (regressions.length > 0) {
    reasons.push(`${regressions.length} previously passing case(s) regressed to failing`);
  }
  if (typeof maxTokenGrowth === "number" && tokenDelta > maxTokenGrowth) {
    reasons.push(`Schema token tax grew by +${tokenDelta} tokens (${baseTokens} → ${headTokens}, max allowed +${maxTokenGrowth})`);
  }

  return {
    hasRegression: reasons.length > 0,
    reasons,
    overall: {
      basePassRate: basePass,
      headPassRate: headPass,
      passDelta,
      baseTokens,
      headTokens,
      tokenDelta,
      baseGrade,
      headGrade,
    },
    modelDiffs,
    regressions,
    improvements,
  };
}

function fmtDelta(val, suffix = "") {
  if (val > 0) return `+${val}${suffix}`;
  if (val < 0) return `${val}${suffix}`;
  return `0${suffix}`;
}

/**
 * Format diff as a GitHub-Flavored Markdown PR comment.
 */
export function formatDiffMarkdown(diff) {
  const statusBadge = diff.hasRegression ? "REGRESSION DETECTED" : "PASS";
  const lines = [
    `## mcpbench Diff — ${statusBadge}`,
    "",
    `| Metric | Base | Head | Delta |`,
    `| --- | ---: | ---: | ---: |`,
    `| Overall Pass Rate | ${diff.overall.basePassRate}% | ${diff.overall.headPassRate}% | **${fmtDelta(diff.overall.passDelta, "pp")}** |`,
    `| Schema Token Tax | ${diff.overall.baseTokens} tok (${diff.overall.baseGrade}) | ${diff.overall.headTokens} tok (${diff.overall.headGrade}) | **${fmtDelta(diff.overall.tokenDelta, " tok")}** |`,
    "",
  ];

  if (diff.modelDiffs.length > 0) {
    lines.push("### Model Breakdown", "");
    lines.push("| Model | Base Pass | Head Pass | Delta | Tool Acc Delta | Latency Delta |");
    lines.push("| --- | ---: | ---: | ---: | ---: | ---: |");
    for (const m of diff.modelDiffs) {
      lines.push(
        `| ${m.label} | ${m.basePassRate}% | ${m.headPassRate}% | ${fmtDelta(m.passDelta, "pp")} | ${fmtDelta(m.toolDelta, "pp")} | ${fmtDelta(m.latencyDeltaMs, "ms")} |`
      );
    }
    lines.push("");
  }

  if (diff.regressions.length > 0) {
    lines.push(`### Regressions (${diff.regressions.length})`, "");
    for (const r of diff.regressions) {
      const reason = r.failures[0] ? ` — ${r.failures[0]}` : "";
      lines.push(`- **${r.modelName}** / \`${r.caseId}\`: \`${r.baseStatus}\` → \`${r.headStatus}\`${reason}`);
    }
    lines.push("");
  }

  if (diff.improvements.length > 0) {
    lines.push(`### Improvements (${diff.improvements.length})`, "");
    for (const imp of diff.improvements) {
      lines.push(`- **${imp.modelName}** / \`${imp.caseId}\`: \`${imp.baseStatus}\` → \`${imp.headStatus}\``);
    }
    lines.push("");
  }

  if (diff.reasons.length > 0) {
    lines.push("### Gate Failure Reasons", "");
    for (const reason of diff.reasons) {
      lines.push(`- ${reason}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Format diff for terminal output.
 */
export function formatDiffTerminal(diff, { color = true } = {}) {
  const c = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const red = (s) => c("31", s);
  const green = (s) => c("32", s);
  const yellow = (s) => c("33", s);
  const bold = (s) => c("1", s);
  const dim = (s) => c("2", s);

  const lines = [];
  lines.push(
    diff.hasRegression
      ? `${red(bold("✗ REGRESSION DETECTED"))}`
      : `${green(bold("✓ NO REGRESSIONS"))}`
  );
  lines.push(
    `  Pass Rate:   ${diff.overall.basePassRate}% → ${diff.overall.headPassRate}% (${diff.overall.passDelta < 0 ? red(fmtDelta(diff.overall.passDelta, "pp")) : green(fmtDelta(diff.overall.passDelta, "pp"))})`
  );
  lines.push(
    `  Schema Tax:  ${diff.overall.baseTokens} tok (${diff.overall.baseGrade}) → ${diff.overall.headTokens} tok (${diff.overall.headGrade}) (${diff.overall.tokenDelta > 0 ? yellow(fmtDelta(diff.overall.tokenDelta, " tok")) : green(fmtDelta(diff.overall.tokenDelta, " tok"))})`
  );

  if (diff.modelDiffs.length > 0) {
    lines.push("", bold("  Models:"));
    for (const m of diff.modelDiffs) {
      const deltaStr = m.passDelta < 0 ? red(fmtDelta(m.passDelta, "pp")) : green(fmtDelta(m.passDelta, "pp"));
      lines.push(
        `    ${m.label.padEnd(28)} ${String(m.basePassRate + "%").padStart(6)} → ${String(m.headPassRate + "%").padStart(6)}  (${deltaStr})  latency ${dim(fmtDelta(m.latencyDeltaMs, "ms"))}`
      );
    }
  }

  if (diff.regressions.length > 0) {
    lines.push("", red(bold(`  Regressions (${diff.regressions.length}):`)));
    for (const r of diff.regressions) {
      lines.push(`    - [${r.modelName}] ${r.caseId}: ${r.baseStatus} → ${r.headStatus}${r.failures[0] ? ` (${r.failures[0]})` : ""}`);
    }
  }

  if (diff.improvements.length > 0) {
    lines.push("", green(bold(`  Improvements (${diff.improvements.length}):`)));
    for (const imp of diff.improvements) {
      lines.push(`    + [${imp.modelName}] ${imp.caseId}: ${imp.baseStatus} → ${imp.headStatus}`);
    }
  }

  if (diff.reasons.length > 0) {
    lines.push("", yellow(bold("  Gate Summary:")));
    for (const reason of diff.reasons) {
      lines.push(`    • ${reason}`);
    }
  }

  return lines.join("\n");
}
