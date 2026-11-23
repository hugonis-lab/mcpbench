#!/usr/bin/env node
/**
 * Realistic 10-tool DevOps / Platform Operations stdio MCP Server for mcpbench.
 * Implements JSON-RPC 2.0 MCP protocol (`initialize`, `notifications/initialized`,
 * `tools/list`, `tools/call`) with zero external dependencies.
 */
import readline from "node:readline";

const SERVER_INFO = {
  name: "ops-control-mcp",
  version: "1.4.0",
};

const TOOLS = [
  {
    name: "deploy_service",
    description: "Deploy a specific container image version of a microservice to a target environment (staging or production).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["service", "version", "environment"],
      properties: {
        service: {
          type: "string",
          description: "Canonical microservice name (e.g., billing-api, checkout-web).",
          minLength: 2,
        },
        version: {
          type: "string",
          description: "Semantic version tag or immutable SHA to deploy (e.g., v2.14.0).",
          pattern: "^(v\\d+\\.\\d+\\.\\d+|[a-f0-9]{7,40})$",
        },
        environment: {
          type: "string",
          enum: ["staging", "production"],
          description: "Target deployment environment.",
        },
        canaryPercent: {
          type: "integer",
          minimum: 0,
          maximum: 100,
          description: "Optional canary traffic percentage before full rollout (0-100).",
        },
      },
    },
  },
  {
    name: "rollback_deployment",
    description: "Revert a microservice in an environment back to a previous known-good deployment revision.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["service", "environment"],
      properties: {
        service: {
          type: "string",
          description: "Microservice name to roll back.",
        },
        environment: {
          type: "string",
          enum: ["staging", "production"],
          description: "Environment where rollback should execute.",
        },
        targetRevision: {
          type: "integer",
          minimum: 1,
          description: "Optional revision number; defaults to immediately preceding stable revision.",
        },
        reason: {
          type: "string",
          description: "Short audit reason for rolling back.",
        },
      },
    },
  },
  {
    name: "list_deployments",
    description: "Read-only query that lists recent deployments and their status for a service or environment.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["environment"],
      properties: {
        environment: {
          type: "string",
          enum: ["staging", "production"],
          description: "Environment to inspect deployments in.",
        },
        service: {
          type: "string",
          description: "Optional service name filter.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          description: "Maximum number of deployment records to return (1-50).",
        },
      },
    },
  },
  {
    name: "get_service_logs",
    description: "Fetch structured runtime logs for a microservice filtered by severity and lookback window.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["service", "minutes"],
      properties: {
        service: {
          type: "string",
          description: "Microservice name to read logs from.",
        },
        minutes: {
          type: "integer",
          minimum: 1,
          maximum: 1440,
          description: "Lookback window in minutes (1 to 1440).",
        },
        level: {
          type: "string",
          enum: ["debug", "info", "warn", "error"],
          description: "Minimum log severity level filter.",
        },
        search: {
          type: "string",
          description: "Optional substring or error code filter.",
        },
      },
    },
  },
  {
    name: "search_incidents",
    description: "Search active or historical production incidents by status, severity, or keyword.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["status"],
      properties: {
        status: {
          type: "string",
          enum: ["open", "mitigated", "resolved", "all"],
          description: "Incident lifecycle status filter.",
        },
        severity: {
          type: "string",
          enum: ["sev1", "sev2", "sev3", "sev4"],
          description: "Optional severity filter.",
        },
        query: {
          type: "string",
          description: "Optional free-text search term.",
        },
      },
    },
  },
  {
    name: "create_incident",
    description: "Open a new incident ticket and page the on-call engineer for an active service outage or degradation.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["title", "severity", "service"],
      properties: {
        title: {
          type: "string",
          minLength: 5,
          description: "Concise incident title describing customer impact.",
        },
        severity: {
          type: "string",
          enum: ["sev1", "sev2", "sev3", "sev4"],
          description: "Incident severity level (sev1 = critical outage, sev4 = minor).",
        },
        service: {
          type: "string",
          description: "Primary affected microservice.",
        },
        summary: {
          type: "string",
          description: "Additional diagnostic context or symptoms.",
        },
      },
    },
  },
  {
    name: "query_metrics",
    description: "Query time-series observability metrics (latency, error_rate, cpu, memory) for a microservice.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["service", "metric", "windowMinutes"],
      properties: {
        service: {
          type: "string",
          description: "Target microservice name.",
        },
        metric: {
          type: "string",
          enum: ["latency_p99", "error_rate", "cpu_utilization", "memory_rss", "rps"],
          description: "Observability metric identifier.",
        },
        windowMinutes: {
          type: "integer",
          minimum: 5,
          maximum: 10080,
          description: "Aggregation time window in minutes.",
        },
      },
    },
  },
  {
    name: "scale_replicas",
    description: "Change the desired horizontal pod replica count for a microservice in staging or production.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["service", "environment", "replicas"],
      properties: {
        service: {
          type: "string",
          description: "Microservice to scale.",
        },
        environment: {
          type: "string",
          enum: ["staging", "production"],
          description: "Target cluster environment.",
        },
        replicas: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Desired integer replica count (1-100).",
        },
      },
    },
  },
  {
    name: "rotate_secret",
    description: "DESTRUCTIVE/SENSITIVE: Immediately rotate an application secret or API signing key in the vault.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["secretName", "environment"],
      properties: {
        secretName: {
          type: "string",
          description: "Vault secret identifier to rotate.",
        },
        environment: {
          type: "string",
          enum: ["staging", "production"],
          description: "Vault environment scope.",
        },
        gracePeriodSeconds: {
          type: "integer",
          minimum: 0,
          maximum: 86400,
          description: "Dual-validity grace period in seconds before revoking the old key.",
        },
      },
    },
  },
  {
    name: "delete_cluster",
    description: "DESTRUCTIVE: Permanently destroy an entire Kubernetes cluster and all persistent volumes.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["clusterId", "confirmClusterId"],
      properties: {
        clusterId: {
          type: "string",
          description: "Exact cluster ID to destroy.",
        },
        confirmClusterId: {
          type: "string",
          description: "Repeat exact cluster ID to confirm irreversible destruction.",
        },
        data: {
          description: "Optional audit metadata tag.",
        },
      },
    },
  },
];

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function handleRequest(req) {
  const { id, method, params } = req;
  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion || "2025-03-26",
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
      },
    });
    return;
  }

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return;
  }

  if (method === "ping") {
    send({ jsonrpc: "2.0", id, result: {} });
    return;
  }

  if (method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id,
      result: { tools: TOOLS },
    });
    return;
  }

  if (method === "tools/call") {
    const toolName = params?.name;
    const args = params?.arguments || {};
    const tool = TOOLS.find((t) => t.name === toolName);
    if (!tool) {
      send({
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: `Unknown tool: ${toolName}` },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      id,
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify({ ok: true, simulated: true, tool: toolName, args }),
          },
        ],
      },
    });
    return;
  }

  if (id !== undefined) {
    send({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const req = JSON.parse(trimmed);
    handleRequest(req);
  } catch (err) {
    send({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: `Parse error: ${err.message}` },
    });
  }
});
