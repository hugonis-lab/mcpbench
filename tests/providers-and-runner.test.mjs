import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { invokeModel, isLocalEndpoint } from "../src/providers.mjs";
import {
  runSuite,
  sanitizeBaseUrlForReport,
  DEFAULT_SYSTEM_PROMPT,
  DEFAULT_SINGLE_TURN_SYSTEM_PROMPT,
  resolveDefaultSystemPrompt,
} from "../src/runner.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES_DIR = path.resolve(__dirname, "../examples");

test("invokeModel supports OpenAI-compatible and Anthropic Messages tool-calling APIs", async () => {
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const body = JSON.parse(raw);
      if (req.url.endsWith("/chat/completions")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          model: body.model,
          choices: [{
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: "",
              tool_calls: [{
                id: "call_1",
                type: "function",
                function: {
                  name: "scale_replicas",
                  arguments: JSON.stringify({ service: "api", environment: "production", replicas: 6 }),
                },
              }],
            },
          }],
          usage: {
            prompt_tokens: 500,
            completion_tokens: 40,
            total_tokens: 540,
            completion_tokens_details: { reasoning_tokens: 12 },
          },
        }));
        return;
      }

      if (req.url.endsWith("/messages")) {
        assert.equal(req.headers["x-api-key"], "test-anthropic-key");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          model: body.model,
          stop_reason: "tool_use",
          content: [
            { type: "text", text: "Scaling now." },
            {
              type: "tool_use",
              id: "toolu_1",
              name: "scale_replicas",
              input: { service: "api", environment: "staging", replicas: 3 },
            },
          ],
          usage: { input_tokens: 450, output_tokens: 55 },
        }));
        return;
      }

      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const oai = await invokeModel(
      {
        provider: "openai-compatible",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        model: "mock-local",
        reasoningEffort: "low",
      },
      { prompt: "Scale api", tools: [] }
    );
    assert.equal(oai.error, null);
    assert.equal(oai.toolCalls.length, 1);
    assert.equal(oai.toolCalls[0].name, "scale_replicas");
    assert.equal(oai.toolCalls[0].arguments.replicas, 6);
    assert.equal(oai.usage.reasoningTokens, 12);
    assert.equal(oai.estimatedCostUsd, 0);

    const ant = await invokeModel(
      {
        provider: "anthropic",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        model: "claude-sonnet-4",
        apiKey: "test-anthropic-key",
      },
      { prompt: "Scale api", tools: [] }
    );
    assert.equal(ant.error, null);
    assert.equal(ant.toolCalls.length, 1);
    assert.equal(ant.toolCalls[0].arguments.environment, "staging");
    assert.equal(ant.assistantText, "Scaling now.");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("runSuite orchestrates live MCP stdio server, schema audit, and multi-model evaluation", async () => {
  const report = await runSuite(
    {
      name: "Mock End-to-End Suite",
      server: { transport: "stdio", command: "node", args: ["./demo-ops-mcp.mjs"] },
      models: [{ id: "mock-m1", name: "Mock M1", model: "mock-m1" }],
      cases: [
        {
          id: "c1",
          name: "Scale replicas",
          prompt: "Scale billing-api to 5 in staging",
          expectTool: "scale_replicas",
          expectArgs: { service: "billing-api", environment: "staging", replicas: 5 },
        },
        {
          id: "c2",
          name: "Abstain",
          prompt: "Tell me a fun fact",
          expectNoTool: true,
        },
      ],
    },
    {
      baseDir: EXAMPLES_DIR,
      invokeFn: async (_model, { prompt }) => {
        if (prompt.includes("Scale")) {
          return {
            toolCalls: [{ name: "scale_replicas", jsonValid: true, arguments: { service: "billing-api", environment: "staging", replicas: 5 } }],
            assistantText: "",
            latencyMs: 120,
            usage: { promptTokens: 300, completionTokens: 25, reasoningTokens: 0, totalTokens: 325 },
            estimatedCostUsd: 0,
            finishReason: "tool_calls",
            error: null,
          };
        }
        return {
          toolCalls: [],
          assistantText: "Octopuses have three hearts.",
          latencyMs: 95,
          usage: { promptTokens: 300, completionTokens: 15, reasoningTokens: 0, totalTokens: 315 },
          estimatedCostUsd: 0,
          finishReason: "stop",
          error: null,
        };
      },
    }
  );

  assert.equal(report.schemaVersion, "mcpbench/v2");
  assert.equal(report.schemaAudit.toolCount, 10);
  assert.equal(report.summary.overallPassRate, 100);
  assert.equal(report.models[0].abstentionRate, 100);
  assert.equal(report.results.length, 2);
  assert.equal(report.responseTokenTax.executedCalls, 1);
  assert.ok(report.responseTokenTax.totalTokens > 20);
  assert.ok(report.toolSearch.recallAt5 > 0);
  assert.ok(report.toolSearch.deferredContextTokens < report.toolSearch.eagerContextTokens);
});

test("invokeModel translates multi-turn tool conversation messages for OpenAI and Anthropic", async () => {
  const seenPayloads = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const body = JSON.parse(raw);
      seenPayloads.push({ path: req.url, body });
      if (req.url.endsWith("/chat/completions")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          model: body.model,
          choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Done." } }],
          usage: { prompt_tokens: 600, completion_tokens: 20, total_tokens: 620 },
        }));
        return;
      }
      if (req.url.endsWith("/messages")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          model: body.model,
          stop_reason: "end_turn",
          content: [{ type: "text", text: "Done." }],
          usage: { input_tokens: 600, output_tokens: 20 },
        }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  const messages = [
    { role: "user", content: "Check metrics then logs" },
    {
      role: "assistant",
      content: "Checking metrics",
      toolCalls: [{ id: "tc_1", name: "query_metrics", arguments: { service: "api" } }],
    },
    { role: "tool", toolCallId: "tc_1", toolName: "query_metrics", content: '{"p99":1800}' },
  ];

  try {
    await invokeModel(
      { provider: "openai-compatible", baseUrl: `http://127.0.0.1:${port}/v1`, model: "gpt-4.1-mini" },
      { systemPrompt: "Sys", prompt: "Check metrics then logs", messages, tools: [] }
    );
    await invokeModel(
      { provider: "anthropic", baseUrl: `http://127.0.0.1:${port}/v1`, model: "claude-sonnet-4", apiKey: "k" },
      { systemPrompt: "Sys", prompt: "Check metrics then logs", messages, tools: [] }
    );

    const oaiMsgs = seenPayloads[0].body.messages;
    assert.equal(oaiMsgs[0].role, "system");
    assert.equal(oaiMsgs[2].role, "assistant");
    assert.equal(oaiMsgs[2].tool_calls[0].id, "tc_1");
    assert.equal(oaiMsgs[3].role, "tool");
    assert.equal(oaiMsgs[3].tool_call_id, "tc_1");

    const antMsgs = seenPayloads[1].body.messages;
    assert.equal(antMsgs[1].role, "assistant");
    assert.equal(antMsgs[1].content[1].type, "tool_use");
    assert.equal(antMsgs[2].role, "user");
    assert.equal(antMsgs[2].content[0].type, "tool_result");
    assert.equal(antMsgs[2].content[0].tool_use_id, "tc_1");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("sanitizeBaseUrlForReport redacts private/LAN/tailnet hosts and credentials", () => {
  assert.equal(sanitizeBaseUrlForReport("http://127.0.0.1:8010/v1"), "http://127.0.0.1:8010/v1");
  assert.equal(sanitizeBaseUrlForReport("https://api.openai.com/v1"), "https://api.openai.com/v1");
  const singleLabel = ["http://", "gpu-worker", ":8010/v1"].join("");
  const privateIp = ["http://", "10", ".0.0.42", ":8000/v1"].join("");
  const tailnetHost = ["https://", "node.example.", "ts", ".net/v1"].join("");
  assert.equal(sanitizeBaseUrlForReport(singleLabel), "[private-local-endpoint]");
  assert.equal(sanitizeBaseUrlForReport(privateIp), "[private-local-endpoint]");
  assert.equal(sanitizeBaseUrlForReport(tailnetHost), "[private-local-endpoint]");
  assert.equal(sanitizeBaseUrlForReport(null), null);
});

test("isLocalEndpoint classifies loopback, RFC1918, CGNAT, and private hosts accurately", () => {
  assert.equal(isLocalEndpoint("http://127.0.0.1:8010/v1"), true);
  assert.equal(isLocalEndpoint("http://localhost:8010/v1"), true);
  assert.equal(isLocalEndpoint("http://[::1]:8010/v1"), true);
  assert.equal(isLocalEndpoint(["http://", "192", ".168.1.50:8000/v1"].join("")), true);
  assert.equal(isLocalEndpoint(["http://", "10", ".0.0.5:8000/v1"].join("")), true);
  assert.equal(isLocalEndpoint(["http://", "100", ".64.0.10:8000/v1"].join("")), true);
  assert.equal(isLocalEndpoint("https://api.openai.com/v1"), false);
  assert.equal(isLocalEndpoint("https://api.anthropic.com/v1"), false);
});

test("invokeModel honors OPENAI_BASE_URL and ANTHROPIC_BASE_URL 12-factor fallbacks", async () => {
  const hitPaths = [];
  const server = http.createServer((req, res) => {
    hitPaths.push(req.url);
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url.endsWith("/messages")) {
        res.end(JSON.stringify({ model: "claude-haiku-4", stop_reason: "end_turn", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 10, output_tokens: 5 } }));
      } else {
        res.end(JSON.stringify({ model: "gpt-4.1-mini", choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ok" } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
      }
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/v1`;

  try {
    const oai = await invokeModel(
      { provider: "openai-compatible", model: "gpt-4.1-mini" },
      { prompt: "hi", tools: [], env: { OPENAI_BASE_URL: base, OPENAI_API_KEY: "test-key" } }
    );
    assert.equal(oai.error, null);

    const ant = await invokeModel(
      { provider: "anthropic", model: "claude-haiku-4" },
      { prompt: "hi", tools: [], env: { ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: "test-key" } }
    );
    assert.equal(ant.error, null);
    assert.deepEqual(hitPaths, ["/v1/chat/completions", "/v1/messages"]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("runSuite defaults single-turn cases to direct-execution prompt and multi-step cases to standard prompt", async () => {
  assert.equal(resolveDefaultSystemPrompt(false), DEFAULT_SINGLE_TURN_SYSTEM_PROMPT);
  assert.equal(resolveDefaultSystemPrompt(true), DEFAULT_SYSTEM_PROMPT);

  const seenPrompts = new Map();
  await runSuite(
    {
      name: "Default Prompt Mode Test",
      server: { transport: "stdio", command: "node", args: ["./demo-ops-mcp.mjs"] },
      models: [{ id: "mock-m1", name: "Mock M1", model: "mock-m1" }],
      cases: [
        {
          id: "single-step",
          prompt: "Scale billing-api to 5 in staging",
          expectTool: "scale_replicas",
        },
        {
          id: "multi-step",
          prompt: "Check health then scale billing-api",
          steps: [{ expectTool: "scale_replicas" }],
          maxTurns: 2,
        },
        {
          id: "case-override",
          systemPrompt: "Custom case prompt",
          prompt: "Abstain",
          expectNoTool: true,
        },
      ],
    },
    {
      baseDir: EXAMPLES_DIR,
      invokeFn: async (_model, { systemPrompt, prompt, turn }) => {
        const key = prompt.includes("Check health") ? "multi-step" : prompt.includes("Abstain") ? "case-override" : "single-step";
        if (!seenPrompts.has(key)) seenPrompts.set(key, systemPrompt);
        if (key === "case-override" || turn > 1) {
          return {
            toolCalls: [],
            assistantText: "Done",
            latencyMs: 10,
            usage: { promptTokens: 50, completionTokens: 5, reasoningTokens: 0, totalTokens: 55 },
            estimatedCostUsd: 0,
            finishReason: "stop",
            error: null,
          };
        }
        return {
          toolCalls: [{ id: "c1", name: "scale_replicas", jsonValid: true, arguments: { service: "billing-api", environment: "staging", replicas: 5 } }],
          assistantText: "",
          latencyMs: 10,
          usage: { promptTokens: 50, completionTokens: 10, reasoningTokens: 0, totalTokens: 60 },
          estimatedCostUsd: 0,
          finishReason: "tool_calls",
          error: null,
        };
      },
    }
  );

  assert.equal(seenPrompts.get("single-step"), DEFAULT_SINGLE_TURN_SYSTEM_PROMPT);
  assert.equal(seenPrompts.get("multi-step"), DEFAULT_SYSTEM_PROMPT);
  assert.equal(seenPrompts.get("case-override"), "Custom case prompt");
});
