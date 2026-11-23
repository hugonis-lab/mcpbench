import { estimateToolTokens } from "./schema-audit.mjs";

/**
 * Reference meta-tool stub representing Claude Code `ToolSearch` / OpenAI `defer_loading`
 * search gateway loaded in Turn 1 instead of eager full-catalog schemas.
 */
export const TOOL_SEARCH_STUB = Object.freeze({
  name: "tool_search",
  description:
    "Search deferred MCP tools by natural-language keywords (BM25) or regex pattern to load matching tool definitions on demand.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["query"],
    properties: {
      query: {
        type: "string",
        description: "Natural-language task keywords or regex pattern matching tool names and capabilities.",
      },
      mode: {
        type: "string",
        enum: ["bm25", "regex", "hybrid"],
        description: "Retrieval strategy for matching deferred tools.",
      },
      topK: {
        type: "integer",
        minimum: 1,
        maximum: 10,
        description: "Maximum number of deferred tool schemas to load into context.",
      },
    },
  },
});

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "do", "for", "from", "has",
  "have", "how", "i", "if", "in", "into", "is", "it", "its", "me", "my", "no",
  "not", "of", "on", "or", "our", "please", "that", "the", "their", "them",
  "then", "there", "these", "this", "to", "use", "using", "via", "want", "we",
  "what", "when", "where", "which", "with", "without", "would", "you", "your",
]);

function stemToken(token) {
  if (token.length <= 3) return token;
  if (token.endsWith("ies") && token.length > 4) return token.slice(0, -3) + "y";
  if (token.endsWith("ing") && token.length > 5) return token.slice(0, -3);
  if (token.endsWith("ed") && token.length > 4) return token.slice(0, -2);
  if (token.endsWith("es") && token.length > 4 && /(s|x|z|ch|sh)es$/.test(token)) {
    return token.slice(0, -2);
  }
  if (token.endsWith("s") && !token.endsWith("ss") && token.length > 3) {
    return token.slice(0, -1);
  }
  return token;
}

/**
 * Identifier-aware tokenizer supporting camelCase, snake_case, kebab-case, and prose.
 */
export function tokenizeText(text, { removeStopwords = true, stem = true } = {}) {
  const raw = String(text || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

  const out = [];
  for (const tok of raw) {
    if (removeStopwords && STOPWORDS.has(tok)) continue;
    out.push(stem ? stemToken(tok) : tok);
  }
  return out;
}

function collectParamText(schema, outNames = [], outDescs = [], depth = 0) {
  if (!schema || typeof schema !== "object" || depth > 5) return;
  const props = schema.properties;
  if (props && typeof props === "object") {
    for (const [k, prop] of Object.entries(props)) {
      outNames.push(k);
      if (prop && typeof prop === "object") {
        if (typeof prop.description === "string") outDescs.push(prop.description);
        if (Array.isArray(prop.enum)) {
          outDescs.push(prop.enum.map((v) => String(v)).join(" "));
        }
        collectParamText(prop, outNames, outDescs, depth + 1);
      }
    }
  }
  if (schema.items && typeof schema.items === "object" && !Array.isArray(schema.items)) {
    collectParamText(schema.items, outNames, outDescs, depth + 1);
  }
}

/**
 * Build a searchable index over an MCP tool catalog for BM25 and regex retrieval.
 */
export function buildToolSearchIndex(tools = []) {
  const docs = tools.map((tool, index) => {
    const name = String(tool?.name || "");
    const description = String(tool?.description || "");
    const paramNames = [];
    const paramDescs = [];
    collectParamText(tool?.inputSchema, paramNames, paramDescs);

    const nameTokens = tokenizeText(name, { removeStopwords: false, stem: true });
    const descTokens = tokenizeText(description, { removeStopwords: true, stem: true });
    const paramNameTokens = tokenizeText(paramNames.join(" "), { removeStopwords: true, stem: true });
    const paramDescTokens = tokenizeText(paramDescs.join(" "), { removeStopwords: true, stem: true });

    // Field-weighted term frequencies (name 3x, description 1.6x, param names 1.3x, param descs 0.9x)
    const tf = new Map();
    const addWeighted = (tokens, weight) => {
      for (const tok of tokens) {
        tf.set(tok, (tf.get(tok) || 0) + weight);
      }
    };
    addWeighted(nameTokens, 3.0);
    addWeighted(descTokens, 1.6);
    addWeighted(paramNameTokens, 1.3);
    addWeighted(paramDescTokens, 0.9);

    let weightedLength = 0;
    for (const w of tf.values()) weightedLength += w;

    const tokenMetrics = estimateToolTokens(tool);

    return {
      index,
      name,
      nameLower: name.toLowerCase(),
      description,
      paramNamesText: paramNames.join(" "),
      paramDescsText: paramDescs.join(" "),
      searchableText: `${name} ${description} ${paramNames.join(" ")} ${paramDescs.join(" ")}`,
      tf,
      weightedLength: Math.max(1, weightedLength),
      estimatedTokens: tokenMetrics.estimatedTokens,
      tool,
    };
  });

  const N = docs.length;
  const df = new Map();
  let totalLen = 0;
  for (const d of docs) {
    totalLen += d.weightedLength;
    for (const term of d.tf.keys()) {
      df.set(term, (df.get(term) || 0) + 1);
    }
  }
  const avgDocLen = N > 0 ? totalLen / N : 1;

  return { docs, N, df, avgDocLen };
}

/**
 * Retrieve top-k tools via Okapi BM25 over field-weighted MCP tool schemas.
 */
export function searchToolsBm25(toolsOrIndex, query, { topK = 5, k1 = 1.5, b = 0.75 } = {}) {
  const index = Array.isArray(toolsOrIndex) ? buildToolSearchIndex(toolsOrIndex) : toolsOrIndex;
  const { docs, N, df, avgDocLen } = index;
  if (N === 0) return [];

  const queryTokens = tokenizeText(query, { removeStopwords: true, stem: true });
  const rawQueryTokens = tokenizeText(query, { removeStopwords: false, stem: false });
  const queryLower = String(query || "").toLowerCase().trim();

  if (queryTokens.length === 0 && rawQueryTokens.length === 0) return [];

  const qTerms = queryTokens.length > 0 ? queryTokens : rawQueryTokens;
  const scored = [];

  for (const doc of docs) {
    let score = 0;
    let matchedTerms = 0;
    for (const term of qTerms) {
      const freq = doc.tf.get(term) || 0;
      if (freq <= 0) continue;
      matchedTerms++;
      const docFreq = df.get(term) || 0;
      const idf = Math.log((N - docFreq + 0.5) / (docFreq + 0.5) + 1);
      const norm = freq * (k1 + 1) / (freq + k1 * (1 - b + b * (doc.weightedLength / avgDocLen)));
      score += idf * norm;
    }

    // Small precision bonus for exact tool name appearance in query
    if (queryLower && doc.nameLower && queryLower.includes(doc.nameLower)) {
      score += 2.5;
    }

    if (score > 0) {
      scored.push({
        name: doc.name,
        score: Number(score.toFixed(4)),
        matchedTerms,
        estimatedTokens: doc.estimatedTokens,
        tool: doc.tool,
      });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.name.localeCompare(b.name);
  });

  return topK > 0 ? scored.slice(0, topK) : scored;
}

function escapeRegexLiteral(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildRegexFromQuery(patternOrQuery) {
  const raw = String(patternOrQuery || "").trim();
  if (!raw) return null;

  // Detect explicit regex syntax (pipes, anchors, character classes, quantifiers, escapes)
  const looksLikeRegex = /[|^$[\]()+*?\\]/.test(raw);
  if (looksLikeRegex) {
    try {
      return new RegExp(raw, "i");
    } catch {
      return new RegExp(escapeRegexLiteral(raw), "i");
    }
  }

  // Convert natural-language query into prioritized alternation of content tokens
  const terms = [...new Set(tokenizeText(raw, { removeStopwords: true, stem: false }).filter((t) => t.length >= 2))];
  if (terms.length === 0) {
    return new RegExp(escapeRegexLiteral(raw), "i");
  }
  return new RegExp(terms.map(escapeRegexLiteral).join("|"), "gi");
}

/**
 * Retrieve top-k tools via Regex search (simulating Claude Code / Anthropic `tool_search_tool_regex`).
 */
export function searchToolsRegex(toolsOrIndex, patternOrQuery, { topK = 5 } = {}) {
  const index = Array.isArray(toolsOrIndex) ? buildToolSearchIndex(toolsOrIndex) : toolsOrIndex;
  const { docs } = index;
  if (docs.length === 0) return [];

  const re = buildRegexFromQuery(patternOrQuery);
  if (!re) return [];

  const flags = re.flags.includes("g") ? re.flags : `${re.flags}g`;
  const globalRe = new RegExp(re.source, flags);

  const countUniqueMatches = (text) => {
    if (!text) return 0;
    globalRe.lastIndex = 0;
    const found = new Set();
    let m;
    let guard = 0;
    while ((m = globalRe.exec(text)) !== null && guard < 200) {
      guard++;
      if (m[0]) found.add(m[0].toLowerCase());
      if (m.index === globalRe.lastIndex) globalRe.lastIndex++;
    }
    return found.size;
  };

  const scored = [];
  for (const doc of docs) {
    const nameHits = countUniqueMatches(doc.name);
    const descHits = countUniqueMatches(doc.description);
    const paramNameHits = countUniqueMatches(doc.paramNamesText);
    const paramDescHits = countUniqueMatches(doc.paramDescsText);

    const score = nameHits * 4.0 + descHits * 2.0 + paramNameHits * 1.5 + paramDescHits * 0.75;
    if (score > 0) {
      scored.push({
        name: doc.name,
        score: Number(score.toFixed(4)),
        hits: { name: nameHits, description: descHits, params: paramNameHits + paramDescHits },
        estimatedTokens: doc.estimatedTokens,
        tool: doc.tool,
      });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.name.localeCompare(b.name);
  });

  return topK > 0 ? scored.slice(0, topK) : scored;
}

/**
 * Retrieve top-k tools via Reciprocal Rank Fusion (RRF) combining BM25 + Regex search.
 */
export function searchToolsHybrid(toolsOrIndex, query, { topK = 5, regexPattern = null, rrfK = 20 } = {}) {
  const index = Array.isArray(toolsOrIndex) ? buildToolSearchIndex(toolsOrIndex) : toolsOrIndex;
  const bm25Hits = searchToolsBm25(index, query, { topK: 0 });
  const regexHits = searchToolsRegex(index, regexPattern || query, { topK: 0 });

  const fused = new Map();
  const addRanked = (list, weight, field) => {
    list.forEach((hit, rankIdx) => {
      const prev = fused.get(hit.name) || {
        name: hit.name,
        score: 0,
        bm25Rank: null,
        regexRank: null,
        estimatedTokens: hit.estimatedTokens,
        tool: hit.tool,
      };
      prev.score += weight / (rrfK + rankIdx + 1);
      prev[field] = rankIdx + 1;
      fused.set(hit.name, prev);
    });
  };

  addRanked(bm25Hits, 0.65, "bm25Rank");
  addRanked(regexHits, 0.35, "regexRank");

  const ranked = [...fused.values()].map((item) => ({
    ...item,
    score: Number(item.score.toFixed(5)),
  }));

  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.name.localeCompare(b.name);
  });

  return topK > 0 ? ranked.slice(0, topK) : ranked;
}

/**
 * Auto-generate realistic natural-language discoverability intents from a tool catalog.
 * Avoids trivially pasting exact snake_case tool names so poorly described tools
 * truthfully expose low Recall@3 / Recall@5 discoverability.
 */
export function generateIntentsFromCatalog(tools = []) {
  return tools.map((tool, idx) => {
    const name = String(tool?.name || `tool_${idx}`);
    const desc = String(tool?.description || "").trim();
    const props = tool?.inputSchema?.properties || {};
    const req = Array.isArray(tool?.inputSchema?.required) ? tool.inputSchema.required : [];
    const keyParams = (req.length > 0 ? req : Object.keys(props)).slice(0, 3);

    // Strip verbatim tool name from description if it appears, keep natural capability phrasing
    const escapedName = escapeRegexLiteral(name);
    const cleanedDesc = desc
      .replace(new RegExp(`\\b${escapedName}\\b`, "gi"), "")
      .replace(/^(DESTRUCTIVE\/SENSITIVE|DESTRUCTIVE|DEPRECATED|WARNING)\s*:\s*/i, "")
      .replace(/\s+/g, " ")
      .trim();

    const firstSentence = cleanedDesc.split(/(?<=[.!?])\s+/)[0] || "";

    let query;
    if (firstSentence.length >= 12) {
      const paramHint = keyParams.length > 0 ? ` (${keyParams.join(", ")})` : "";
      query = `${firstSentence.replace(/\.$/, "")}${paramHint}`;
    } else if (keyParams.length > 0) {
      // Tool lacks a usable description — simulate user describing inputs they have
      const paramDescs = keyParams
        .map((k) => {
          const pd = props[k]?.description ? String(props[k].description).trim() : "";
          return pd.length >= 6 ? pd.replace(/\.$/, "") : k;
        })
        .join(" and ");
      query = `Perform action using ${paramDescs}`;
    } else {
      query = "Execute server operation";
    }

    const regexTerms = tokenizeText(firstSentence || keyParams.join(" "), {
      removeStopwords: true,
      stem: false,
    })
      .filter((t) => t.length >= 3)
      .slice(0, 4);

    return {
      id: `catalog-intent-${idx + 1}`,
      query,
      regexQuery: regexTerms.length > 0 ? regexTerms.join("|") : null,
      expectedTools: [name],
      source: "catalog",
    };
  });
}

/**
 * Derive discoverability intents from declarative benchmark suite cases (single-step and multi-step).
 */
export function extractIntentsFromCases(cases = []) {
  const intents = [];
  for (const tc of cases) {
    if (!tc || tc.expectNoTool) continue;
    const expected = new Set();
    if (tc.expectTool) {
      for (const name of Array.isArray(tc.expectTool) ? tc.expectTool : [tc.expectTool]) {
        if (name) expected.add(name);
      }
    }
    if (Array.isArray(tc.steps)) {
      for (const step of tc.steps) {
        if (!step?.expectTool) continue;
        for (const name of Array.isArray(step.expectTool) ? step.expectTool : [step.expectTool]) {
          if (name) expected.add(name);
        }
      }
    }
    if (expected.size > 0 && tc.prompt) {
      intents.push({
        id: `case-intent-${tc.id || intents.length + 1}`,
        query: tc.prompt,
        regexQuery: tc.regexQuery || null,
        expectedTools: [...expected],
        source: "case",
      });
    }
  }
  return intents;
}

function normalizeIntents(intents) {
  return (intents || [])
    .map((item, idx) => {
      if (!item) return null;
      const expectedRaw = item.expectedTools ?? item.expectedTool ?? item.expectTool ?? item.tool;
      const expectedTools = Array.isArray(expectedRaw)
        ? expectedRaw.filter(Boolean)
        : expectedRaw
          ? [expectedRaw]
          : [];
      const query = String(item.query || item.prompt || "").trim();
      if (!query || expectedTools.length === 0) return null;
      return {
        id: item.id || `intent-${idx + 1}`,
        query,
        regexQuery: item.regexQuery || item.regex || null,
        expectedTools,
        source: item.source || "custom",
      };
    })
    .filter(Boolean);
}

function scoreSingleMode(index, intents, mode, { topK = 5, searchStubTokens = 0, alwaysLoadedNames = new Set() }) {
  const perIntent = [];
  let sumRecallAt3 = 0;
  let sumRecallAt5 = 0;
  let sumRecallAtK = 0;
  let sumMrr = 0;
  let sumDeferredAt3 = 0;
  let sumDeferredAt5 = 0;
  let sumDeferredAtK = 0;

  const alwaysLoadedTokens = index.docs
    .filter((d) => alwaysLoadedNames.has(d.name))
    .reduce((s, d) => s + d.estimatedTokens, 0);

  for (const intent of intents) {
    let ranked;
    if (mode === "bm25") {
      ranked = searchToolsBm25(index, intent.query, { topK: 0 });
    } else if (mode === "regex") {
      ranked = searchToolsRegex(index, intent.regexQuery || intent.query, { topK: 0 });
    } else {
      ranked = searchToolsHybrid(index, intent.query, { topK: 0, regexPattern: intent.regexQuery });
    }

    const expectedSet = new Set(intent.expectedTools);
    const top3 = ranked.slice(0, 3);
    const top5 = ranked.slice(0, 5);
    const topKList = ranked.slice(0, topK);

    const top3Names = new Set([...alwaysLoadedNames, ...top3.map((h) => h.name)]);
    const top5Names = new Set([...alwaysLoadedNames, ...top5.map((h) => h.name)]);
    const topKNames = new Set([...alwaysLoadedNames, ...topKList.map((h) => h.name)]);

    const found3 = intent.expectedTools.filter((t) => top3Names.has(t)).length;
    const found5 = intent.expectedTools.filter((t) => top5Names.has(t)).length;
    const foundK = intent.expectedTools.filter((t) => topKNames.has(t)).length;

    const r3 = found3 / expectedSet.size;
    const r5 = found5 / expectedSet.size;
    const rK = foundK / expectedSet.size;

    let firstRank = null;
    for (let i = 0; i < ranked.length; i++) {
      if (expectedSet.has(ranked[i].name)) {
        firstRank = i + 1;
        break;
      }
    }
    if (firstRank === null && intent.expectedTools.some((t) => alwaysLoadedNames.has(t))) {
      firstRank = 1;
    }
    const rr = firstRank ? 1 / firstRank : 0;

    const loadedTokensFor = (hits) => {
      const dynamic = hits
        .filter((h) => !alwaysLoadedNames.has(h.name))
        .reduce((s, h) => s + h.estimatedTokens, 0);
      return searchStubTokens + alwaysLoadedTokens + dynamic;
    };

    const deferredTokensAt3 = loadedTokensFor(top3);
    const deferredTokensAt5 = loadedTokensFor(top5);
    const deferredTokensAtK = loadedTokensFor(topKList);

    sumRecallAt3 += r3;
    sumRecallAt5 += r5;
    sumRecallAtK += rK;
    sumMrr += rr;
    sumDeferredAt3 += deferredTokensAt3;
    sumDeferredAt5 += deferredTokensAt5;
    sumDeferredAtK += deferredTokensAtK;

    perIntent.push({
      id: intent.id,
      query: intent.query,
      source: intent.source,
      expectedTools: intent.expectedTools,
      retrievedTop5: top5.map((h) => ({ name: h.name, score: h.score })),
      rankOfFirstExpected: firstRank,
      recallAt3: Number((r3 * 100).toFixed(1)),
      recallAt5: Number((r5 * 100).toFixed(1)),
      hitAt3: r3 >= 1,
      hitAt5: r5 >= 1,
      reciprocalRank: Number(rr.toFixed(4)),
      deferredTokensAt3,
      deferredTokensAt5,
      deferredTokensAtK,
    });
  }

  const count = intents.length;
  const recallAt3 = count ? Number(((sumRecallAt3 / count) * 100).toFixed(1)) : 0;
  const recallAt5 = count ? Number(((sumRecallAt5 / count) * 100).toFixed(1)) : 0;
  const recallAtK = count ? Number(((sumRecallAtK / count) * 100).toFixed(1)) : 0;
  const mrr = count ? Number((sumMrr / count).toFixed(3)) : 0;
  const avgDeferredAt3 = count ? Math.round(sumDeferredAt3 / count) : searchStubTokens;
  const avgDeferredAt5 = count ? Math.round(sumDeferredAt5 / count) : searchStubTokens;
  const avgDeferredAtK = count ? Math.round(sumDeferredAtK / count) : searchStubTokens;

  return {
    recallAt3,
    recallAt5,
    recallAtK,
    mrr,
    deferredContextTokens: avgDeferredAtK,
    deferredContextTokensAt3: avgDeferredAt3,
    deferredContextTokensAt5: avgDeferredAt5,
    perIntent,
  };
}

/**
 * Evaluate Deferred Tool Search (BM25 + Regex + Hybrid) discoverability and context savings
 * simulating Claude Code / OpenAI `defer_loading`.
 */
export function evaluateToolSearch(
  tools = [],
  intents = null,
  {
    topK = 5,
    mode = "hybrid",
    alwaysLoadedTools = [],
    cases = null,
  } = {}
) {
  const index = buildToolSearchIndex(tools);
  const searchStubTokens = estimateToolTokens(TOOL_SEARCH_STUB).estimatedTokens;
  const eagerContextTokens = index.docs.reduce((s, d) => s + d.estimatedTokens, 0);

  let resolvedIntents = normalizeIntents(intents);
  let intentSource = "custom";
  if (resolvedIntents.length === 0 && Array.isArray(cases) && cases.length > 0) {
    resolvedIntents = extractIntentsFromCases(cases);
    intentSource = "cases";
  }
  if (resolvedIntents.length === 0) {
    resolvedIntents = generateIntentsFromCatalog(tools);
    intentSource = "catalog";
  }

  const alwaysLoadedSet = new Set(alwaysLoadedTools || []);
  const bm25 = scoreSingleMode(index, resolvedIntents, "bm25", {
    topK,
    searchStubTokens,
    alwaysLoadedNames: alwaysLoadedSet,
  });
  const regex = scoreSingleMode(index, resolvedIntents, "regex", {
    topK,
    searchStubTokens,
    alwaysLoadedNames: alwaysLoadedSet,
  });
  const hybrid = scoreSingleMode(index, resolvedIntents, "hybrid", {
    topK,
    searchStubTokens,
    alwaysLoadedNames: alwaysLoadedSet,
  });

  const primaryMode = mode === "bm25" || mode === "regex" ? mode : "hybrid";
  const primary = primaryMode === "bm25" ? bm25 : primaryMode === "regex" ? regex : hybrid;

  const deferredContextTokens = primary.deferredContextTokens;
  const contextTokensSaved = Math.max(0, eagerContextTokens - deferredContextTokens);
  const contextReductionPct =
    eagerContextTokens > 0
      ? Number((((eagerContextTokens - deferredContextTokens) / eagerContextTokens) * 100).toFixed(1))
      : 0;

  const missedIntents = primary.perIntent
    .filter((item) => !item.hitAt5)
    .map((item) => ({
      id: item.id,
      query: item.query,
      expectedTools: item.expectedTools,
      retrievedTop5: item.retrievedTop5.map((h) => h.name),
      rankOfFirstExpected: item.rankOfFirstExpected,
    }));

  return {
    mode: primaryMode,
    topK,
    intentSource,
    intentCount: resolvedIntents.length,
    toolCount: tools.length,
    recallAt3: primary.recallAt3,
    recallAt5: primary.recallAt5,
    recallAtK: primary.recallAtK,
    mrr: primary.mrr,
    searchStubTokens,
    eagerContextTokens,
    deferredContextTokens,
    deferredContextTokensAt3: primary.deferredContextTokensAt3,
    deferredContextTokensAt5: primary.deferredContextTokensAt5,
    contextTokensSaved,
    contextReductionPct,
    modes: {
      bm25: {
        recallAt3: bm25.recallAt3,
        recallAt5: bm25.recallAt5,
        mrr: bm25.mrr,
        deferredContextTokens: bm25.deferredContextTokens,
      },
      regex: {
        recallAt3: regex.recallAt3,
        recallAt5: regex.recallAt5,
        mrr: regex.mrr,
        deferredContextTokens: regex.deferredContextTokens,
      },
      hybrid: {
        recallAt3: hybrid.recallAt3,
        recallAt5: hybrid.recallAt5,
        mrr: hybrid.mrr,
        deferredContextTokens: hybrid.deferredContextTokens,
      },
    },
    missedIntents,
    perIntent: primary.perIntent,
  };
}
