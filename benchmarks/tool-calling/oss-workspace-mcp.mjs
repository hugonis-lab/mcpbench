#!/usr/bin/env node
/**
 * Reproducible zero-dependency MCP stdio server serving verbatim tool manifests
 * harvested from real open-source MCP servers (Filesystem, Git, Playwright,
 * Memory, Fetch — and optionally Notion, GitHub, Everything, Slack via --with-bloat).
 *
 * Used by benchmarks/tool-calling/{suite,bloat-stress-suite}.json for
 * deterministic, zero-side-effect multi-model tool-calling evaluation.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const withBloat = process.argv.includes("--with-bloat");

const core = JSON.parse(readFileSync(path.join(__dirname, "schemas-core.json"), "utf8"));
const bloat = withBloat
  ? JSON.parse(readFileSync(path.join(__dirname, "schemas-bloat.json"), "utf8"))
  : { tools: [] };

const TOOLS = [...core.tools, ...bloat.tools];

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\n")) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    handle(msg);
  }
});

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function handle(msg) {
  const { id, method, params } = msg;
  if (method === "notifications/initialized" || id === undefined) return;

  if (method === "initialize") {
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion || "2025-03-26",
        capabilities: { tools: { listChanged: false } },
        serverInfo: {
          name: withBloat ? "oss-workspace-mcp-bloated" : "oss-workspace-mcp",
          version: "2026.11.23",
        },
      },
    });
  }

  if (method === "tools/list") {
    return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
  }

  if (method === "tools/call") {
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify({ ok: true, simulated: true, tool: params?.name, arguments: params?.arguments || {} }),
          },
        ],
      },
    });
  }

  return send({
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  });
}
