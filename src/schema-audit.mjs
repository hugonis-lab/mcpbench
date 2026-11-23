const VAGUE_PARAM_NAMES = new Set([
  "data",
  "input",
  "payload",
  "args",
  "params",
  "body",
  "value",
  "obj",
  "options",
  "config",
  "extra",
]);

/**
 * Compute maximum nesting depth of a JSON schema object.
 */
export function measureSchemaDepth(schema, current = 0) {
  if (!schema || typeof schema !== "object") return current;
  let max = current;

  if (schema.properties && typeof schema.properties === "object") {
    for (const prop of Object.values(schema.properties)) {
      max = Math.max(max, measureSchemaDepth(prop, current + 1));
    }
  }
  if (schema.items) {
    const items = Array.isArray(schema.items) ? schema.items : [schema.items];
    for (const item of items) {
      max = Math.max(max, measureSchemaDepth(item, current + 1));
    }
  }
  for (const key of ["anyOf", "oneOf", "allOf"]) {
    if (Array.isArray(schema[key])) {
      for (const sub of schema[key]) {
        max = Math.max(max, measureSchemaDepth(sub, current + 1));
      }
    }
  }
  return max;
}

function tokenizeIdentifier(name) {
  return String(name || "")
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * Compute token-level Jaccard + prefix overlap similarity between two tool names.
 */
export function toolNameSimilarity(a, b) {
  const ta = new Set(tokenizeIdentifier(a));
  const tb = new Set(tokenizeIdentifier(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let intersection = 0;
  for (const tok of ta) {
    if (tb.has(tok)) intersection++;
  }
  const union = new Set([...ta, ...tb]).size;
  const jaccard = intersection / union;

  // Also check singular/plural stem overlap (e.g. deployment vs deployments)
  const stem = (w) => (w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w);
  const sa = new Set([...ta].map(stem));
  const sb = new Set([...tb].map(stem));
  let stemInter = 0;
  for (const tok of sa) {
    if (sb.has(tok)) stemInter++;
  }
  const stemJaccard = stemInter / new Set([...sa, ...sb]).size;

  return Math.max(jaccard, stemJaccard);
}

function inspectProperties(schema, toolName, prefix, findings, paramTypeRegistry, stats) {
  if (!schema || typeof schema !== "object") return;
  const props = schema.properties;
  if (!props || typeof props !== "object") return;

  for (const [paramName, propSchema] of Object.entries(props)) {
    const fullPath = prefix ? `${prefix}.${paramName}` : paramName;
    stats.paramCount++;

    if (!propSchema || typeof propSchema !== "object") {
      findings.push({
        severity: "high",
        code: "INVALID_PARAM_SCHEMA",
        tool: toolName,
        param: fullPath,
        message: `Parameter "${fullPath}" has a non-object schema definition.`,
      });
      continue;
    }

    const hasType =
      propSchema.type !== undefined ||
      Array.isArray(propSchema.anyOf) ||
      Array.isArray(propSchema.oneOf) ||
      Array.isArray(propSchema.enum) ||
      propSchema.const !== undefined ||
      propSchema.$ref !== undefined;

    if (!hasType || propSchema.type === "any") {
      findings.push({
        severity: "medium",
        code: "UNTYPED_PARAM",
        tool: toolName,
        param: fullPath,
        message: `Parameter "${fullPath}" is untyped (missing JSON Schema type/enum).`,
      });
    }

    if (!propSchema.description || String(propSchema.description).trim().length < 6) {
      findings.push({
        severity: "low",
        code: "MISSING_PARAM_DESCRIPTION",
        tool: toolName,
        param: fullPath,
        message: `Parameter "${fullPath}" is missing a clear description.`,
      });
    }

    if (VAGUE_PARAM_NAMES.has(paramName.toLowerCase())) {
      findings.push({
        severity: "low",
        code: "AMBIGUOUS_PARAM_NAME",
        tool: toolName,
        param: fullPath,
        message: `Parameter "${fullPath}" uses a vague name ("${paramName}") that reduces tool-calling precision.`,
      });
    }

    // Track parameter name -> types across tools for cross-tool ambiguity detection
    if (!prefix && propSchema.type) {
      const typeKey = Array.isArray(propSchema.type) ? propSchema.type.join("|") : String(propSchema.type);
      if (!paramTypeRegistry.has(paramName)) paramTypeRegistry.set(paramName, new Map());
      const byType = paramTypeRegistry.get(paramName);
      if (!byType.has(typeKey)) byType.set(typeKey, []);
      byType.get(typeKey).push(toolName);
    }

    if (propSchema.type === "object" && propSchema.properties) {
      inspectProperties(propSchema, toolName, fullPath, findings, paramTypeRegistry, stats);
    }
    if (propSchema.type === "array" && propSchema.items && propSchema.items.properties) {
      inspectProperties(propSchema.items, toolName, `${fullPath}[]`, findings, paramTypeRegistry, stats);
    }
  }
}

/**
 * Estimate token count for an arbitrary UTF-8 string using the same `ceil(chars / 3.7)`
 * heuristic used for tool schemas.
 */
export function estimateTextTokens(text) {
  if (!text) return 0;
  const str = typeof text === "string" ? text : JSON.stringify(text);
  if (!str) return 0;
  return Math.ceil(str.length / 3.7);
}

/**
 * Measure live MCP `tools/call` response payload size in bytes, chars, and estimated tokens.
 */
export function estimatePayloadTokens(mcpResult) {
  if (mcpResult === null || mcpResult === undefined) {
    return { bytes: 0, chars: 0, estimatedTokens: 0, text: "" };
  }
  let text = "";
  if (typeof mcpResult === "string") {
    text = mcpResult;
  } else if (Array.isArray(mcpResult.content)) {
    const parts = [];
    for (const block of mcpResult.content) {
      if (!block || typeof block !== "object") continue;
      if (block.type === "text" && typeof block.text === "string") {
        parts.push(block.text);
      } else if (block.type === "resource" && block.resource) {
        parts.push(
          typeof block.resource.text === "string"
            ? block.resource.text
            : JSON.stringify(block.resource)
        );
      } else {
        parts.push(JSON.stringify(block));
      }
    }
    if (mcpResult.structuredContent !== undefined) {
      parts.push(JSON.stringify(mcpResult.structuredContent));
    }
    text = parts.join("\n");
  } else {
    text = JSON.stringify(mcpResult);
  }
  const bytes = Buffer.byteLength(text, "utf8");
  const chars = text.length;
  const estimatedTokens = chars > 0 ? Math.ceil(chars / 3.7) : 0;
  return { bytes, chars, estimatedTokens, text };
}

/**
 * Estimate token tax of a single tool definition when serialized into an LLM tools prompt.
 * Uses `ceil(chars / 3.7)` + structural wrapper overhead per tool and parameter.
 */
export function estimateToolTokens(tool) {
  const json = JSON.stringify(tool);
  const bytes = Buffer.byteLength(json, "utf8");
  const chars = json.length;
  const paramCount = tool?.inputSchema?.properties
    ? Object.keys(tool.inputSchema.properties).length
    : 0;
  const structuralOverhead = 14 + paramCount * 3;
  const estimatedTokens = Math.ceil(chars / 3.7) + structuralOverhead;
  return { bytes, chars, estimatedTokens, paramCount };
}

/**
 * Audit an array of MCP tool definitions (from `tools/list`) for token tax & agent ergonomics.
 */
export function auditTools(tools = []) {
  const findings = [];
  const perTool = [];
  const paramTypeRegistry = new Map();

  let totalBytes = 0;
  let totalChars = 0;
  let totalTokens = 0;

  for (const tool of tools) {
    const name = tool?.name || "(unnamed)";
    const metrics = estimateToolTokens(tool);
    const schema = tool?.inputSchema || {};
    const depth = measureSchemaDepth(schema, 0);
    const requiredCount = Array.isArray(schema.required) ? schema.required.length : 0;

    totalBytes += metrics.bytes;
    totalChars += metrics.chars;
    totalTokens += metrics.estimatedTokens;

    const toolFindings = [];

    if (!tool?.description || String(tool.description).trim().length < 12) {
      toolFindings.push({
        severity: "high",
        code: "MISSING_TOOL_DESCRIPTION",
        tool: name,
        message: `Tool "${name}" is missing a descriptive summary (at least 12 characters recommended).`,
      });
    }

    if (metrics.estimatedTokens > 750) {
      toolFindings.push({
        severity: "high",
        code: "HEAVY_TOOL_SCHEMA",
        tool: name,
        message: `Tool "${name}" consumes ~${metrics.estimatedTokens} tokens (>750); split or trim schema descriptions.`,
      });
    } else if (metrics.estimatedTokens > 400) {
      toolFindings.push({
        severity: "medium",
        code: "HEAVY_TOOL_SCHEMA",
        tool: name,
        message: `Tool "${name}" consumes ~${metrics.estimatedTokens} tokens (>400).`,
      });
    }

    if (depth >= 4) {
      toolFindings.push({
        severity: "medium",
        code: "DEEP_NESTING",
        tool: name,
        message: `Tool "${name}" has deeply nested inputSchema (depth=${depth} >= 4); flatten parameters for higher LLM accuracy.`,
      });
    }

    const stats = { paramCount: 0 };
    inspectProperties(schema, name, "", toolFindings, paramTypeRegistry, stats);

    findings.push(...toolFindings);
    perTool.push({
      name,
      bytes: metrics.bytes,
      chars: metrics.chars,
      estimatedTokens: metrics.estimatedTokens,
      paramCount: stats.paramCount,
      requiredCount,
      schemaDepth: depth,
      findingCount: toolFindings.length,
      smells: [...new Set(toolFindings.map((f) => f.code))],
    });
  }

  // Manifest-level token bloat checks
  if (totalTokens > 4000) {
    findings.unshift({
      severity: "high",
      code: "BLOATED_MANIFEST",
      tool: null,
      message: `Total tool manifest costs ~${totalTokens.toLocaleString()} tokens per turn (>4,000 high threshold). Consider dynamic tool loading or leaner schemas.`,
    });
  } else if (totalTokens > 2000) {
    findings.unshift({
      severity: "medium",
      code: "BLOATED_MANIFEST",
      tool: null,
      message: `Total tool manifest costs ~${totalTokens.toLocaleString()} tokens per turn (>2,000 warning threshold).`,
    });
  }

  // Detect overlapping / ambiguous tool names
  const overlappingPairs = [];
  for (let i = 0; i < tools.length; i++) {
    for (let j = i + 1; j < tools.length; j++) {
      const a = tools[i].name;
      const b = tools[j].name;
      const sim = toolNameSimilarity(a, b);
      if (sim >= 0.5) {
        overlappingPairs.push({ a, b, similarity: Number(sim.toFixed(2)) });
        findings.push({
          severity: sim >= 0.75 ? "medium" : "low",
          code: "OVERLAPPING_TOOL_NAMES",
          tool: `${a} / ${b}`,
          message: `Tools "${a}" and "${b}" have overlapping names (similarity=${sim.toFixed(2)}); ensure descriptions clearly contrast when to use each.`,
        });
      }
    }
  }

  // Detect cross-tool parameter type conflicts (same param name, different types)
  for (const [paramName, byType] of paramTypeRegistry.entries()) {
    if (byType.size > 1) {
      const summary = [...byType.entries()]
        .map(([t, list]) => `${t} (${list.join(", ")})`)
        .join(" vs ");
      findings.push({
        severity: "medium",
        code: "CONFLICTING_PARAM_TYPES",
        tool: null,
        param: paramName,
        message: `Parameter "${paramName}" has conflicting types across tools: ${summary}.`,
      });
    }
  }

  // Score calculation (0-100) and letter grade A-F
  let penalty = 0;
  for (const f of findings) {
    if (f.severity === "high") penalty += 16;
    else if (f.severity === "medium") penalty += 8;
    else penalty += 3;
  }
  const score = Math.max(0, Math.min(100, 100 - penalty));
  const grade =
    score >= 90 ? "A" :
    score >= 80 ? "B" :
    score >= 70 ? "C" :
    score >= 55 ? "D" : "F";

  perTool.sort((a, b) => b.estimatedTokens - a.estimatedTokens);

  const manifestJson = JSON.stringify(tools);
  return {
    toolCount: tools.length,
    manifestBytes: Buffer.byteLength(manifestJson, "utf8"),
    totalToolBytes: totalBytes,
    totalChars,
    estimatedTokens: totalTokens,
    score,
    grade,
    findings,
    overlappingPairs,
    perTool,
  };
}
