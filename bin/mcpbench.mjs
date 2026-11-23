#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "../src/yaml-lite.mjs";
import { createMcpClient } from "../src/mcp-client.mjs";
import { auditTools } from "../src/schema-audit.mjs";
import { runSuite } from "../src/runner.mjs";
import { generateStressPack } from "../src/stress-pack.mjs";
import { diffRuns, formatDiffMarkdown, formatDiffTerminal } from "../src/diff.mjs";
import { generateHtmlReport } from "../src/report-html.mjs";
import { resolveLicense } from "../src/license.mjs";

const VERSION = "0.1.0";
const USE_COLOR = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const c = (code, s) => (USE_COLOR ? `\x1b[${code}m${s}\x1b[0m` : String(s));

function printHelp() {
  console.log(`
${c("1;36", "mcpbench")} v${VERSION} — MCP tool-calling reliability benchmark & schema audit CLI

${c("1", "USAGE")}
  mcpbench <command> [options]

${c("1", "COMMANDS")}
  ${c("36", "audit")}  <config|url|--cmd ...>     Connect to an MCP server, inspect tools/list, score token tax (A–F)
  ${c("36", "run")}    <suite.json|yaml>          Run declarative multi-model tool-calling benchmark suite
  ${c("36", "stress")} <config|url|--cmd ...>     Auto-generate adversarial stress suite from live MCP tools
  ${c("36", "diff")}   <base.json> <head.json>    Compare two runs; exit 1 on pass-rate or schema-bloat regression
  ${c("36", "report")} <results.json>             Generate self-contained interactive dark-mode HTML matrix report
  ${c("36", "license")}                           Show active Free / Pro tier status

${c("1", "OPTIONS")}
  -o, --out <file>             Write output JSON / HTML file
  --report <file>              Also generate HTML report after \`run\`
  --concurrency <n>            Max concurrent LLM calls (default: 1)
  --model <ids>                Comma-separated subset of model IDs to run
  --format <terminal|markdown> Output format for \`diff\` (default: terminal)
  --fail-on-regression         Exit with code 1 if \`diff\` detects regression
  --max-token-growth <n>       Schema token growth threshold for \`diff\` (default: 250)
  --json                       Emit machine-readable JSON for \`audit\` / \`diff\`
  -h, --help                   Show help
  -v, --version                Show version

${c("1", "EXAMPLES")}
  mcpbench audit examples/ops-suite.json
  mcpbench audit --cmd "node examples/demo-ops-mcp.mjs"
  mcpbench run examples/ops-suite.json -o results.json --report report.html
  mcpbench stress examples/ops-suite.json -o stress-suite.json
  mcpbench diff base.json head.json --fail-on-regression --format markdown
  mcpbench report results.json -o report.html
`);
}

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
        if (next !== undefined && !next.startsWith("-")) {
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
      if ((key === "out") && next !== undefined && !next.startsWith("-")) {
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
    };
  }
  const target = positional[0];
  if (!target) {
    throw new Error("Provide a suite config path, HTTP MCP URL, or --cmd \"<server command>\"");
  }
  if (/^https?:\/\//i.test(target)) {
    return {
      server: { transport: "http", url: target },
      baseDir: process.cwd(),
    };
  }
  if (existsSync(target) && /\.(json|ya?ml)$/i.test(target)) {
    const loaded = await loadConfig(target);
    if (!loaded.data?.server) {
      throw new Error(`Config file ${target} does not contain a \`server\` object.`);
    }
    return { server: loaded.data.server, baseDir: loaded.dir };
  }
  // Treat remaining positional args as direct stdio command + args
  return {
    server: { transport: "stdio", command: target, args: positional.slice(1) },
    baseDir: process.cwd(),
  };
}

async function cmdAudit(positional, flags) {
  const { server, baseDir } = await resolveServerTarget(positional, flags);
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

  const audit = auditTools(tools);
  const payload = { serverInfo, protocolVersion, audit };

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
    `  Grade: ${c(gradeColor, audit.grade)} (${audit.score}/100)  |  Tools: ${audit.toolCount}  |  Est. Token Tax: ${c("1", audit.estimatedTokens.toLocaleString())} tok (${audit.manifestBytes.toLocaleString()} bytes)\n`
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

  console.log(`\n${c("1;36", "mcpbench run")} — ${loaded.data.name || path.basename(configPath)}`);

  const report = await runSuite(loaded.data, {
    baseDir: loaded.dir,
    concurrency,
    modelFilter: typeof flags.model === "string" ? flags.model : null,
    onProgress: ({ completed, total, record }) => {
      const tag =
        record.status === "pass" ? c("32", "PASS   ") :
        record.status === "abstained" ? c("36", "ABSTAIN") :
        record.status === "partial-args" ? c("33", "ARGS   ") :
        record.status === "wrong-tool" ? c("31", "WRONG  ") : c("35", "ERROR  ");
      console.log(
        `  [${String(completed).padStart(2)}/${total}] ${tag} ${record.modelName.padEnd(22)} ${record.caseId.padEnd(28)} ${String(record.latencyMs + "ms").padStart(7)}`
      );
    },
  });

  if (report.license.warnings.length > 0) {
    for (const w of report.license.warnings) {
      console.log(`  ${c("33", "Note:")} ${w}`);
    }
  }

  console.log(`\n${c("1", "Model Summary")}`);
  console.log(`  ${"MODEL".padEnd(24)} ${"PASS %".padStart(8)} ${"TOOL ACC".padStart(9)} ${"ARG VALID".padStart(10)} ${"ABSTAIN".padStart(8)} ${"MEDIAN".padStart(9)}`);
  console.log(`  ${"-".repeat(74)}`);
  for (const m of report.models) {
    const absStr = m.abstentionRate === null ? "n/a" : `${m.abstentionRate}%`;
    console.log(
      `  ${m.name.slice(0, 23).padEnd(24)} ${(m.passRate + "%").padStart(8)} ${(m.toolAccuracy + "%").padStart(9)} ${(m.argValidity + "%").padStart(10)} ${absStr.padStart(8)} ${(m.medianLatencyMs + "ms").padStart(9)}`
    );
  }
  console.log(
    `\n  Schema Token Tax: ${c("1", report.schemaAudit.estimatedTokens + " tok")} (Grade ${report.schemaAudit.grade}, ${report.schemaAudit.toolCount} tools)`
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
  const diff = diffRuns(base, head, { maxTokenGrowth });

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
  console.log(`  Tier:   ${c(lic.tier === "pro" ? "1;32" : "1;33", lic.tier.toUpperCase())}`);
  console.log(`  Source: ${lic.source}`);
  if (lic.keyPreview) console.log(`  Key:    ${lic.keyPreview}`);
  console.log(`  Limits: models=${lic.limits.maxModels}, cases=${lic.limits.maxCases}, servers=${lic.limits.maxServers}`);
  if (lic.warning) console.log(`  ${c("33", "Warning:")} ${lic.warning}`);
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
