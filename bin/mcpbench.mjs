#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "../src/yaml-lite.mjs";
import { createMcpClient } from "../src/mcp-client.mjs";
import { auditTools } from "../src/schema-audit.mjs";
import { evaluateToolSearch } from "../src/tool-search.mjs";
import { runSuite } from "../src/runner.mjs";
import { generateStressPack } from "../src/stress-pack.mjs";
import { diffRuns, formatDiffMarkdown, formatDiffTerminal } from "../src/diff.mjs";
import {
  compareRuns,
  formatCompareMarkdown,
  formatCompareTerminal,
  generateCompareHtmlReport,
} from "../src/compare.mjs";
import { generateHtmlReport } from "../src/report-html.mjs";
import { resolveLicense } from "../src/license.mjs";

const VERSION = "0.2.0";
const USE_COLOR = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const c = (code, s) => (USE_COLOR ? `\x1b[${code}m${s}\x1b[0m` : String(s));

function printHelp() {
  console.log(`
${c("1;36", "mcpbench")} v${VERSION} — MCP tool-calling reliability, discoverability & token-tax benchmark CLI

${c("1", "USAGE")}
  mcpbench <command> [options]

${c("1", "COMMANDS")}
  ${c("36", "audit")}   <config|url|--cmd ...>          Inspect tools/list, score schema tax (A–F) & deferred tool_search Recall@5
  ${c("36", "run")}     <suite.json|yaml>               Run single-step & multi-step trajectory benchmarks with live tools/call tax
  ${c("36", "compare")} <before.json> <after.json>      Generate executive Before vs After diff & dark/light HTML replay report
  ${c("36", "stress")}  <config|url|--cmd ...>          Auto-generate adversarial stress suite from live MCP tools
  ${c("36", "diff")}    <base.json> <head.json>         CI regression gate; exit 1 on pass-rate or schema-bloat regression
  ${c("36", "report")}  <results.json>                  Generate self-contained interactive HTML matrix report
  ${c("36", "license")}                                 Show MIT open-source license and runtime capabilities

${c("1", "OPTIONS")}
  -o, --out <file>             Write output JSON / HTML file
  --report <file>              Write interactive HTML report (\`run\` or \`compare\`)
  --concurrency <n>            Max concurrent LLM calls (default: 1)
  --trials <k>                 Override trials per case for Pass@1 & Pass^k consistency
  --no-execute-tools           Disable live MCP \`tools/call\` execution during \`run\`
  --top-k <n>                  Top-k tools loaded in deferred \`tool_search\` eval (default: 5)
  --ref-price <usd>            Reference input USD per 1M tokens for $/10k runs (default: 3.0)
  --model <ids>                Comma-separated subset of model IDs to run
  --format <terminal|markdown> Output format for \`diff\` / \`compare\` (default: terminal)
  --fail-on-regression         Exit with code 1 if \`diff\` or \`compare\` detects regression
  --max-token-growth <n>       Schema token growth threshold (default: 250)
  --max-latency-growth-pct <n> Max allowed median latency growth % per model (\`diff\` / \`compare\`)
  --max-latency-growth-ms <n>  Max allowed median latency growth ms per model (\`diff\` / \`compare\`)
  --json                       Emit machine-readable JSON for \`audit\` / \`diff\` / \`compare\`
  -h, --help                   Show help
  -v, --version                Show version

${c("1", "EXAMPLES")}
  mcpbench audit --cmd "node examples/demo-ops-mcp.mjs"
  mcpbench run examples/ops-suite.json --trials 3 -o results.json --report report.html
  mcpbench compare before.json after.json --report diff.html
  mcpbench stress examples/ops-suite.json -o stress-suite.json
  mcpbench diff base.json head.json --fail-on-regression --format markdown
  mcpbench report results.json -o report.html
`);
}

const BOOLEAN_FLAGS = new Set([
  "json",
  "help",
  "version",
  "fail-on-regression",
  "no-execute-tools",
  "execute-tools",
]);

function parseFlags(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (tok.startsWith("--")) {
      const eq = tok.indexOf("=");
      if (eq !== -1) {
        flags[tok.slice(2, eq)] = tok.slice(eq + 1);
      } else {
        const key = tok.slice(2);
        const next = argv[i + 1];
        if (!BOOLEAN_FLAGS.has(key) && next !== undefined && !next.startsWith("-")) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (tok.startsWith("-") && tok.length === 2) {
      const shortMap = { o: "out", h: "help", v: "version" };
      const key = shortMap[tok[1]] || tok[1];
      const next = argv[i + 1];
      if (key === "out" && next !== undefined && !next.startsWith("-")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(tok);
    }
  }
  return { flags, positional };
}

function splitShellCommand(cmdStr) {
  const parts = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < cmdStr.length; i++) {
    const ch = cmdStr[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) { parts.push(cur); cur = ""; }
    } else {
      cur += ch;
    }
  }
  if (cur) parts.push(cur);
  return parts;
}

async function resolveServerTarget(positional, flags) {
  if (typeof flags.cmd === "string") {
    const parts = splitShellCommand(flags.cmd);
    return {
      server: { transport: "stdio", command: parts[0], args: parts.slice(1) },
      baseDir: process.cwd(),
      suiteCases: null,
    };
  }
  const target = positional[0];
  if (!target) {
    throw new Error('Provide a suite config path, HTTP MCP URL, or --cmd "<server command>"');
  }
  if (/^https?:\/\//i.test(target)) {
    return {
      server: { transport: "http", url: target },
      baseDir: process.cwd(),
      suiteCases: null,
    };
  }
  if (existsSync(target) && /\.(json|ya?ml)$/i.test(target)) {
    const loaded = await loadConfig(target);
    if (!loaded.data?.server) {
      throw new Error(`Config file ${target} does not contain a \`server\` object.`);
    }
    return {
      server: loaded.data.server,
      baseDir: loaded.dir,
      suiteCases: Array.isArray(loaded.data.cases) ? loaded.data.cases : null,
    };
  }
  // Treat remaining positional args as direct stdio command + args
  return {
    server: { transport: "stdio", command: target, args: positional.slice(1) },
    baseDir: process.cwd(),
    suiteCases: null,
  };
}

async function cmdAudit(positional, flags) {
  const { server, baseDir, suiteCases } = await resolveServerTarget(positional, flags);
  const client = createMcpClient(server, baseDir);
  let tools = [];
  let serverInfo = null;
  let protocolVersion = null;
  try {
    await client.connect();
    tools = await client.listTools();
    serverInfo = client.serverInfo;
    protocolVersion = client.negotiatedProtocol;
  } finally {
    await client.close();
  }

  const topK = flags["top-k"] !== undefined ? Math.max(1, Number(flags["top-k"]) || 5) : 5;
  const audit = auditTools(tools);
  const toolSearch = evaluateToolSearch(tools, null, { topK, cases: suiteCases });
  const payload = { serverInfo, protocolVersion, audit, toolSearch };

  if (flags.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  const gradeColor =
    audit.grade === "A" ? "1;32" :
    audit.grade === "B" ? "1;36" :
    audit.grade === "C" ? "1;33" : "1;31";

  console.log(`\n${c("1;36", "mcpbench audit")} — ${serverInfo?.name || server.url || server.command} (protocol ${protocolVersion || "?"})`);
  console.log(
    `  Grade: ${c(gradeColor, audit.grade)} (${audit.score}/100)  |  Tools: ${audit.toolCount}  |  Eager Token Tax: ${c("1", audit.estimatedTokens.toLocaleString())} tok (${audit.manifestBytes.toLocaleString()} bytes)`
  );
  console.log(
    `  Deferred tool_search (${toolSearch.mode}): Recall@3 ${c("1", toolSearch.recallAt3 + "%")}  |  Recall@5 ${c("1", toolSearch.recallAt5 + "%")}  |  MRR ${c("1", String(toolSearch.mrr))}  |  Deferred Ctx: ${c("32", toolSearch.deferredContextTokens.toLocaleString() + " tok")} (-${toolSearch.contextReductionPct}%)\n`
  );

  console.log(`  ${"TOOL".padEnd(26)} ${"TOKENS".padStart(8)} ${"BYTES".padStart(8)} ${"PARAMS".padStart(7)} ${"DEPTH".padStart(6)}  SMELLS`);
  console.log(`  ${"-".repeat(78)}`);
  for (const t of audit.perTool) {
    const smells = t.smells.length ? c("33", t.smells.join(", ")) : c("32", "clean");
    console.log(
      `  ${t.name.slice(0, 25).padEnd(26)} ${String(t.estimatedTokens).padStart(8)} ${String(t.bytes).padStart(8)} ${String(t.paramCount).padStart(7)} ${String(t.schemaDepth).padStart(6)}  ${smells}`
    );
  }

  if (audit.findings.length > 0) {
    console.log(`\n  ${c("1", `Findings (${audit.findings.length}):`)}`);
    for (const f of audit.findings) {
      const sevCol = f.severity === "high" ? "31" : f.severity === "medium" ? "33" : "36";
      console.log(`    ${c(sevCol, `[${f.severity.toUpperCase()}]`)} ${f.code}: ${f.message}`);
    }
  } else {
    console.log(`\n  ${c("32", "✓ No schema ergonomics issues detected.")}`);
  }
  console.log("");
}

async function cmdRun(positional, flags) {
  const configPath = positional[0];
  if (!configPath) {
    throw new Error("Usage: mcpbench run <suite.json|yaml> [-o results.json] [--report report.html]");
  }
  const loaded = await loadConfig(configPath);
  const concurrency = flags.concurrency ? Number(flags.concurrency) : 1;
  const trials = flags.trials !== undefined ? Math.max(1, Number(flags.trials) || 1) : undefined;
  const executeTools = flags["no-execute-tools"] ? false : undefined;
  const referenceInputPricePer1M =
    flags["ref-price"] !== undefined ? Number(flags["ref-price"]) : undefined;

  console.log(`\n${c("1;36", "mcpbench run")} — ${loaded.data.name || path.basename(configPath)}`);

  const report = await runSuite(loaded.data, {
    baseDir: loaded.dir,
    concurrency,
    trials,
    executeTools,
    referenceInputPricePer1M,
    modelFilter: typeof flags.model === "string" ? flags.model : null,
    onProgress: ({ completed, total, record }) => {
      const tag =
        record.status === "pass" ? c("32", "PASS   ") :
        record.status === "abstained" ? c("36", "ABSTAIN") :
        record.status === "partial-args" ? c("33", "ARGS   ") :
        record.status === "wrong-tool" ? c("31", "WRONG  ") : c("35", "ERROR  ");
      const trialInfo = record.trialsCount > 1 ? ` pass^${record.trialsCount}=${record.passPowK}%` : "";
      const respInfo = record.responseTokens > 0 ? ` resp=${record.responseTokens}tok` : "";
      console.log(
        `  [${String(completed).padStart(2)}/${total}] ${tag} ${record.modelName.padEnd(22)} ${record.caseId.padEnd(28)} ${String(record.latencyMs + "ms").padStart(7)}${trialInfo}${respInfo}`
      );
    },
  });

  console.log(`\n${c("1", "Model Summary")}`);
  console.log(`  ${"MODEL".padEnd(24)} ${"TIER".padEnd(6)} ${"PASS@1".padStart(8)} ${"PASS^K".padStart(8)} ${"TOOL ACC".padStart(9)} ${"MEDIAN".padStart(8)} ${"$/SUCCESS".padStart(10)}`);
  console.log(`  ${"-".repeat(79)}`);
  for (const m of report.models) {
    const effCost =
      m.effectiveRefCostPerSuccessUsd !== null && m.effectiveRefCostPerSuccessUsd !== undefined
        ? `$${m.effectiveRefCostPerSuccessUsd.toFixed(4)}`
        : "n/a";
    console.log(
      `  ${m.name.slice(0, 23).padEnd(24)} ${String(m.tier || "heavy").padEnd(6)} ${(m.passAt1 + "%").padStart(8)} ${(m.passPowK + "%").padStart(8)} ${(m.toolAccuracy + "%").padStart(9)} ${(m.medianLatencyMs + "ms").padStart(8)} ${effCost.padStart(10)}`
    );
  }
  console.log(
    `\n  Schema Token Tax      : ${c("1", report.schemaAudit.estimatedTokens.toLocaleString() + " tok")} (Grade ${report.schemaAudit.grade}, ${report.schemaAudit.toolCount} tools)`
  );
  console.log(
    `  Response Payload Tax  : ${c("1", report.responseTokenTax.avgTokensPerCall + " avg / " + report.responseTokenTax.p95Tokens + " p95 / " + report.responseTokenTax.totalTokens.toLocaleString() + " total tok")} (${report.responseTokenTax.executedCalls} calls, est. $${report.responseTokenTax.combinedCostPer10kRunsUsd.toFixed(2)}/10k runs combined)`
  );
  console.log(
    `  Deferred tool_search  : Recall@3 ${c("1", report.toolSearch.recallAt3 + "%")} | Recall@5 ${c("1", report.toolSearch.recallAt5 + "%")} | MRR ${c("1", String(report.toolSearch.mrr))} | Deferred ${report.toolSearch.deferredContextTokens.toLocaleString()} tok vs Eager ${report.toolSearch.eagerContextTokens.toLocaleString()} tok`
  );

  if (typeof flags.out === "string") {
    await writeFile(path.resolve(flags.out), JSON.stringify(report, null, 2) + "\n", "utf8");
    console.log(`  Wrote JSON results → ${flags.out}`);
  }
  if (typeof flags.report === "string") {
    const html = generateHtmlReport(report);
    await writeFile(path.resolve(flags.report), html, "utf8");
    console.log(`  Wrote HTML report  → ${flags.report}`);
  }
  console.log("");
}

async function cmdCompare(positional, flags) {
  const [beforePath, afterPath] = positional;
  if (!beforePath || !afterPath) {
    throw new Error("Usage: mcpbench compare <before.json> <after.json> [--report diff.html] [-o diff.json] [--format terminal|markdown]");
  }
  const before = JSON.parse(await readFile(path.resolve(beforePath), "utf8"));
  const after = JSON.parse(await readFile(path.resolve(afterPath), "utf8"));

  const maxTokenGrowth = flags["max-token-growth"] !== undefined ? Number(flags["max-token-growth"]) : 250;
  const maxLatencyGrowthPct =
    flags["max-latency-growth-pct"] !== undefined ? Number(flags["max-latency-growth-pct"]) : null;
  const maxLatencyGrowthMs =
    flags["max-latency-growth-ms"] !== undefined ? Number(flags["max-latency-growth-ms"]) : null;
  const referenceInputPricePer1M = flags["ref-price"] !== undefined ? Number(flags["ref-price"]) : null;
  const comparison = compareRuns(before, after, {
    maxTokenGrowth,
    maxLatencyGrowthPct,
    maxLatencyGrowthMs,
    referenceInputPricePer1M,
  });

  if (flags.json) {
    console.log(JSON.stringify(comparison, null, 2));
  } else if (flags.format === "markdown" || flags.format === "md") {
    console.log(formatCompareMarkdown(comparison));
  } else {
    console.log(formatCompareTerminal(comparison, { color: USE_COLOR }));
  }

  const logNotice = flags.json ? console.error : console.log;

  if (typeof flags.out === "string") {
    await writeFile(path.resolve(flags.out), JSON.stringify(comparison, null, 2) + "\n", "utf8");
    logNotice(`  Wrote comparison JSON → ${flags.out}`);
  }

  if (typeof flags.report === "string") {
    const html = generateCompareHtmlReport(comparison);
    await writeFile(path.resolve(flags.report), html, "utf8");
    logNotice(`  Wrote Executive Diff HTML → ${flags.report} (${Buffer.byteLength(html, "utf8").toLocaleString()} bytes)`);
  }

  if (flags["fail-on-regression"] && comparison.hasRegression) {
    process.exitCode = 1;
  }
}

async function cmdStress(positional, flags) {
  const { server, baseDir } = await resolveServerTarget(positional, flags);
  const client = createMcpClient(server, baseDir);
  let tools = [];
  try {
    await client.connect();
    tools = await client.listTools();
  } finally {
    await client.close();
  }

  const pack = generateStressPack(tools, server);
  const json = JSON.stringify(pack, null, 2) + "\n";

  if (typeof flags.out === "string") {
    await writeFile(path.resolve(flags.out), json, "utf8");
    console.log(`Generated ${pack.cases.length} adversarial stress cases from ${tools.length} tools → ${flags.out}`);
  } else {
    process.stdout.write(json);
  }
}

async function cmdDiff(positional, flags) {
  const [basePath, headPath] = positional;
  if (!basePath || !headPath) {
    throw new Error("Usage: mcpbench diff <base.json> <head.json> [--fail-on-regression] [--format terminal|markdown]");
  }
  const base = JSON.parse(await readFile(path.resolve(basePath), "utf8"));
  const head = JSON.parse(await readFile(path.resolve(headPath), "utf8"));

  const maxTokenGrowth = flags["max-token-growth"] !== undefined ? Number(flags["max-token-growth"]) : 250;
  const maxLatencyGrowthPct =
    flags["max-latency-growth-pct"] !== undefined ? Number(flags["max-latency-growth-pct"]) : null;
  const maxLatencyGrowthMs =
    flags["max-latency-growth-ms"] !== undefined ? Number(flags["max-latency-growth-ms"]) : null;
  const diff = diffRuns(base, head, { maxTokenGrowth, maxLatencyGrowthPct, maxLatencyGrowthMs });

  if (flags.json) {
    console.log(JSON.stringify(diff, null, 2));
  } else if (flags.format === "markdown" || flags.format === "md") {
    console.log(formatDiffMarkdown(diff));
  } else {
    console.log(formatDiffTerminal(diff, { color: USE_COLOR }));
  }

  if (flags["fail-on-regression"] && diff.hasRegression) {
    process.exitCode = 1;
  }
}

async function cmdReport(positional, flags) {
  const resultsPath = positional[0];
  if (!resultsPath) {
    throw new Error("Usage: mcpbench report <results.json> [-o report.html]");
  }
  const report = JSON.parse(await readFile(path.resolve(resultsPath), "utf8"));
  const html = generateHtmlReport(report);
  const outPath = typeof flags.out === "string" ? flags.out : resultsPath.replace(/\.json$/i, "") + ".html";
  await writeFile(path.resolve(outPath), html, "utf8");
  console.log(`Generated interactive HTML matrix report → ${outPath} (${Buffer.byteLength(html, "utf8").toLocaleString()} bytes)`);
}

function cmdLicense() {
  const lic = resolveLicense();
  console.log(`\n${c("1;36", "mcpbench license")}`);
  console.log(`  License: ${c("1;32", lic.license || "MIT")} (100% open-source, uncrippled)`);
  console.log(`  Limits:  unlimited models, unlimited cases, unlimited trials, unlimited servers`);
  console.log("");
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help") {
    printHelp();
    return;
  }
  if (argv[0] === "-v" || argv[0] === "--version") {
    console.log(`mcpbench ${VERSION}`);
    return;
  }

  const command = argv[0];
  const { flags, positional } = parseFlags(argv.slice(1));
  if (flags.help) {
    printHelp();
    return;
  }

  switch (command) {
    case "audit":
      await cmdAudit(positional, flags);
      break;
    case "run":
      await cmdRun(positional, flags);
      break;
    case "compare":
      await cmdCompare(positional, flags);
      break;
    case "stress":
      await cmdStress(positional, flags);
      break;
    case "diff":
      await cmdDiff(positional, flags);
      break;
    case "report":
      await cmdReport(positional, flags);
      break;
    case "license":
      cmdLicense();
      break;
    default:
      throw new Error(`Unknown command "${command}". Run \`mcpbench --help\` for usage.`);
  }
}

main().catch((err) => {
  console.error(`${c("1;31", "Error:")} ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
