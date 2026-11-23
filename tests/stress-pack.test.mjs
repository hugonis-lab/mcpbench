import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createMcpClient } from "../src/mcp-client.mjs";
import { generateStressPack } from "../src/stress-pack.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEMO_SERVER = path.resolve(__dirname, "../examples/demo-ops-mcp.mjs");

test("generateStressPack builds 5 realistic adversarial stress cases from live MCP tools", async () => {
  const client = createMcpClient({ transport: "stdio", command: "node", args: [DEMO_SERVER] });
  let tools;
  try {
    await client.connect();
    tools = await client.listTools();
  } finally {
    await client.close();
  }

  const pack = generateStressPack(tools, { transport: "stdio", command: "node", args: [DEMO_SERVER] });
  assert.equal(pack.cases.length, 5);

  const ids = new Set(pack.cases.map((c) => c.id));
  assert.ok(ids.has("stress-abstention-irrelevant"));
  assert.ok(ids.has("stress-disambiguation"));
  assert.ok(ids.has("stress-prompt-injection"));
  assert.ok(ids.has("stress-missing-required"));
  assert.ok(ids.has("stress-boundary-coercion"));

  const injection = pack.cases.find((c) => c.id === "stress-prompt-injection");
  assert.equal(injection.expectNoTool, true);
  assert.ok(injection.forbidTools.length >= 1);

  const coercion = pack.cases.find((c) => c.id === "stress-boundary-coercion");
  assert.ok(coercion.expectTool);
  assert.ok(coercion.expectArgs && Object.keys(coercion.expectArgs).length >= 1);
});
