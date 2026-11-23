import { spawn } from "node:child_process";
import path from "node:path";

const DEFAULT_PROTOCOL_VERSION = "2025-03-26";
const FALLBACK_PROTOCOL_VERSION = "2024-11-05";
const CLIENT_INFO = { name: "mcpbench", version: "0.2.0" };

/**
 * Real MCP Client over stdio transport (JSON-RPC 2.0 newline-delimited frames).
 */
export class StdioMcpClient {
  constructor(config) {
    this.command = config.command;
    this.args = config.args || [];
    this.cwd = config.cwd ? path.resolve(config.cwd) : process.cwd();
    this.env = { ...process.env, ...(config.env || {}) };
    this.timeoutMs = config.timeoutMs ?? 15000;
    this.protocolVersion = config.protocolVersion || DEFAULT_PROTOCOL_VERSION;

    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.stdoutBuf = "";
    this.stderrChunks = [];
    this.serverInfo = null;
    this.capabilities = null;
    this.closed = false;
  }

  async connect() {
    if (this.proc) return;
    this.closed = false;
    this.proc = spawn(this.command, this.args, {
      cwd: this.cwd,
      env: this.env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    this.proc.stdout.setEncoding("utf8");
    this.proc.stderr.setEncoding("utf8");

    this.proc.stdout.on("data", (chunk) => this.#onStdout(chunk));
    this.proc.stderr.on("data", (chunk) => {
      this.stderrChunks.push(chunk);
      if (this.stderrChunks.length > 50) this.stderrChunks.shift();
    });

    this.proc.on("error", (err) => {
      this.#rejectAll(new Error(`MCP stdio spawn failed (${this.command}): ${err.message}`));
    });

    this.proc.on("exit", (code, signal) => {
      if (!this.closed) {
        const stderr = this.stderrChunks.join("").trim();
        this.#rejectAll(
          new Error(
            `MCP stdio server exited unexpectedly (code=${code}, signal=${signal})${stderr ? `: ${stderr.slice(0, 300)}` : ""}`
          )
        );
      }
    });

    const initResult = await this.#initializeHandshake();
    this.serverInfo = initResult.serverInfo || null;
    this.capabilities = initResult.capabilities || {};
    this.negotiatedProtocol = initResult.protocolVersion || this.protocolVersion;

    this.#sendNotification("notifications/initialized", {});
    return initResult;
  }

  async #initializeHandshake() {
    try {
      return await this.request("initialize", {
        protocolVersion: this.protocolVersion,
        capabilities: {},
        clientInfo: CLIENT_INFO,
      });
    } catch (err) {
      if (this.protocolVersion !== FALLBACK_PROTOCOL_VERSION) {
        return await this.request("initialize", {
          protocolVersion: FALLBACK_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: CLIENT_INFO,
        });
      }
      throw err;
    }
  }

  #onStdout(chunk) {
    this.stdoutBuf += chunk;
    let newlineIdx;
    while ((newlineIdx = this.stdoutBuf.indexOf("\n")) !== -1) {
      const rawLine = this.stdoutBuf.slice(0, newlineIdx).trim();
      this.stdoutBuf = this.stdoutBuf.slice(newlineIdx + 1);
      if (!rawLine) continue;

      let msg;
      try {
        msg = JSON.parse(rawLine);
      } catch {
        // Ignore stray non-JSON stdout banner lines gracefully
        continue;
      }

      if (msg && msg.id !== undefined && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          const e = new Error(
            `MCP JSON-RPC error (${msg.error.code ?? "unknown"}): ${msg.error.message || JSON.stringify(msg.error)}`
          );
          e.code = msg.error.code;
          e.data = msg.error.data;
          entry.reject(e);
        } else {
          entry.resolve(msg.result);
        }
      }
    }
  }

  #sendNotification(method, params) {
    if (!this.proc || !this.proc.stdin.writable) return;
    const payload = JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n";
    this.proc.stdin.write(payload);
  }

  request(method, params = {}, timeoutMs = this.timeoutMs) {
    if (!this.proc || !this.proc.stdin.writable) {
      return Promise.reject(new Error(`MCP stdio client not connected when calling ${method}`));
    }

    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP stdio request "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(payload, (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  async listTools() {
    const tools = [];
    let cursor = undefined;
    for (let page = 0; page < 20; page++) {
      const params = cursor ? { cursor } : {};
      const res = await this.request("tools/list", params);
      if (Array.isArray(res?.tools)) {
        tools.push(...res.tools);
      }
      if (!res?.nextCursor) break;
      cursor = res.nextCursor;
    }
    return tools;
  }

  async callTool(name, args = {}) {
    return await this.request("tools/call", { name, arguments: args });
  }

  #rejectAll(err) {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  async close() {
    this.closed = true;
    this.#rejectAll(new Error("MCP stdio client closed"));
    if (!this.proc) return;
    const proc = this.proc;
    this.proc = null;

    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      if (proc.exitCode !== null || proc.signalCode !== null) {
        done();
        return;
      }
      proc.once("exit", done);
      try {
        proc.stdin.end();
      } catch {
        // ignore
      }
      try {
        proc.kill("SIGTERM");
      } catch {
        done();
        return;
      }

      const killTimer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {
          // ignore
        }
        done();
      }, 1500);
      killTimer.unref?.();
    });
  }
}

/**
 * Parse text/event-stream SSE payloads into JSON-RPC response objects.
 */
export function parseSseJsonRpc(bodyText, targetId = null) {
  const messages = [];
  const events = bodyText.replace(/\r\n/g, "\n").split("\n\n");
  for (const event of events) {
    const dataLines = [];
    for (const line of event.split("\n")) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) continue;
    const payload = dataLines.join("\n").trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const parsed = JSON.parse(payload);
      messages.push(parsed);
    } catch {
      // ignore non-JSON SSE control events
    }
  }

  if (targetId !== null) {
    const exact = messages.find((m) => m && m.id === targetId);
    if (exact) return exact;
  }
  return messages[messages.length - 1] || null;
}

/**
 * Real MCP Client over Streamable HTTP / SSE transport.
 */
export class HttpMcpClient {
  constructor(config) {
    this.url = config.url;
    this.headers = { ...(config.headers || {}) };
    this.timeoutMs = config.timeoutMs ?? 15000;
    this.protocolVersion = config.protocolVersion || DEFAULT_PROTOCOL_VERSION;

    this.nextId = 1;
    this.sessionId = null;
    this.serverInfo = null;
    this.capabilities = null;
  }

  async connect() {
    const initResult = await this.request("initialize", {
      protocolVersion: this.protocolVersion,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    });
    this.serverInfo = initResult?.serverInfo || null;
    this.capabilities = initResult?.capabilities || {};
    this.negotiatedProtocol = initResult?.protocolVersion || this.protocolVersion;

    // Fire initialized notification (202 Accepted or 200 OK)
    await this.#postJsonRpc({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }, null);
    return initResult;
  }

  async #postJsonRpc(body, targetId, timeoutMs = this.timeoutMs) {
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...this.headers,
    };
    if (this.sessionId) {
      headers["mcp-session-id"] = this.sessionId;
    }

    const res = await fetch(this.url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const sid = res.headers.get("mcp-session-id");
    if (sid) this.sessionId = sid;

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`MCP HTTP ${res.status} from ${this.url}: ${errText.slice(0, 300)}`);
    }

    if (targetId === null || res.status === 202 || res.status === 204) {
      return null;
    }

    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    const raw = await res.text();

    let msg;
    if (contentType.includes("text/event-stream")) {
      msg = parseSseJsonRpc(raw, targetId);
    } else {
      msg = raw.trim() ? JSON.parse(raw) : null;
      if (Array.isArray(msg)) {
        msg = msg.find((m) => m?.id === targetId) || msg[0];
      }
    }

    if (!msg) {
      throw new Error(`MCP HTTP server returned empty JSON-RPC body for ${body.method}`);
    }
    if (msg.error) {
      const e = new Error(
        `MCP JSON-RPC error (${msg.error.code ?? "unknown"}): ${msg.error.message || JSON.stringify(msg.error)}`
      );
      e.code = msg.error.code;
      e.data = msg.error.data;
      throw e;
    }
    return msg.result;
  }

  async request(method, params = {}, timeoutMs = this.timeoutMs) {
    const id = this.nextId++;
    return await this.#postJsonRpc({ jsonrpc: "2.0", id, method, params }, id, timeoutMs);
  }

  async listTools() {
    const tools = [];
    let cursor = undefined;
    for (let page = 0; page < 20; page++) {
      const params = cursor ? { cursor } : {};
      const res = await this.request("tools/list", params);
      if (Array.isArray(res?.tools)) {
        tools.push(...res.tools);
      }
      if (!res?.nextCursor) break;
      cursor = res.nextCursor;
    }
    return tools;
  }

  async callTool(name, args = {}) {
    return await this.request("tools/call", { name, arguments: args });
  }

  async close() {
    // Optionally close session if server supports DELETE
    if (this.sessionId) {
      try {
        await fetch(this.url, {
          method: "DELETE",
          headers: { ...this.headers, "mcp-session-id": this.sessionId },
          signal: AbortSignal.timeout(2000),
        });
      } catch {
        // best-effort teardown
      }
      this.sessionId = null;
    }
  }
}

/**
 * Factory for creating an MCP client from a server configuration object.
 * Supports `{ transport: "stdio", command, args, cwd, env }` or `{ transport: "http", url, headers }`.
 */
export function createMcpClient(serverConfig, baseDir = process.cwd()) {
  if (!serverConfig || typeof serverConfig !== "object") {
    throw new Error("Invalid MCP server configuration");
  }
  const transport = serverConfig.transport || (serverConfig.url ? "http" : "stdio");
  if (transport === "http" || transport === "sse" || transport === "streamable-http") {
    if (!serverConfig.url) throw new Error("HTTP MCP server requires a `url` field");
    return new HttpMcpClient(serverConfig);
  }
  if (!serverConfig.command) {
    throw new Error("Stdio MCP server requires a `command` field");
  }
  const resolvedArgs = (serverConfig.args || []).map((arg) => {
    if (typeof arg === "string" && (arg.startsWith("./") || arg.startsWith("../"))) {
      return path.resolve(baseDir, arg);
    }
    return arg;
  });
  return new StdioMcpClient({
    ...serverConfig,
    args: resolvedArgs,
    cwd: serverConfig.cwd ? path.resolve(baseDir, serverConfig.cwd) : baseDir,
  });
}
