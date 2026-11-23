import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { invokeModel } from "../src/providers.mjs";
import { runSuite, sanitizeBaseUrlForReport } from "../src/runner.mjs";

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

  assert.equal(report.schemaVersion, "mcpbench/v1");
  assert.equal(report.schemaAudit.toolCount, 10);
  assert.equal(report.summary.overallPassRate, 100);
  assert.equal(report.models[0].abstentionRate, 100);
  assert.equal(report.results.length, 2);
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
