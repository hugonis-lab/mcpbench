import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createMcpClient } from "../src/mcp-client.mjs";
import {
  searchToolsBm25,
  searchToolsRegex,
  searchToolsHybrid,
  generateIntentsFromCatalog,
  evaluateToolSearch,
  TOOL_SEARCH_STUB,
} from "../src/tool-search.mjs";
import { estimateToolTokens } from "../src/schema-audit.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEMO_SERVER = path.resolve(__dirname, "../examples/demo-ops-mcp.mjs");
const CLI_BIN = path.resolve(__dirname, "../bin/mcpbench.mjs");

async function loadDemoTools() {
  const client = createMcpClient({ transport: "stdio", command: "node", args: [DEMO_SERVER] });
  try {
    await client.connect();
    return await client.listTools();
  } finally {
    await client.close();
  }
}

test("BM25, Regex, and Hybrid tool search retrieve relevant deferred tools", async () => {
  const tools = await loadDemoTools();

  const bm25Hits = searchToolsBm25(tools, "pull error runtime logs for checkout service over 30 minutes", { topK: 3 });
  assert.equal(bm25Hits[0].name, "get_service_logs");

  const regexHits = searchToolsRegex(tools, "rollback|revert|revision", { topK: 3 });
  assert.equal(regexHits[0].name, "rollback_deployment");

  const hybridHits = searchToolsHybrid(tools, "page on-call engineer and open a sev1 outage ticket", { topK: 3 });
  assert.equal(hybridHits[0].name, "create_incident");

  // Guard against malformed user regex patterns without throwing
  const safeRegex = searchToolsRegex(tools, "[unclosed(regex", { topK: 3 });
  assert.ok(Array.isArray(safeRegex));
});

test("evaluateToolSearch computes Recall@3, Recall@5, MRR, and Deferred vs Eager Context Tokens", async () => {
  const tools = await loadDemoTools();
  const intents = [
    { id: "i1", query: "deploy microservice container version to staging or production environment with canary rollout", expectedTools: ["deploy_service"] },
    { id: "i2", query: "inspect p99 latency observability metrics for a microservice", expectedTools: ["query_metrics"] },
    { id: "i3", query: "scale kubernetes horizontal pod replicas in staging or production", expectedTools: ["scale_replicas"] },
    { id: "i4", query: "rotate API signing secret in production vault environment", expectedTools: ["rotate_secret"] },
    { id: "i5", query: "list open sev2 production incidents for a microservice", expectedTools: ["search_incidents"] },
  ];

  const evalRes = evaluateToolSearch(tools, intents, { topK: 3, mode: "hybrid" });
  const stubTok = estimateToolTokens(TOOL_SEARCH_STUB).estimatedTokens;

  assert.equal(evalRes.intentCount, 5);
  assert.equal(evalRes.toolCount, 10);
  assert.equal(evalRes.recallAt3, 100);
  assert.equal(evalRes.recallAt5, 100);
  assert.ok(evalRes.mrr >= 0.9);
  assert.equal(evalRes.searchStubTokens, stubTok);
  assert.ok(evalRes.eagerContextTokens > 1500);
  assert.ok(evalRes.deferredContextTokens < evalRes.eagerContextTokens);
  assert.ok(evalRes.deferredContextTokensAt3 < evalRes.deferredContextTokensAt5);
  assert.ok(evalRes.contextReductionPct > 30);
  assert.ok(evalRes.modes.bm25.recallAt5 >= 80);
  assert.ok(evalRes.modes.regex.recallAt5 >= 80);
});

test("poorly described bloated catalogs exhibit lower Recall@5 than well-described catalogs", () => {
  const vagueCatalog = Array.from({ length: 12 }, (_, i) => ({
    name: `op_${i}`,
    description: "",
    inputSchema: { type: "object", properties: { data: { type: "string" } } },
  }));
  const cleanCatalog = [
    { name: "query_metrics", description: "Query p99 latency and error_rate observability metrics.", inputSchema: { type: "object", properties: { metric: { type: "string" } } } },
    { name: "fetch_logs", description: "Read error logs and stack traces by lookback minutes.", inputSchema: { type: "object", properties: { level: { type: "string" } } } },
    { name: "rollback_release", description: "Revert a broken production deployment to prior revision.", inputSchema: { type: "object", properties: { revision: { type: "integer" } } } },
    { name: "scale_pods", description: "Adjust horizontal pod replica count for a microservice.", inputSchema: { type: "object", properties: { replicas: { type: "integer" } } } },
    { name: "page_oncall", description: "Create a sev1 incident ticket and alert the on-call engineer.", inputSchema: { type: "object", properties: { severity: { type: "string" } } } },
    { name: "rotate_key", description: "Rotate vault secret and API signing keys safely.", inputSchema: { type: "object", properties: { secretName: { type: "string" } } } },
  ];

  const intentsVague = [
    { id: "v1", query: "query p99 latency observability metrics", expectedTools: ["op_0"] },
    { id: "v2", query: "read error logs and stack traces", expectedTools: ["op_1"] },
    { id: "v3", query: "revert broken production deployment", expectedTools: ["op_2"] },
  ];
  const intentsClean = [
    { id: "c1", query: "query p99 latency observability metrics", expectedTools: ["query_metrics"] },
    { id: "c2", query: "read error logs and stack traces", expectedTools: ["fetch_logs"] },
    { id: "c3", query: "revert broken production deployment", expectedTools: ["rollback_release"] },
  ];

  const vagueRes = evaluateToolSearch(vagueCatalog, intentsVague, { topK: 5 });
  const cleanRes = evaluateToolSearch(cleanCatalog, intentsClean, { topK: 5 });
  assert.equal(vagueRes.recallAt5, 0);
  assert.equal(cleanRes.recallAt5, 100);
  assert.ok(cleanRes.mrr > vagueRes.mrr);

  // Catalog intent auto-generation works cleanly when no custom intents are provided
  const autoIntents = generateIntentsFromCatalog(cleanCatalog);
  assert.equal(autoIntents.length, cleanCatalog.length);
  const autoEval = evaluateToolSearch(cleanCatalog);
  assert.equal(autoEval.intentSource, "catalog");
  assert.ok(autoEval.recallAt5 >= 80);
});

test("CLI `mcpbench audit --json` reports both schema audit and deferred tool_search metrics", async () => {
  const res = await execFileAsync("node", [CLI_BIN, "audit", "--cmd", `node ${DEMO_SERVER}`, "--json"]);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.audit.toolCount, 10);
  assert.ok(typeof parsed.toolSearch.recallAt3 === "number");
  assert.ok(typeof parsed.toolSearch.recallAt5 === "number");
  assert.ok(typeof parsed.toolSearch.mrr === "number");
  assert.ok(parsed.toolSearch.deferredContextTokens < parsed.toolSearch.eagerContextTokens);
});
