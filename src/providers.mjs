/**
 * Built-in USD per 1M token reference pricing (input / output).
 * Local/tailnet models default to $0.00.
 */
export const MODEL_PRICING_PER_1M = {
  "gpt-4o": { input: 2.5, output: 10.0 },
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
  "gpt-4.1": { input: 2.0, output: 8.0 },
  "gpt-4.1-mini": { input: 0.4, output: 1.6 },
  "gpt-4.1-nano": { input: 0.1, output: 0.4 },
  "o3-mini": { input: 1.1, output: 4.4 },
  "claude-3-7-sonnet": { input: 3.0, output: 15.0 },
  "claude-sonnet-4": { input: 3.0, output: 15.0 },
  "claude-opus-4": { input: 15.0, output: 75.0 },
  "claude-3-5-haiku": { input: 0.8, output: 4.0 },
  "claude-haiku-4": { input: 0.8, output: 4.0 },
};

export const DEFAULT_REFERENCE_INPUT_PRICE_PER_1M = 3.0;

export const DEFAULT_TIER_PRICING_PER_1M = Object.freeze({
  small: { input: 0.4, output: 1.6 },
  heavy: { input: 3.0, output: 15.0 },
});

const SMALL_MODEL_RE = /(mini|nano|flash|haiku|small|lite|tiny|instant|turbo|3b|4b|7b|8b|9b|12b|14b|gemma-2|phi-|qwen.*(7b|8b|14b))/i;
const HEAVY_MODEL_RE = /(opus|sonnet|pro\b|ultra|max\b|large|heavy|70b|72b|120b|405b|r1\b|o1\b|o3\b|gpt-4o\b|gpt-4\.1\b|gpt-5\b)/i;

/**
 * Classify a model into "small" (fast/lightweight) or "heavy" (frontier/large) tier.
 * Uses explicit `modelConfig.tier` when provided; otherwise infers from model name/pricing.
 */
export function inferModelTier(modelConfig = {}) {
  const explicit = String(modelConfig.tier || modelConfig.modelTier || "").trim().toLowerCase();
  if (explicit === "small" || explicit === "fast" || explicit === "light" || explicit === "lite") {
    return "small";
  }
  if (explicit === "heavy" || explicit === "large" || explicit === "frontier" || explicit === "flagship") {
    return "heavy";
  }

  const label = `${modelConfig.model || ""} ${modelConfig.name || ""} ${modelConfig.id || ""}`;
  if (SMALL_MODEL_RE.test(label)) return "small";
  if (HEAVY_MODEL_RE.test(label)) return "heavy";

  const price = resolveModelPricing(modelConfig.model, modelConfig.pricing);
  if (price && typeof price.input === "number") {
    return price.input <= 1.0 ? "small" : "heavy";
  }
  return "heavy";
}

export function resolveModelPricing(modelName, customPricing = null) {
  if (customPricing && typeof customPricing === "object") {
    return customPricing;
  }
  if (modelName) {
    const lower = String(modelName).toLowerCase();
    // Match longest prefix first so gpt-4o-mini beats gpt-4o and gpt-4.1-mini beats gpt-4.1
    const entries = Object.entries(MODEL_PRICING_PER_1M).sort((a, b) => b[0].length - a[0].length);
    for (const [prefix, rates] of entries) {
      if (lower.includes(prefix)) {
        return rates;
      }
    }
  }
  return null;
}

export function computeCostPer10kRunsUsd(tokensPerRun, inputPricePer1M = DEFAULT_REFERENCE_INPUT_PRICE_PER_1M) {
  const tok = Number(tokensPerRun) || 0;
  const rate = Number(inputPricePer1M) || 0;
  if (tok <= 0 || rate <= 0) return 0;
  return Number((((tok * 10_000) / 1_000_000) * rate).toFixed(2));
}

export function estimateCostUsd(modelName, usage, customPricing = null, baseUrl = "") {
  if (!usage) return 0;
  // Local/tailnet endpoints are zero-cost unless explicit pricing is provided
  if (!customPricing && isLocalEndpoint(baseUrl)) return 0;

  const price = resolveModelPricing(modelName, customPricing);
  if (!price) return 0;
  const inCost = ((usage.promptTokens || 0) / 1_000_000) * (price.input || 0);
  const outCost = ((usage.completionTokens || 0) / 1_000_000) * (price.output || 0);
  return Number((inCost + outCost).toFixed(6));
}

/**
 * Estimate reference cloud-equivalent cost even for local models (uses explicit pricing,
 * built-in model pricing, or tier reference pricing) for apples-to-apples $/Success economics.
 */
export function estimateReferenceCostUsd(modelConfig = {}, usage = null) {
  if (!usage) return 0;
  const tier = inferModelTier(modelConfig);
  const price =
    resolveModelPricing(modelConfig.model, modelConfig.pricing) ||
    DEFAULT_TIER_PRICING_PER_1M[tier] ||
    DEFAULT_TIER_PRICING_PER_1M.heavy;
  const inCost = ((usage.promptTokens || 0) / 1_000_000) * (price.input || 0);
  const outCost = ((usage.completionTokens || 0) / 1_000_000) * (price.output || 0);
  return Number((inCost + outCost).toFixed(6));
}

export function isLocalEndpoint(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    const h = parsed.hostname.toLowerCase();
    return (
      h === "localhost" ||
      h === "127.0.0.1" ||
      h === "::1" ||
      h === "[::1]" ||
      /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(h) ||
      /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h) ||
      h.endsWith(".local") ||
      h.endsWith(".ts.net") ||
      h.endsWith(".internal") ||
      !h.includes(".") // local/private single-label hostnames
    );
  } catch {
    return false;
  }
}

export function mcpToolsToOpenAI(tools) {
  return tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description || "",
      parameters: t.inputSchema || { type: "object", properties: {} },
    },
  }));
}

export function mcpToolsToAnthropic(tools) {
  return tools.map((t) => ({
    name: t.name,
    description: t.description || "",
    input_schema: t.inputSchema || { type: "object", properties: {} },
  }));
}

function safeParseToolArguments(raw) {
  if (raw && typeof raw === "object") {
    return { rawArguments: JSON.stringify(raw), arguments: raw, jsonValid: true, parseError: null };
  }
  const str = typeof raw === "string" ? raw : "";
  if (!str.trim()) {
    return { rawArguments: "{}", arguments: {}, jsonValid: true, parseError: null };
  }
  try {
    const parsed = JSON.parse(str);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { rawArguments: str, arguments: parsed, jsonValid: true, parseError: null };
    }
    return {
      rawArguments: str,
      arguments: parsed,
      jsonValid: false,
      parseError: `Tool arguments JSON must be an object, got ${Array.isArray(parsed) ? "array" : typeof parsed}`,
    };
  } catch (err) {
    return {
      rawArguments: str,
      arguments: null,
      jsonValid: false,
      parseError: err.message,
    };
  }
}

function resolveApiKey(modelConfig, env = process.env) {
  if (modelConfig.apiKey) return modelConfig.apiKey;
  if (modelConfig.apiKeyEnv && env[modelConfig.apiKeyEnv]) return env[modelConfig.apiKeyEnv];
  if (modelConfig.provider === "anthropic") return env.ANTHROPIC_API_KEY || "";
  if (isLocalEndpoint(modelConfig.baseUrl || "")) return "local-no-key";
  return env.OPENAI_API_KEY || env.OPENROUTER_API_KEY || "";
}

function buildOpenAIMessages(systemPrompt, prompt, inputMessages = null) {
  const out = [];
  if (systemPrompt) out.push({ role: "system", content: systemPrompt });

  if (Array.isArray(inputMessages) && inputMessages.length > 0) {
    for (const m of inputMessages) {
      if (!m || typeof m !== "object") continue;
      if (m.role === "assistant" && Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
        out.push({
          role: "assistant",
          content: m.content || null,
          tool_calls: m.toolCalls.map((tc, idx) => ({
            id: tc.id || `call_${idx}`,
            type: "function",
            function: {
              name: tc.name,
              arguments:
                typeof tc.rawArguments === "string"
                  ? tc.rawArguments
                  : JSON.stringify(tc.arguments || {}),
            },
          })),
        });
      } else if (m.role === "tool") {
        out.push({
          role: "tool",
          tool_call_id: m.toolCallId || m.tool_call_id || "call_0",
          content: typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""),
        });
      } else {
        out.push({ role: m.role || "user", content: m.content ?? "" });
      }
    }
  } else {
    out.push({ role: "user", content: prompt });
  }
  return out;
}

function buildAnthropicMessages(prompt, inputMessages = null) {
  if (!Array.isArray(inputMessages) || inputMessages.length === 0) {
    return [{ role: "user", content: prompt }];
  }

  const out = [];
  let pendingToolResults = [];

  const flushToolResults = () => {
    if (pendingToolResults.length > 0) {
      out.push({ role: "user", content: pendingToolResults });
      pendingToolResults = [];
    }
  };

  for (const m of inputMessages) {
    if (!m || typeof m !== "object") continue;
    if (m.role === "tool") {
      pendingToolResults.push({
        type: "tool_result",
        tool_use_id: m.toolCallId || m.tool_call_id || "toolu_0",
        content: typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""),
        ...(m.isError ? { is_error: true } : {}),
      });
      continue;
    }

    flushToolResults();

    if (m.role === "assistant" && Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
      const blocks = [];
      if (m.content) blocks.push({ type: "text", text: m.content });
      m.toolCalls.forEach((tc, idx) => {
        blocks.push({
          type: "tool_use",
          id: tc.id || `toolu_${idx}`,
          name: tc.name,
          input: tc.arguments && typeof tc.arguments === "object" ? tc.arguments : {},
        });
      });
      out.push({ role: "assistant", content: blocks });
    } else if (m.role === "user" || m.role === "assistant") {
      out.push({ role: m.role, content: m.content ?? "" });
    }
  }

  flushToolResults();
  return out;
}

/**
 * Invoke an OpenAI-compatible Chat Completions endpoint with MCP tools.
 */
async function invokeOpenAICompatible(modelConfig, { systemPrompt, prompt, messages: inputMessages, tools, timeoutMs, env }) {
  const baseUrl = (modelConfig.baseUrl || env?.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "");
  const url = baseUrl.endsWith("/chat/completions") ? baseUrl : `${baseUrl}/chat/completions`;
  const apiKey = resolveApiKey(modelConfig, env);

  const messages = buildOpenAIMessages(systemPrompt, prompt, inputMessages);

  const body = {
    model: modelConfig.model,
    messages,
    tools: mcpToolsToOpenAI(tools),
    tool_choice: modelConfig.toolChoice || "auto",
  };

  if (modelConfig.temperature !== undefined) body.temperature = modelConfig.temperature;
  if (modelConfig.topP !== undefined) body.top_p = modelConfig.topP;
  if (modelConfig.top_p !== undefined) body.top_p = modelConfig.top_p;
  if (modelConfig.maxTokens !== undefined) body.max_tokens = modelConfig.maxTokens;
  if (modelConfig.max_tokens !== undefined) body.max_tokens = modelConfig.max_tokens;
  if (modelConfig.reasoningEffort !== undefined) body.reasoning_effort = modelConfig.reasoningEffort;
  if (modelConfig.reasoning_effort !== undefined) body.reasoning_effort = modelConfig.reasoning_effort;

  const extra = modelConfig.extraBody || modelConfig.extra_body;
  if (extra && typeof extra === "object") {
    Object.assign(body, extra);
  }

  const headers = {
    "content-type": "application/json",
    ...(modelConfig.headers || {}),
  };
  if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`;
  }

  const start = performance.now();
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const latencyMs = Math.round(performance.now() - start);

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}: ${rawText.slice(0, 400)}`);
  }

  let data;
  try {
    data = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`Invalid JSON response from ${url}: ${err.message}`);
  }

  const choice = data.choices?.[0];
  const msg = choice?.message || {};
  const rawCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];

  const toolCalls = rawCalls.map((tc, idx) => {
    const fn = tc.function || {};
    const parsed = safeParseToolArguments(fn.arguments);
    return {
      id: tc.id || `call_${idx}`,
      name: fn.name || "",
      rawArguments: parsed.rawArguments,
      arguments: parsed.arguments,
      jsonValid: parsed.jsonValid,
      parseError: parsed.parseError,
    };
  });

  const rawUsage = data.usage || {};
  const reasoningTokens =
    rawUsage.completion_tokens_details?.reasoning_tokens ??
    rawUsage.reasoning_tokens ??
    0;
  const usage = {
    promptTokens: rawUsage.prompt_tokens ?? 0,
    completionTokens: rawUsage.completion_tokens ?? 0,
    reasoningTokens,
    totalTokens: rawUsage.total_tokens ?? (rawUsage.prompt_tokens || 0) + (rawUsage.completion_tokens || 0),
  };

  return {
    provider: "openai-compatible",
    model: data.model || modelConfig.model,
    toolCalls,
    assistantText: typeof msg.content === "string" ? msg.content : "",
    reasoningText: typeof msg.reasoning_content === "string" ? msg.reasoning_content : (typeof msg.reasoning === "string" ? msg.reasoning : ""),
    finishReason: choice?.finish_reason || null,
    latencyMs,
    usage,
    estimatedCostUsd: estimateCostUsd(modelConfig.model, usage, modelConfig.pricing, baseUrl),
    error: null,
  };
}

/**
 * Invoke Anthropic Messages API with MCP tools.
 */
async function invokeAnthropic(modelConfig, { systemPrompt, prompt, messages: inputMessages, tools, timeoutMs, env }) {
  const baseUrl = (modelConfig.baseUrl || env?.ANTHROPIC_BASE_URL || "https://api.anthropic.com/v1").replace(/\/+$/, "");
  const url = baseUrl.endsWith("/messages") ? baseUrl : `${baseUrl}/messages`;
  const apiKey = resolveApiKey(modelConfig, env);
  if (!apiKey) {
    throw new Error("Anthropic provider requires ANTHROPIC_API_KEY or model.apiKey");
  }

  const body = {
    model: modelConfig.model,
    max_tokens: modelConfig.maxTokens ?? modelConfig.max_tokens ?? 1024,
    tools: mcpToolsToAnthropic(tools),
    messages: buildAnthropicMessages(prompt, inputMessages),
  };
  if (systemPrompt) body.system = systemPrompt;
  if (modelConfig.temperature !== undefined) body.temperature = modelConfig.temperature;

  const extra = modelConfig.extraBody || modelConfig.extra_body;
  if (extra && typeof extra === "object") {
    Object.assign(body, extra);
  }

  const headers = {
    "content-type": "application/json",
    "x-api-key": apiKey,
    "anthropic-version": modelConfig.anthropicVersion || "2023-06-01",
    ...(modelConfig.headers || {}),
  };

  const start = performance.now();
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const latencyMs = Math.round(performance.now() - start);

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}: ${rawText.slice(0, 400)}`);
  }

  const data = JSON.parse(rawText);
  const blocks = Array.isArray(data.content) ? data.content : [];

  const toolCalls = [];
  const textParts = [];
  const thinkingParts = [];

  for (const block of blocks) {
    if (block.type === "tool_use") {
      const parsed = safeParseToolArguments(block.input);
      toolCalls.push({
        id: block.id || `toolu_${toolCalls.length}`,
        name: block.name || "",
        rawArguments: parsed.rawArguments,
        arguments: parsed.arguments,
        jsonValid: parsed.jsonValid,
        parseError: parsed.parseError,
      });
    } else if (block.type === "text" && block.text) {
      textParts.push(block.text);
    } else if (block.type === "thinking" && block.thinking) {
      thinkingParts.push(block.thinking);
    }
  }

  const rawUsage = data.usage || {};
  const usage = {
    promptTokens: rawUsage.input_tokens ?? 0,
    completionTokens: rawUsage.output_tokens ?? 0,
    reasoningTokens: 0,
    totalTokens: (rawUsage.input_tokens || 0) + (rawUsage.output_tokens || 0),
  };

  return {
    provider: "anthropic",
    model: data.model || modelConfig.model,
    toolCalls,
    assistantText: textParts.join("\n"),
    reasoningText: thinkingParts.join("\n"),
    finishReason: data.stop_reason || null,
    latencyMs,
    usage,
    estimatedCostUsd: estimateCostUsd(modelConfig.model, usage, modelConfig.pricing, baseUrl),
    error: null,
  };
}

/**
 * Unified multi-provider invocation helper.
 * Never throws on provider error when `catchErrors: true`; returns structured error result instead.
 */
export async function invokeModel(
  modelConfig,
  { systemPrompt = "", prompt, messages = null, tools = [], timeoutMs = 60000, env = process.env, catchErrors = true }
) {
  const provider = (modelConfig.provider || "openai-compatible").toLowerCase();
  const effectiveTimeout = modelConfig.timeoutMs ?? timeoutMs;

  try {
    if (provider === "anthropic") {
      return await invokeAnthropic(modelConfig, { systemPrompt, prompt, messages, tools, timeoutMs: effectiveTimeout, env });
    }
    return await invokeOpenAICompatible(modelConfig, { systemPrompt, prompt, messages, tools, timeoutMs: effectiveTimeout, env });
  } catch (err) {
    if (!catchErrors) throw err;
    return {
      provider,
      model: modelConfig.model,
      toolCalls: [],
      assistantText: "",
      reasoningText: "",
      finishReason: "error",
      latencyMs: 0,
      usage: { promptTokens: 0, completionTokens: 0, reasoningTokens: 0, totalTokens: 0 },
      estimatedCostUsd: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
