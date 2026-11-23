import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createMcpClient, parseSseJsonRpc } from "../src/mcp-client.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEMO_SERVER = path.resolve(__dirname, "../examples/demo-ops-mcp.mjs");

test("StdioMcpClient connects, lists 10 tools, calls a tool, and closes cleanly", async () => {
  const client = createMcpClient({
    transport: "stdio",
    command: "node",
    args: [DEMO_SERVER],
    timeoutMs: 5000,
  });

  try {
    const init = await client.connect();
    assert.equal(init.serverInfo.name, "ops-control-mcp");

    const tools = await client.listTools();
    assert.equal(tools.length, 10);
    assert.ok(tools.some((t) => t.name === "deploy_service"));
    assert.ok(tools.some((t) => t.name === "delete_cluster"));

    const callRes = await client.callTool("scale_replicas", {
      service: "billing-api",
      environment: "staging",
      replicas: 4,
    });
    assert.ok(Array.isArray(callRes.content));
    const parsed = JSON.parse(callRes.content[0].text);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.tool, "scale_replicas");
    assert.equal(parsed.args.replicas, 4);

    await assert.rejects(
      () => client.callTool("nonexistent_tool", {}),
      /Unknown tool/
    );
  } finally {
    await client.close();
  }
});

test("HttpMcpClient handles Streamable HTTP JSON and text/event-stream SSE responses", async () => {
  let seenSessionHeader = null;

  const server = http.createServer((req, res) => {
    if (req.method === "DELETE") {
      res.writeHead(204);
      res.end();
      return;
    }

    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const body = JSON.parse(raw);
      if (body.method === "initialize") {
        res.writeHead(200, {
          "content-type": "application/json",
          "mcp-session-id": "sess-test-42",
        });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              protocolVersion: "2025-03-26",
              capabilities: { tools: {} },
              serverInfo: { name: "http-mock-mcp", version: "0.1.0" },
            },
          })
        );
        return;
      }
      if (body.method === "notifications/initialized") {
        seenSessionHeader = req.headers["mcp-session-id"];
        res.writeHead(202);
        res.end();
        return;
      }
      if (body.method === "tools/list") {
        seenSessionHeader = req.headers["mcp-session-id"];
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              tools: [
                {
                  name: "ping_host",
                  description: "Ping a remote host and return latency",
                  inputSchema: {
                    type: "object",
                    required: ["host"],
                    properties: { host: { type: "string", description: "Hostname" } },
                  },
                },
              ],
            },
          })}\n\n`
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  const client = createMcpClient({
    transport: "http",
    url: `http://127.0.0.1:${port}/mcp`,
    timeoutMs: 5000,
  });

  try {
    await client.connect();
    assert.equal(client.serverInfo.name, "http-mock-mcp");
    const tools = await client.listTools();
    assert.equal(tools.length, 1);
    assert.equal(tools[0].name, "ping_host");
    assert.equal(seenSessionHeader, "sess-test-42");
  } finally {
    await client.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("parseSseJsonRpc extracts matching JSON-RPC id across multiple SSE events", () => {
  const sse = [
    'event: log\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{"p":1}}\n\n',
    'event: message\ndata: {"jsonrpc":"2.0","id":7,"result":{"ok":true}}\n\n',
  ].join("");
  const parsed = parseSseJsonRpc(sse, 7);
  assert.equal(parsed.id, 7);
  assert.equal(parsed.result.ok, true);
});
