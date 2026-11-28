import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createMcpClient } from "../src/mcp-client.mjs";
import {
  tokenizeText,
  buildToolSearchIndex,
  searchToolsBm25,
  searchToolsRegex,
  searchToolsHybrid,
  generateIntentsFromCatalog,
  extractIntentsFromCases,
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

test("tokenizeText handles camelCase, acronyms, punctuation, stopwords, and stemming rules", () => {
  assert.deepEqual(
    tokenizeText("HTTPSProxyClient_getServiceLogs dry-run"),
    ["http", "proxy", "client", "get", "service", "log", "dry", "run"]
  );
  assert.deepEqual(
    tokenizeText("queries watches boxes flushes patches deployed running metrics class ops"),
    ["query", "watch", "box", "flush", "patch", "deploy", "runn", "metric", "class", "ops"]
  );
  assert.deepEqual(
    tokenizeText("the metrics for boxes", { removeStopwords: false, stem: false }),
    ["the", "metrics", "for", "boxes"]
  );
  assert.deepEqual(tokenizeText(""), []);
});

test("BM25, Regex, and Hybrid cover nested array schemas, edge queries, bonuses, RRF, and tie-breaks", () => {
  const nestedCatalog = [
    {
      name: "zeta_batch_sync",
      description: "Synchronize workspace records cleanly.",
      inputSchema: {
        type: "object",
        properties: {
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                strategy: { type: "string", enum: ["incremental", "full_snapshot"], description: "Replication mode." },
                nested1: {
                  type: "object",
                  properties: {
                    nested2: {
                      type: "object",
                      properties: {
                        nested3: {
                          type: "object",
                          properties: {
                            nested4: {
                              type: "object",
                              properties: {
                                nested5: {
                                  type: "object",
                                  properties: {
                                    tooDeepToken: { type: "string", description: "Should be skipped past depth 5" },
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    {
      name: "alpha_clone",
      description: "Identical capability description for tie breaking.",
      inputSchema: { type: "object", properties: { target: { type: "string" } } },
    },
    {
      name: "beta_clone",
      description: "Identical capability description for tie breaking.",
      inputSchema: { type: "object", properties: { target: { type: "string" } } },
    },
  ];

  const index = buildToolSearchIndex(nestedCatalog);

  // Empty catalog & empty query guards
  assert.deepEqual(searchToolsBm25([], "logs"), []);
  assert.deepEqual(searchToolsBm25(index, "   !!!   "), []);
  assert.deepEqual(searchToolsRegex([], "logs"), []);
  assert.deepEqual(searchToolsRegex(index, "   "), []);

  // Array items + enum values indexed; depth > 5 skipped
  const enumHits = searchToolsBm25(index, "full_snapshot replication");
  assert.equal(enumHits[0].name, "zeta_batch_sync");
  assert.deepEqual(searchToolsBm25(index, "tooDeepToken"), []);

  // Stopword-only query falls back to rawQueryTokens (matches 'for' in description -> none since desc removes stopwords,
  // so test against a tool whose name contains a stopword since nameTokens keeps stopwords)
  const stopwordCatalog = [
    { name: "where_is_file", description: "Locate path.", inputSchema: { type: "object", properties: {} } },
  ];
  assert.equal(searchToolsBm25(stopwordCatalog, "where is")[0].name, "where_is_file");

  // Exact tool name appearance adds +2.5 precision bonus and breaks ties
  const bonusHits = searchToolsBm25(index, "beta_clone identical capability");
  assert.equal(bonusHits[0].name, "beta_clone");
  assert.ok(bonusHits[0].score > bonusHits[1].score + 2.0);

  // Deterministic alphabetical tie-break on identical scores in BM25, Regex, and Hybrid
  const bm25Tie = searchToolsBm25(index, "identical capability tie", { topK: 0 });
  assert.deepEqual(bm25Tie.map((h) => h.name), ["alpha_clone", "beta_clone"]);

  const regexTie = searchToolsRegex(index, "identical capability", { topK: 0 });
  assert.deepEqual(regexTie.map((h) => h.name), ["alpha_clone", "beta_clone"]);

  const hybridTie = searchToolsHybrid(index, "identical capability", { topK: 0, rrfK: 10 });
  assert.deepEqual(hybridTie.map((h) => h.name), ["alpha_clone", "beta_clone"]);

  // Verify exact RRF weighting: 0.65 / (rrfK + 1) + 0.35 / (rrfK + 1) for rank 1 in both
  const expectedRank1 = Number((0.65 / 11 + 0.35 / 11).toFixed(5));
  assert.equal(hybridTie[0].score, expectedRank1);
  assert.equal(hybridTie[0].bm25Rank, 1);
  assert.equal(hybridTie[0].regexRank, 1);

  // Regex fallback for single-char / stopword query (terms.length === 0) and zero-width lookahead guard
  const literalFallback = searchToolsRegex(stopwordCatalog, "where");
  assert.equal(literalFallback[0].name, "where_is_file");
  const zeroWidth = searchToolsRegex(index, "(?=sync)");
  assert.ok(Array.isArray(zeroWidth));

  // Hybrid custom regexPattern override + exact-score alphabetical tie-break (0.65/(6+7) === 0.35/(6+1) === 0.05)
  const hybridCustomRe = searchToolsHybrid(index, "identical capability", {
    topK: 3,
    regexPattern: "zeta_batch_sync",
  });
  assert.ok(hybridCustomRe.some((h) => h.name === "zeta_batch_sync" && h.regexRank === 1));

  const tieCatalog = [
    ...Array.from({ length: 6 }, (_, i) => ({
      name: `bm25_top_${i}`,
      description: "signal ".repeat(8 - i),
      inputSchema: { type: "object", properties: {} },
    })),
    { name: "z_bm25_seventh", description: "padding ".repeat(10) + "signal", inputSchema: { type: "object", properties: {} } },
    { name: "a_regex_first", description: "orthogonly", inputSchema: { type: "object", properties: {} } },
  ];
  const rrfTie = searchToolsHybrid(tieCatalog, "signal", {
    topK: 0,
    regexPattern: "orthogonly",
    rrfK: 6,
  });
  const tiedPair = rrfTie.filter((h) => h.score === 0.05);
  assert.deepEqual(tiedPair.map((h) => h.name), ["a_regex_first", "z_bm25_seventh"]);
});

test("generateIntentsFromCatalog and extractIntentsFromCases cover sparse schemas and multi-step suites", () => {
  const mixedTools = [
    {
      name: "delete_bucket",
      description: "DESTRUCTIVE: delete_bucket permanently removes an object storage bucket. Extra detail.",
      inputSchema: { type: "object", required: ["bucketName"], properties: { bucketName: { type: "string" } } },
    },
    {
      name: "opaque_with_params",
      description: "Short",
      inputSchema: {
        type: "object",
        properties: {
          clusterId: { type: "string", description: "Target Kubernetes cluster ID." },
          dryRun: { type: "boolean", description: "No" },
        },
      },
    },
    {
      name: "completely_bare",
      description: "",
      inputSchema: { type: "object", properties: {} },
    },
  ];

  const intents = generateIntentsFromCatalog(mixedTools);
  assert.equal(intents.length, 3);
  assert.ok(!intents[0].query.includes("delete_bucket"));
  assert.ok(!intents[0].query.startsWith("DESTRUCTIVE:"));
  assert.ok(intents[0].query.includes("(bucketName)"));
  assert.equal(intents[1].query, "Perform action using Target Kubernetes cluster ID and dryRun");
  assert.equal(intents[2].query, "Execute server operation");
  assert.equal(intents[2].regexQuery, null);

  const extracted = extractIntentsFromCases([
    null,
    { id: "skip-abstain", prompt: "Tell a joke", expectNoTool: true, expectTool: "delete_bucket" },
    { id: "single", prompt: "Delete bucket alpha", expectTool: "delete_bucket", regexQuery: "bucket|storage" },
    {
      id: "multi",
      prompt: "Inspect then delete",
      expectTool: ["opaque_with_params", "delete_bucket"],
      steps: [
        { expectTool: "opaque_with_params" },
        { expectTool: ["completely_bare", "delete_bucket"] },
      ],
    },
  ]);
  assert.equal(extracted.length, 2);
  assert.equal(extracted[0].id, "case-intent-single");
  assert.equal(extracted[0].regexQuery, "bucket|storage");
  assert.deepEqual(extracted[1].expectedTools, ["opaque_with_params", "delete_bucket", "completely_bare"]);
});

test("evaluateToolSearch covers cases fallback, mode selection, alwaysLoadedTools, partial recall, and empty catalog", () => {
  const tools = [
    { name: "query_metrics", description: "Query p99 latency and error rate telemetry metrics.", inputSchema: { type: "object", properties: { service: { type: "string" } } } },
    { name: "fetch_logs", description: "Fetch runtime error logs and stack traces.", inputSchema: { type: "object", properties: { service: { type: "string" } } } },
    { name: "always_helper", description: "Unrelated opaque utility.", inputSchema: { type: "object", properties: {} } },
  ];

  // Empty catalog guard
  const emptyEval = evaluateToolSearch([]);
  assert.equal(emptyEval.toolCount, 0);
  assert.equal(emptyEval.recallAt5, 0);
  assert.equal(emptyEval.eagerContextTokens, 0);
  assert.equal(emptyEval.contextReductionPct, 0);

  // Case-derived intents + explicit bm25 and regex primary modes
  const cases = [
    { id: "c1", prompt: "Inspect p99 latency metrics", expectTool: "query_metrics" },
    { id: "c2", prompt: "Read runtime error logs", expectTool: "fetch_logs" },
    { id: "c3", prompt: "No tool needed", expectNoTool: true },
  ];
  const bm25Eval = evaluateToolSearch(tools, null, { mode: "bm25", cases, topK: 5 });
  assert.equal(bm25Eval.mode, "bm25");
  assert.equal(bm25Eval.intentSource, "cases");
  assert.equal(bm25Eval.intentCount, 2);
  assert.equal(bm25Eval.recallAt5, 100);

  const regexEval = evaluateToolSearch(tools, null, { mode: "regex", cases, topK: 5 });
  assert.equal(regexEval.mode, "regex");
  assert.equal(regexEval.recallAt5, 100);

  // alwaysLoadedTools boosts recall & sets rankOfFirstExpected=1 when search returns 0 hits for that tool,
  // while partial multi-tool recall reports 50% and populates missedIntents; alias intent keys also normalized
  const mixedIntents = [
    null,
    { prompt: "   ", tool: "query_metrics" },
    { id: "always-hit", prompt: "zzzzz unmatched query tokens", expectedTool: "always_helper" },
    { id: "partial", prompt: "query p99 latency metrics", expectTool: ["query_metrics", "nonexistent_tool"], regex: "latency" },
  ];
  const res = evaluateToolSearch(tools, mixedIntents, {
    mode: "bm25",
    topK: 2,
    alwaysLoadedTools: ["always_helper", "query_metrics"],
  });
  assert.equal(res.intentCount, 2);
  assert.equal(res.perIntent[0].rankOfFirstExpected, 1);
  assert.equal(res.perIntent[0].recallAt5, 100);
  assert.equal(res.perIntent[1].recallAt5, 50);
  assert.equal(res.perIntent[1].hitAt5, false);
  assert.equal(res.recallAt5, 75);
  assert.equal(res.missedIntents.length, 1);
  assert.equal(res.missedIntents[0].id, "partial");

  // Always-loaded tools must not be double-counted in deferredContextTokens
  const stubTok = estimateToolTokens(TOOL_SEARCH_STUB).estimatedTokens;
  const alwaysTok = estimateToolTokens(tools[0]).estimatedTokens + estimateToolTokens(tools[2]).estimatedTokens;
  assert.equal(res.perIntent[0].deferredTokensAt5, stubTok + alwaysTok);
});
